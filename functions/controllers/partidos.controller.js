const { db, admin } = require('../config/firebase');
const { FieldValue, Timestamp } = require('firebase-admin/firestore');
const messaging = admin.messaging();
const { PITCHES, getPitchById } = require('../data/pitches');
const { checkSlotAvailable } = require('./turnos.controller');
const { refundMatchPayments, countApprovedPayments, canRefundOnLeave, REFUND_MIN_HOURS } = require('./pagos.controller');

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const sendError = (res, error, fallbackMessage) => {
  if (error instanceof HttpError) {
    return res.status(error.status).json({ mensaje: error.message });
  }
  console.error(fallbackMessage, error);
  return res.status(500).json({ mensaje: fallbackMessage });
};

const resolveDisplayName = (userData, fallback = 'Capitan') =>
  userData?.nombre || userData?.displayName || userData?.email || fallback;

const modalityConfig = {
  'Futbol 5': { playersPerTeam: 5, maxPlayers: 10 },
  'Futbol 7': { playersPerTeam: 7, maxPlayers: 14 },
};

const PER_PLAYER_COST = 5500;

const sanitizeLocation = (incoming) => {
  if (!incoming) return null;
  const id = typeof incoming.id === 'string' ? incoming.id.trim() : '';
  if (!id) {
    return null;
  }
  const pitch = getPitchById(id);
  if (!pitch) {
    return null;
  }
  return {
    id: pitch.id,
    name: pitch.name,
    price: pitch.price,
    currency: pitch.currency,
  };
};

// Con 3 integrantes ya se puede armar: el resto confirma por convocatoria y los cupos que falten
// los completan jugadores sueltos.
const MIN_TEAM_PLAYERS = 3;

// La cancha elegida tiene que estar abierta y con lugar en ese horario (lo gestionan en /turnos.html).
// shortcut: dos partidos creados en el mismo segundo podrían tomar el último lugar; si pasa seguido, reservar el turno en una transacción.
const ensureSlotFree = async (location, dateTime) => {
  if (!location?.id) return;
  try {
    await checkSlotAvailable(location.id, dateTime);
  } catch (error) {
    if (error?.status) throw new HttpError(error.status, error.message);
    throw error;
  }
};

const ensureTeamHasRequiredPlayers = (teamData, _modality, contextMessage) => {
  if (!Array.isArray(teamData.members) || teamData.members.length < MIN_TEAM_PLAYERS) {
    throw new HttpError(
      400,
      `${contextMessage}. El equipo necesita al menos ${MIN_TEAM_PLAYERS} integrantes.`
    );
  }
};

// Convocatoria: cada compañero (menos quien armó el partido) recibe "¿Podés jugar?".
const sendTeamCallUps = async ({ matchId, side, teamData, teamId, organizerUid, organizerName, matchData }) => {
  const others = (teamData.members || []).filter((id) => id && id !== organizerUid);
  if (!others.length) return;
  const batch = db.batch();
  others.forEach((userId) => {
    batch.set(db.collection('matchConfirmations').doc(`${matchId}_${userId}`), {
      matchId,
      side,
      teamId,
      teamName: teamData.name || 'tu equipo',
      userId,
      organizerName,
      modality: matchData.modality || null,
      dateTime: matchData.dateTime || null,
      locationName: matchData.location?.name || null,
      status: 'pending',
      createdAt: FieldValue.serverTimestamp(),
    });
  });
  await batch.commit();
  await Promise.all(others.map((userId) => sendPushToUser(userId, {
    title: `${organizerName} armó un partido con ${teamData.name || 'tu equipo'}`,
    body: '¿Podés jugar? Confirmá en Mi Potrero.',
    data: { type: 'matchCallUp', matchId },
  })));
};

const getMatchCapacity = (matchData) =>
  Number(matchData?.maxPlayers) || modalityConfig[matchData?.modality]?.maxPlayers || null;

const getConfirmedPlayers = (matchData) => {
  const stored = Number(matchData?.confirmedPlayers);
  if (Number.isFinite(stored) && stored >= 0) return stored;

  const teamAPlayers = Number(matchData?.teamA?.playerCount) || 0;
  const teamBPlayers = Number(matchData?.teamB?.playerCount) || 0;
  const individuals = Array.isArray(matchData?.individualPlayers)
    ? matchData.individualPlayers.length
    : 0;
  return teamAPlayers + teamBPlayers + individuals;
};

const fetchUserTokens = async (uid) => {
  if (!uid) return [];
  const snap = await db.collection('users').doc(uid).get();
  if (!snap.exists) return [];
  const tokens = snap.data()?.pushTokens;
  return Array.isArray(tokens) ? tokens.filter(Boolean) : [];
};

const sendPushToUser = async (uid, payload) => {
  try {
    const tokens = await fetchUserTokens(uid);
    if (!tokens.length) return;
    await messaging.sendEachForMulticast({
      tokens,
      notification: {
        title: payload.title || 'Mi Potrero',
        body: payload.body || '',
      },
      data: payload.data || {},
    });
  } catch (error) {
    console.warn('No se pudo enviar push:', error.message);
  }
};

const createMatch = async (req, res) => {
  const uid = req.user.uid;
  const teamId = String(req.body?.teamId || '').trim();
  const dateTime = String(req.body?.dateTime || '').trim();
  const modality = req.body?.tipoFutbol || req.body?.modality;
  const rawLocation = req.body?.location;
  // Partido abierto: lo organiza un jugador sin equipo y todos los cupos son para jugadores sueltos.
  const isOpenMatch = req.body?.open === true && !teamId;

  if ((!teamId && !isOpenMatch) || !dateTime || !modality) {
    return res
      .status(400)
      .json({ mensaje: 'Elegí un equipo (o partido abierto), la fecha y la modalidad.' });
  }

  if (!modalityConfig[modality]) {
    return res.status(400).json({ mensaje: 'Modalidad invalida. Usa Futbol 5 o Futbol 7.' });
  }

  // shortcut: el front manda hora local sin zona; el servidor la lee como UTC (3 h de margen en AR).
  const matchTime = Date.parse(dateTime);
  if (!Number.isFinite(matchTime)) {
    return res.status(400).json({ mensaje: 'Fecha del partido invalida.' });
  }
  if (matchTime < Date.now() - 3 * 60 * 60 * 1000) {
    return res.status(400).json({ mensaje: 'La fecha del partido ya paso.' });
  }
  // Los turnos de las canchas se cobran por hora: siempre en punto.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:00$/.test(dateTime)) {
    return res.status(400).json({ mensaje: 'Los turnos son por hora: elegí una hora en punto (ej. 21:00).' });
  }

  if (isOpenMatch) {
    try {
      const location = sanitizeLocation(rawLocation);
      if (modality === 'Futbol 7' && !location) {
        throw new HttpError(400, 'Debes seleccionar una cancha valida para Futbol 7.');
      }
      await ensureSlotFree(location, dateTime);
      const userDoc = await db.collection('users').doc(uid).get();
      if (!userDoc.exists) throw new HttpError(404, 'Perfil de usuario no encontrado.');
      const creatorName = resolveDisplayName(userDoc.data(), 'Organizador');
      const config = modalityConfig[modality];
      await db.collection('matches').add({
        matchType: 'open',
        dateTime,
        modality,
        location: location || null,
        status: 'open',
        maxPlayers: config.maxPlayers,
        confirmedPlayers: 1, // el organizador juega
        perPlayerCost: location?.price || PER_PLAYER_COST,
        individualPlayers: [],
        teamA: {
          id: null,
          name: `Partido de ${creatorName}`,
          captainId: uid,
          captainName: creatorName,
          playerCount: 1,
        },
        teamB: null,
        createdAt: FieldValue.serverTimestamp(),
      });
      return res.status(201).json({ mensaje: `Partido abierto de ${modality} creado. ¡Compartilo para llenar los cupos!` });
    } catch (error) {
      return sendError(res, error, 'Error al crear el partido.');
    }
  }

  try {
    const teamRef = db.collection('teams').doc(teamId);
    const [teamDoc, userDoc] = await Promise.all([
      teamRef.get(),
      db.collection('users').doc(uid).get(),
    ]);

    if (!teamDoc.exists) {
      throw new HttpError(404, 'Equipo no encontrado.');
    }

    const teamData = teamDoc.data();
    if (!Array.isArray(teamData.members) || !teamData.members.includes(uid)) {
      throw new HttpError(
        403,
        'Debes ser miembro del equipo para crear el partido.'
      );
    }

    ensureTeamHasRequiredPlayers(
      teamData,
      modality,
      'El equipo no cumple con la cantidad minima'
    );

    const location = sanitizeLocation(rawLocation);
    if (modality === 'Futbol 7' && !location) {
      throw new HttpError(
        400,
        'Debes seleccionar una cancha valida para Futbol 7.'
      );
    }
    await ensureSlotFree(location, dateTime);

    const creatorName = resolveDisplayName(userDoc.data(), 'Capitan');

    const config = modalityConfig[modality] || null;
    const matchData = {
      dateTime,
      modality,
      location: location || null,
      status: 'open',
      maxPlayers: config?.maxPlayers || null,
      confirmedPlayers: 1, // quien lo arma; el resto suma al confirmar la convocatoria
      perPlayerCost: location?.price || PER_PLAYER_COST,
      individualPlayers: [],
      teamA: {
        id: teamId,
        name: teamData.name,
        captainId: teamData.ownerId,
        captainName: creatorName,
        playerCount: 1,
        confirmedIds: [uid],
      },
      teamB: null,
      createdAt: FieldValue.serverTimestamp(),
    };
    const matchRef = await db.collection('matches').add(matchData);
    await sendTeamCallUps({ matchId: matchRef.id, side: 'teamA', teamData, teamId, organizerUid: uid, organizerName: creatorName, matchData });

    return res
      .status(201)
      .json({ mensaje: `Partido de ${modality} creado. Les avisamos a tus compañeros para que confirmen.` });
  } catch (error) {
    return sendError(res, error, 'Error al crear el partido.');
  }
};

const getMatches = async (_req, res) => {
  try {
    const snapshot = await db
      .collection('matches')
      .orderBy('createdAt', 'desc')
      .limit(50)
      .get();

    const matches = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
    return res.status(200).json(matches);
  } catch (error) {
    return sendError(res, error, 'Error al obtener partidos.');
  }
};

const joinMatch = async (req, res) => {
  const uid = req.user.uid;
  const matchId = String(req.body?.matchId || '').trim();
  const teamId = String(req.body?.teamId || req.body?.teamIdentifier || '').trim();

  if (!matchId || !teamId) {
    return res
      .status(400)
      .json({ mensaje: 'matchId y teamId son requeridos.' });
  }

  const matchRef = db.collection('matches').doc(matchId);
  const teamRef = db.collection('teams').doc(teamId);
  const userRef = db.collection('users').doc(uid);
  let joinedInfo = null;

  try {
    await db.runTransaction(async (transaction) => {
      const [matchDoc, teamDoc, userDoc] = await Promise.all([
        transaction.get(matchRef),
        transaction.get(teamRef),
        transaction.get(userRef),
      ]);

      if (!matchDoc.exists) {
        throw new HttpError(404, 'Partido no encontrado.');
      }

      if (!teamDoc.exists) {
        throw new HttpError(404, 'Equipo no encontrado.');
      }

      const matchData = matchDoc.data();
      const teamData = teamDoc.data();

      if (matchData.status !== 'open') {
        throw new HttpError(400, 'El partido ya no esta disponible.');
      }

      if (matchData.matchType === 'open') {
        throw new HttpError(400, 'Este partido es para jugadores sueltos: pedí lugar individual.');
      }
      if (matchData.teamB) {
        throw new HttpError(409, 'El partido ya tiene un equipo B.');
      }

      if (matchData.teamA?.id === teamId) {
        throw new HttpError(400, 'No puedes unirte con el mismo equipo.');
      }

      if (!Array.isArray(teamData.members) || !teamData.members.includes(uid)) {
        throw new HttpError(
          403,
          'Debes ser miembro del equipo para unirte.'
        );
      }

      ensureTeamHasRequiredPlayers(
        teamData,
        matchData.modality,
        'El equipo no cumple con la cantidad minima'
      );

      const teamPlayerCount = 1; // quien suma al equipo; el resto confirma por convocatoria
      const maxPlayers = getMatchCapacity(matchData);
      const confirmedPlayers = getConfirmedPlayers(matchData);
      if (maxPlayers && confirmedPlayers + teamPlayerCount > maxPlayers) {
        throw new HttpError(400, 'El equipo excede los cupos disponibles del partido.');
      }
      const nextConfirmedPlayers = confirmedPlayers + teamPlayerCount;

      const userData = userDoc.exists ? userDoc.data() : {};

      joinedInfo = { teamData, matchData, organizerName: resolveDisplayName(userData, 'Jugador') };
      transaction.update(matchRef, {
        teamB: {
          id: teamId,
          name: teamData.name,
          captainId: teamData.ownerId,
          captainName: resolveDisplayName(userData, 'Jugador'),
          playerCount: teamPlayerCount,
          confirmedIds: [uid],
        },
        confirmedPlayers: nextConfirmedPlayers,
        maxPlayers: maxPlayers || null,
        status: maxPlayers && nextConfirmedPlayers >= maxPlayers ? 'full' : 'open',
      });
    });

    if (joinedInfo) {
      await sendTeamCallUps({
        matchId, side: 'teamB', teamData: joinedInfo.teamData, teamId, organizerUid: uid,
        organizerName: joinedInfo.organizerName, matchData: joinedInfo.matchData,
      });
    }
    return res
      .status(200)
      .json({ mensaje: 'Tu equipo se sumó al partido. Les avisamos a tus compañeros para que confirmen.' });
  } catch (error) {
    return sendError(res, error, 'Error al unirte al partido.');
  }
};

const requestIndividualJoin = async (req, res) => {
  const uid = req.user.uid;
  const matchId = String(req.body?.matchId || '').trim();
  const note =
    typeof req.body?.mensaje === 'string'
      ? req.body.mensaje.trim()
      : typeof req.body?.nota === 'string'
      ? req.body.nota.trim()
      : '';
  const ageRaw = req.body?.edad ?? req.body?.age;

  if (!matchId) {
    return res.status(400).json({ mensaje: 'matchId es requerido.' });
  }

  try {
    const matchRef = db.collection('matches').doc(matchId);
    const [matchDoc, userDoc] = await Promise.all([
      matchRef.get(),
      db.collection('users').doc(uid).get(),
    ]);

    if (!matchDoc.exists) {
      throw new HttpError(404, 'Partido no encontrado.');
    }

    const matchData = matchDoc.data();
    if (matchData.status !== 'open') {
      throw new HttpError(400, 'El partido ya no esta disponible.');
    }

    const maxPlayers = getMatchCapacity(matchData);
    if (maxPlayers && getConfirmedPlayers(matchData) >= maxPlayers) {
      throw new HttpError(400, 'El partido ya completo sus cupos.');
    }

    if (matchData.teamA?.captainId === uid) {
      throw new HttpError(
        400,
        'No puedes solicitar como jugador individual a tu propio partido.'
      );
    }

    if (!userDoc.exists) {
      throw new HttpError(404, 'Perfil de usuario no encontrado.');
    }
    const userData = userDoc.data();
    const requesterAge =
      typeof userData?.edad === 'number'
        ? userData.edad
        : typeof userData?.age === 'number'
        ? userData.age
        : typeof ageRaw === 'number'
        ? ageRaw
        : null;

    const existingRequestSnap = await db
      .collection('individualRequests')
      .where('matchId', '==', matchId)
      .where('requesterId', '==', uid)
      .get();

    // 'left' / 'withdrawn' / 'rejected' pueden volver a pedir lugar; pendiente o aceptada, no.
    const hasActiveRequest = existingRequestSnap.docs.some((d) => ['pending', 'accepted'].includes(d.data()?.status || 'pending'));
    if (hasActiveRequest) {
      throw new HttpError(
        400,
        'Ya enviaste una solicitud para este partido. Espera la respuesta del capitan.'
      );
    }

    const requesterName = resolveDisplayName(userData, 'Jugador');
    const requestPayload = {
      matchId,
      requesterId: uid,
      requesterName,
      requesterAge,
      requesterPhoneVerified: userData?.phoneVerified === true,
      requesterPosition: typeof userData?.posicion === 'string' ? userData.posicion.slice(0, 40) : null,
      requesterLevel: typeof userData?.nivel === 'string' ? userData.nivel.slice(0, 20) : null,
      status: 'pending',
      message: note,
      modality: matchData.modality,
      perPlayerCost: Number(matchData.perPlayerCost) || PER_PLAYER_COST,
      matchDateTime: matchData.dateTime || null,
      locationName: matchData.location?.name || null,
      teamAName: matchData.teamA?.name || null,
      captainId: matchData.teamA?.captainId || null,
      createdAt: FieldValue.serverTimestamp(),
    };

    await db.collection('individualRequests').add(requestPayload);

    if (matchData.teamA?.captainId) {
      await sendPushToUser(matchData.teamA.captainId, {
        title: 'Nuevo pedido para tu partido',
        body: `${requesterName} quiere sumarse a ${matchData.teamA?.name || 'tu equipo'}`,
        data: { type: 'individualRequest', matchId },
      });
    }

    return res
      .status(201)
      .json({ mensaje: '¡Listo! Le pedimos lugar al capitán. Te avisamos cuando confirme.' });
  } catch (error) {
    return sendError(
      res,
      error,
      'No se pudo registrar tu solicitud individual.'
    );
  }
};

const respondIndividualJoin = async (req, res) => {
  const uid = req.user.uid;
  const requestId = String(req.body?.requestId || '').trim();
  const actionRaw = req.body?.action || req.body?.accion || '';
  const action = typeof actionRaw === 'string' ? actionRaw.trim().toLowerCase() : '';

  if (!requestId || !['accepted', 'rejected'].includes(action)) {
    return res
      .status(400)
      .json({ mensaje: 'requestId y action (accepted|rejected) son requeridos.' });
  }

  const requestRef = db.collection('individualRequests').doc(requestId);
  const matchRefPromise = requestRef.get().then((docSnap) => {
    if (!docSnap.exists) {
      throw new HttpError(404, 'Solicitud no encontrada.');
    }
    const requestData = docSnap.data();
    if (requestData.captainId !== uid) {
      throw new HttpError(403, 'No tienes permiso para responder esta solicitud.');
    }
    if (requestData.status !== 'pending') {
      throw new HttpError(400, 'La solicitud ya fue procesada.');
    }
    return requestData;
  });

  try {
    const requestData = await matchRefPromise;
    const matchRef = db.collection('matches').doc(requestData.matchId);

    await db.runTransaction(async (transaction) => {
      const reqDoc = await transaction.get(requestRef);
      if (!reqDoc.exists) {
        throw new HttpError(404, 'Solicitud no encontrada.');
      }
      if (reqDoc.data().status !== 'pending') {
        throw new HttpError(400, 'La solicitud ya fue procesada.');
      }

      const updates = {
        status: action,
        resolvedAt: FieldValue.serverTimestamp(),
        resolvedBy: uid,
      };
      // En una transacción de Firestore todas las lecturas van antes que cualquier escritura.
      const matchDoc = action === 'accepted' ? await transaction.get(matchRef) : null;
      transaction.update(requestRef, updates);

      if (action === 'accepted') {
        if (!matchDoc.exists) {
          throw new HttpError(404, 'Partido no encontrado.');
        }
        const matchData = matchDoc.data();
        if (matchData.status !== 'open') {
          throw new HttpError(400, 'El partido ya no esta disponible.');
        }
        const maxPlayers = getMatchCapacity(matchData);
        const confirmedPlayers = getConfirmedPlayers(matchData);
        if (maxPlayers && confirmedPlayers >= maxPlayers) {
          throw new HttpError(400, 'El partido ya completo sus cupos.');
        }
        const nextConfirmedPlayers = confirmedPlayers + 1;
        const playerRecord = {
          userId: requestData.requesterId,
          name: requestData.requesterName,
          age: typeof requestData.requesterAge === 'number' ? requestData.requesterAge : null,
          joinedAt: Timestamp.now(),
        };
        transaction.update(matchRef, {
          individualPlayers: FieldValue.arrayUnion(playerRecord),
          confirmedPlayers: nextConfirmedPlayers,
          maxPlayers: maxPlayers || null,
          status: maxPlayers && nextConfirmedPlayers >= maxPlayers ? 'full' : 'open',
        });
      }
    });

    if (requestData.requesterId) {
      await sendPushToUser(requestData.requesterId, {
        title: action === 'accepted' ? 'Fuiste aceptado en el partido' : 'Tu solicitud fue rechazada',
        body: requestData.teamAName ? `Partido de ${requestData.teamAName}` : 'Revisa tus solicitudes',
        data: { type: 'individualRequestResponse', matchId: requestData.matchId || '' },
      });
    }
    return res.status(200).json({
      mensaje:
        action === 'accepted'
          ? 'Jugador aceptado correctamente.'
          : 'Solicitud rechazada.',
    });
  } catch (error) {
    return sendError(
      res,
      error,
      'No se pudo procesar la respuesta a la solicitud.'
    );
  }
};

const listIndividualRequests = async (req, res) => {
  const uid = req.user.uid;
  const matchIdsRaw = typeof req.query?.matchIds === 'string' ? req.query.matchIds : '';
  const requestedMatchIds = matchIdsRaw
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);

  try {
    const snapshot = await db
      .collection('individualRequests')
      .where('captainId', '==', uid)
      .where('status', '==', 'pending')
      .get();

    const requests = snapshot.docs
      .map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }))
      .filter((request) =>
        requestedMatchIds.length ? requestedMatchIds.includes(request.matchId) : true
      );

    return res.status(200).json(requests);
  } catch (error) {
    return sendError(
      res,
      error,
      'No se pudieron obtener las solicitudes individuales pendientes.'
    );
  }
};

const listPitchOptions = (_req, res) => {
  return res.status(200).json({ pitches: PITCHES });
};

/**
 * El capitan organizador cancela su partido. Avisa al rival y a los jugadores individuales
 * y rechaza las solicitudes individuales pendientes.
 */
/**
 * Respuesta a la convocatoria: "Voy" suma al jugador a su equipo en el partido.
 */
const respondCallUp = async (req, res) => {
  const uid = req.user.uid;
  const matchId = String(req.body?.matchId || '').trim();
  const response = req.body?.response;
  if (!matchId || !['accepted', 'declined'].includes(response)) {
    return res.status(400).json({ mensaje: 'matchId y response (accepted|declined) son requeridos.' });
  }
  const confirmRef = db.collection('matchConfirmations').doc(`${matchId}_${uid}`);
  const matchRef = db.collection('matches').doc(matchId);
  try {
    let message = 'Listo, avisamos que no podés.';
    await db.runTransaction(async (transaction) => {
      const [confirmDoc, matchDoc] = await Promise.all([transaction.get(confirmRef), transaction.get(matchRef)]);
      if (!confirmDoc.exists || confirmDoc.data().userId !== uid) throw new HttpError(404, 'Convocatoria no encontrada.');
      if (confirmDoc.data().status !== 'pending') throw new HttpError(400, 'Ya respondiste esta convocatoria.');
      if (!matchDoc.exists) throw new HttpError(404, 'Partido no encontrado.');
      const match = matchDoc.data();
      if (match.status === 'cancelled') throw new HttpError(400, 'El partido fue cancelado.');

      if (response === 'accepted') {
        const side = confirmDoc.data().side === 'teamB' ? 'teamB' : 'teamA';
        const team = match[side] || {};
        const perTeam = modalityConfig[match.modality]?.playersPerTeam || null;
        const capacity = getMatchCapacity(match);
        const confirmed = getConfirmedPlayers(match);
        if ((perTeam && (Number(team.playerCount) || 0) >= perTeam) || (capacity && confirmed >= capacity)) {
          throw new HttpError(409, 'Ya se completaron los lugares de tu equipo.');
        }
        const next = confirmed + 1;
        transaction.update(matchRef, {
          [`${side}.playerCount`]: (Number(team.playerCount) || 0) + 1,
          [`${side}.confirmedIds`]: FieldValue.arrayUnion(uid),
          confirmedPlayers: next,
          status: capacity && next >= capacity ? 'full' : match.status,
        });
        message = '¡Confirmado! Ya estás en el partido.';
      }
      transaction.update(confirmRef, { status: response, respondedAt: FieldValue.serverTimestamp() });
    });
    return res.status(200).json({ mensaje: message });
  } catch (error) {
    return sendError(res, error, 'No se pudo registrar tu respuesta.');
  }
};

/**
 * Bajarse de un partido: jugador suelto, compañero convocado que dijo "Voy",
 * capitán rival (baja a todo su equipo) o solicitud pendiente.
 * El organizador no se baja: cancela el partido.
 */
const leaveMatch = async (req, res) => {
  const uid = req.user.uid;
  const matchId = String(req.body?.matchId || '').trim();
  if (!matchId) return res.status(400).json({ mensaje: 'matchId es requerido.' });

  const matchRef = db.collection('matches').doc(matchId);
  try {
    // Solicitudes individuales de este jugador para el partido (pendiente o aceptada).
    const requestsSnap = await db.collection('individualRequests')
      .where('matchId', '==', matchId)
      .where('requesterId', '==', uid)
      .get();
    const activeRequests = requestsSnap.docs.filter((d) => ['pending', 'accepted'].includes(d.data().status));
    const pendingCallUps = [];
    let result = null;
    let organizerId = null;
    let matchLabel = 'el partido';
    let leavers = [];
    let matchDateTime = null;

    await db.runTransaction(async (transaction) => {
      const matchDoc = await transaction.get(matchRef);
      if (!matchDoc.exists) throw new HttpError(404, 'Partido no encontrado.');
      const match = matchDoc.data();
      organizerId = match.teamA?.captainId || null;
      matchDateTime = match.dateTime || null;
      matchLabel = `${match.modality || 'el partido'} de ${match.teamA?.name || 'tu organizador'}`;
      if (match.status === 'cancelled') throw new HttpError(400, 'El partido ya está cancelado.');
      if (match.teamA?.captainId === uid) {
        throw new HttpError(400, 'Sos quien organiza: si no se juega, cancelá el partido.');
      }
      const capacity = getMatchCapacity(match);
      const confirmed = getConfirmedPlayers(match);
      const reopen = (next) => (match.status === 'full' && (!capacity || next < capacity) ? 'open' : match.status);

      const players = Array.isArray(match.individualPlayers) ? match.individualPlayers : [];
      if (players.some((p) => p?.userId === uid)) {
        const next = Math.max(confirmed - 1, 0);
        transaction.update(matchRef, {
          individualPlayers: players.filter((p) => p?.userId !== uid),
          confirmedPlayers: next,
          status: reopen(next),
        });
        activeRequests.forEach((d) => transaction.update(d.ref, { status: 'left', resolvedAt: FieldValue.serverTimestamp() }));
        leavers = [uid];
        result = 'individual';
        return;
      }

      if (match.teamB?.captainId === uid) {
        const next = Math.max(confirmed - (Number(match.teamB.playerCount) || 0), 0);
        transaction.update(matchRef, { teamB: null, confirmedPlayers: next, status: reopen(next) });
        pendingCallUps.push('teamB');
        leavers = [...new Set([uid, ...(match.teamB.confirmedIds || [])])];
        result = 'team';
        return;
      }

      const side = ['teamA', 'teamB'].find((s) => Array.isArray(match[s]?.confirmedIds) && match[s].confirmedIds.includes(uid));
      if (side) {
        const next = Math.max(confirmed - 1, 0);
        transaction.update(matchRef, {
          [`${side}.confirmedIds`]: FieldValue.arrayRemove(uid),
          [`${side}.playerCount`]: Math.max((Number(match[side].playerCount) || 1) - 1, 0),
          confirmedPlayers: next,
          status: reopen(next),
        });
        transaction.update(db.collection('matchConfirmations').doc(`${matchId}_${uid}`), { status: 'left' });
        leavers = [uid];
        result = 'teammate';
        return;
      }

      const pending = activeRequests.filter((d) => d.data().status === 'pending');
      if (pending.length) {
        pending.forEach((d) => transaction.update(d.ref, { status: 'withdrawn', resolvedAt: FieldValue.serverTimestamp() }));
        result = 'request';
        return;
      }
      throw new HttpError(400, 'No estás anotado en este partido.');
    });

    // Si bajó a su equipo, las convocatorias de ese equipo ya no sirven.
    if (pendingCallUps.length) {
      const snap = await db.collection('matchConfirmations')
        .where('matchId', '==', matchId)
        .where('side', '==', 'teamB')
        .get();
      const batch = db.batch();
      snap.docs.filter((d) => ['pending', 'accepted'].includes(d.data().status))
        .forEach((d) => batch.update(d.ref, { status: 'cancelled' }));
      await batch.commit();
    }

    if (organizerId && result !== 'request') {
      const userSnap = await db.collection('users').doc(uid).get();
      const who = resolveDisplayName(userSnap.data(), 'Un jugador');
      await sendPushToUser(organizerId, {
        title: result === 'team' ? 'Un equipo se bajó de tu partido' : 'Se liberó un lugar en tu partido',
        body: result === 'team' ? `${who} bajó a su equipo de ${matchLabel}.` : `${who} no va a poder jugar ${matchLabel}.`,
        data: { type: 'matchLeft', matchId },
      });
    }

    // Devolución: solo si se baja con 24 h o más de anticipación.
    let pago = '';
    if (leavers.length && matchDateTime) {
      if (canRefundOnLeave(matchDateTime)) {
        const r = await refundMatchPayments({ matchId, userIds: leavers, reason: 'baja' });
        if (r.devueltos) pago = ` Te devolvimos $${r.monto.toLocaleString('es-AR')} por Mercado Pago (puede tardar unos días en verse).`;
        if (r.fallidos) pago += ' La devolución quedó pendiente: la hacemos a mano y te avisamos.';
      } else if (await countApprovedPayments(matchId, leavers)) {
        pago = ` Como faltan menos de ${REFUND_MIN_HOURS} h, el pago no se devuelve.`;
      }
    }

    const mensajes = {
      individual: 'Listo, te bajaste del partido. Avisamos al organizador.',
      teammate: 'Listo, te bajaste del partido. Avisamos al organizador.',
      team: 'Tu equipo se bajó del partido. Avisamos al organizador.',
      request: 'Cancelaste tu solicitud.',
    };
    return res.status(200).json({ mensaje: mensajes[result] + pago, resultado: result });
  } catch (error) {
    return sendError(res, error, 'No se pudo bajar del partido.');
  }
};

// ---- Recordatorios (los corre una función programada cada 30 minutos) ----
// dateTime se guarda en hora de Mendoza sin zona: UTC-3 fijo (Argentina no tiene horario de verano).
const matchTimeMs = (dateTime) => Date.parse(`${dateTime}:00-03:00`);
const arString = (ms) => new Date(ms - 3 * 60 * 60 * 1000).toISOString().slice(0, 16);

const matchParticipants = (match) => {
  const ids = new Set();
  ['teamA', 'teamB'].forEach((side) => {
    const team = match[side];
    if (!team) return;
    if (Array.isArray(team.confirmedIds) && team.confirmedIds.length) team.confirmedIds.forEach((id) => ids.add(id));
    else if (team.captainId) ids.add(team.captainId);
  });
  (match.individualPlayers || []).forEach((p) => p?.userId && ids.add(p.userId));
  return [...ids].filter(Boolean);
};

const sendMatchReminders = async (nowMs = Date.now()) => {
  const snap = await db.collection('matches')
    .where('status', 'in', ['open', 'full'])
    .where('dateTime', '>=', arString(nowMs))
    .where('dateTime', '<=', arString(nowMs + 25 * 60 * 60 * 1000))
    .get();
  let sent = 0;
  for (const doc of snap.docs) {
    const match = doc.data();
    const hoursTo = (matchTimeMs(match.dateTime) - nowMs) / 36e5;
    if (!Number.isFinite(hoursTo) || hoursTo < 0) continue;
    let kind = null;
    if (hoursTo <= 2 && !match.reminded2h) kind = '2h';
    else if (hoursTo <= 24 && hoursTo > 2 && !match.reminded24h) kind = '24h';
    if (!kind) continue;
    const hora = match.dateTime.slice(11, 16);
    const lugar = match.location?.name || 'la cancha';
    const payload = kind === '2h'
      ? { title: 'En 2 horas jugás ⚽', body: `${match.modality || 'Partido'} a las ${hora} en ${lugar}. ¡No te olvides!` }
      : { title: 'Mañana jugás ⚽', body: `${match.modality || 'Partido'} a las ${hora} en ${lugar}. Si no podés, bajate para liberar el lugar.` };
    const people = matchParticipants(match);
    await Promise.all(people.map((uid) => sendPushToUser(uid, { ...payload, data: { type: `reminder${kind}`, matchId: doc.id } })));
    await doc.ref.update(kind === '2h' ? { reminded2h: true, reminded24h: true } : { reminded24h: true });
    sent += people.length;
  }
  return { matches: snap.size, sent };
};

const cancelMatch = async (req, res) => {
  const uid = req.user.uid;
  const matchId = String(req.body?.matchId || '').trim();
  if (!matchId) {
    return res.status(400).json({ mensaje: 'matchId es requerido.' });
  }

  const matchRef = db.collection('matches').doc(matchId);
  let matchData = null;

  try {
    await db.runTransaction(async (transaction) => {
      const matchDoc = await transaction.get(matchRef);
      if (!matchDoc.exists) throw new HttpError(404, 'Partido no encontrado.');
      matchData = matchDoc.data();
      if (matchData.teamA?.captainId !== uid) {
        throw new HttpError(403, 'Solo el capitan organizador puede cancelar el partido.');
      }
      if (matchData.status === 'cancelled') throw new HttpError(400, 'El partido ya estaba cancelado.');
      if (matchData.status === 'completed') throw new HttpError(400, 'El partido ya se jugo.');
      transaction.update(matchRef, {
        status: 'cancelled',
        cancelledAt: FieldValue.serverTimestamp(),
        cancelledBy: uid,
      });
    });

    const pending = await db.collection('individualRequests')
      .where('matchId', '==', matchId)
      .where('status', '==', 'pending')
      .get();
    if (!pending.empty) {
      const batch = db.batch();
      pending.docs.forEach((d) => batch.update(d.ref, {
        status: 'rejected',
        resolvedAt: FieldValue.serverTimestamp(),
        resolvedBy: uid,
        rejectReason: 'cancelled',
      }));
      await batch.commit();
    }

    // Convocatorias sin responder ya no sirven.
    const pendingCallUps = await db.collection('matchConfirmations')
      .where('matchId', '==', matchId)
      .where('status', '==', 'pending')
      .get();
    if (!pendingCallUps.empty) {
      const callUpBatch = db.batch();
      pendingCallUps.docs.forEach((d) => callUpBatch.update(d.ref, { status: 'cancelled' }));
      await callUpBatch.commit();
    }

    const notify = new Set([
      ...(matchData.teamA?.confirmedIds || []),
      ...(matchData.teamB?.confirmedIds || []),
      matchData.teamB?.captainId,
      ...(matchData.individualPlayers || []).map((p) => p.userId),
      ...pending.docs.map((d) => d.data().requesterId),
    ].filter((id) => id && id !== uid));
    await Promise.all([...notify].map((id) => sendPushToUser(id, {
      title: 'Partido cancelado',
      body: `${matchData.teamA?.name || 'El organizador'} cancelo el partido de ${matchData.modality || 'futbol'}.`,
      data: { type: 'matchCancelled', matchId },
    })));

    // Si se cancela, se devuelve a todos los que pagaron (sin importar cuánto falte).
    const r = await refundMatchPayments({ matchId, reason: 'cancelado' });
    const pago = r.devueltos ? ` Devolvimos ${r.devueltos} pago(s) por Mercado Pago.` : '';
    return res.status(200).json({ mensaje: `Partido cancelado. Avisamos a los jugadores.${pago}` });
  } catch (error) {
    return sendError(res, error, 'No se pudo cancelar el partido.');
  }
};

/**
 * Partidos abiertos para gente sin cuenta (pantalla de inicio).
 * Solo datos del partido: sin nombres de equipos ni de jugadores.
 */
const listPublicMatches = async (_req, res) => {
  try {
    // Hora de Mendoza (UTC-3, sin horario de verano) en el formato de dateTime.
    const nowAR = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString().slice(0, 16);
    const snapshot = await db.collection('matches')
      .where('status', '==', 'open')
      .where('dateTime', '>=', nowAR)
      .limit(50)
      .get();
    const now = Date.now();
    const matches = snapshot.docs
      .map((doc) => ({ id: doc.id, ...doc.data() }))
      .filter((m) => {
        const time = Date.parse(m.dateTime);
        return Number.isFinite(time) && time > now;
      })
      .map((m) => {
        const capacity = getMatchCapacity(m);
        const confirmed = getConfirmedPlayers(m);
        return {
          id: m.id,
          dateTime: m.dateTime,
          modality: m.modality,
          locationName: m.location?.name || null,
          perPlayerCost: Number(m.perPlayerCost) || PER_PLAYER_COST,
          missing: capacity ? Math.max(capacity - confirmed, 0) : null,
          seekingRival: !m.teamB && m.matchType !== 'open',
        };
      })
      .sort((a, b) => Date.parse(a.dateTime) - Date.parse(b.dateTime))
      .slice(0, 12);
    res.set('Cache-Control', 'public, max-age=60');
    return res.status(200).json({ matches });
  } catch (error) {
    return sendError(res, error, 'No se pudieron obtener los partidos.');
  }
};

module.exports = {
  sendMatchReminders,
  leaveMatch,
  respondCallUp,
  listPublicMatches,
  cancelMatch,
  createMatch,
  getMatches,
  joinMatch,
  requestIndividualJoin,
  respondIndividualJoin,
  listIndividualRequests,
  listPitchOptions,
};
