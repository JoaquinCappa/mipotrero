/**
 * Gestión de turnos de las canchas aliadas (página /turnos.html).
 * - El equipo de Mi Potrero (admin) ve y gestiona todas las canchas y asigna encargados.
 * - Cada encargado ve y gestiona solo las canchas que tiene asignadas.
 * Datos: pitches/{pitchId} (configuración) y pitchBlocks/{pitchId}_{fechaHora} (horarios bloqueados).
 */
const { db } = require('../config/firebase');
const { FieldValue, Timestamp } = require('firebase-admin/firestore');
const { PITCHES, getPitchById } = require('../data/pitches');

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const sendError = (res, error, fallback) => {
  if (error instanceof HttpError) return res.status(error.status).json({ mensaje: error.message });
  console.error(fallback, error);
  return res.status(500).json({ mensaje: fallback });
};

// Admin: claim "admin" o email de la lista (verificado). La lista se puede cambiar con ADMIN_EMAILS.
const adminEmails = () => {
  const list = (process.env.ADMIN_EMAILS || 'mipotrerooficial@gmail.com')
    .split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
  // En los emuladores (npm run dev) la cuenta de prueba del capitán también es admin.
  if (process.env.FUNCTIONS_EMULATOR === 'true') list.push('capitan@mipotrero.test');
  return list;
};
const isAdmin = (user) => Boolean(
  user?.token?.admin === true
  || (user?.email && user.emailVerified && adminEmails().includes(user.email.toLowerCase()))
);

const DEFAULT_CONFIG = { courts: 1, openHour: 9, closeHour: 24 };
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const pad = (n) => String(n).padStart(2, '0');

// Configuración de una cancha: lo guardado en Firestore sobre los datos fijos de la alianza.
const loadPitch = async (pitchId) => {
  const base = getPitchById(pitchId);
  if (!base) throw new HttpError(404, 'Cancha no encontrada.');
  const snap = await db.collection('pitches').doc(pitchId).get();
  const saved = snap.exists ? snap.data() : {};
  return {
    id: base.id,
    name: base.name,
    price: Number(saved.price) || base.price,
    courts: Number(saved.courts) || DEFAULT_CONFIG.courts,
    openHour: Number.isInteger(saved.openHour) ? saved.openHour : DEFAULT_CONFIG.openHour,
    closeHour: Number.isInteger(saved.closeHour) ? saved.closeHour : DEFAULT_CONFIG.closeHour,
    managers: Array.isArray(saved.managers) ? saved.managers : [],
  };
};

const canManage = (user, pitch) => isAdmin(user) || pitch.managers.includes(user.uid);

const assertCanManage = async (req, pitchId) => {
  const pitch = await loadPitch(pitchId);
  if (!canManage(req.user, pitch)) throw new HttpError(403, 'No tenés permiso para gestionar esta cancha.');
  return pitch;
};

/**
 * Cuántos lugares (canchas) quedan en un horario. La usa también createMatch para no superponer partidos.
 * slot = "YYYY-MM-DDTHH:00"
 */
const slotUsage = async (pitch, slot) => {
  const hourStart = slot;
  const hourEnd = `${slot.slice(0, 13)}:59`;
  const [matchesSnap, blockSnap] = await Promise.all([
    db.collection('matches')
      .where('location.id', '==', pitch.id)
      .where('dateTime', '>=', hourStart)
      .where('dateTime', '<=', hourEnd)
      .get(),
    db.collection('pitchBlocks').doc(`${pitch.id}_${slot}`).get(),
  ]);
  const matches = matchesSnap.docs.filter((d) => ['open', 'full'].includes(d.data().status));
  const blocked = blockSnap.exists ? Number(blockSnap.data().courts) || 0 : 0;
  return { matches, blocked, free: Math.max(pitch.courts - matches.length - blocked, 0) };
};

const checkSlotAvailable = async (pitchId, dateTime) => {
  const pitch = await loadPitch(pitchId);
  const hour = Number(String(dateTime).slice(11, 13));
  if (!Number.isInteger(hour)) throw new HttpError(400, 'Horario inválido.');
  if (hour < pitch.openHour || hour >= pitch.closeHour) {
    throw new HttpError(409, `${pitch.name} abre de ${pitch.openHour} a ${pitch.closeHour} h. Elegí otro horario.`);
  }
  const usage = await slotUsage(pitch, `${String(dateTime).slice(0, 13)}:00`);
  if (usage.free <= 0) throw new HttpError(409, `Ese turno ya está ocupado en ${pitch.name}. Elegí otro horario.`);
  return { pitch, free: usage.free };
};

// GET /turnos/mis-canchas
const listMyPitches = async (req, res) => {
  try {
    const all = await Promise.all(PITCHES.map((p) => loadPitch(p.id)));
    const admin = isAdmin(req.user);
    const mine = all.filter((p) => admin || p.managers.includes(req.user.uid))
      .map(({ managers, ...rest }) => (admin ? { ...rest, managers } : rest));
    return res.status(200).json({ admin, canchas: mine });
  } catch (error) {
    return sendError(res, error, 'No se pudieron cargar tus canchas.');
  }
};

// GET /turnos/:pitchId?date=YYYY-MM-DD  -> grilla del día
const getDay = async (req, res) => {
  const date = String(req.query?.date || '');
  if (!DATE_RE.test(date)) return res.status(400).json({ mensaje: 'Fecha inválida (YYYY-MM-DD).' });
  try {
    const pitch = await assertCanManage(req, req.params.pitchId);
    const [matchesSnap, blocksSnap] = await Promise.all([
      db.collection('matches')
        .where('location.id', '==', pitch.id)
        .where('dateTime', '>=', `${date}T00:00`)
        .where('dateTime', '<=', `${date}T23:59`)
        .get(),
      db.collection('pitchBlocks')
        .where('pitchId', '==', pitch.id)
        .where('date', '==', date)
        .get(),
    ]);
    const blocks = new Map(blocksSnap.docs.map((d) => [d.data().slot, d.data()]));
    const slots = [];
    for (let h = pitch.openHour; h < pitch.closeHour; h += 1) {
      const slot = `${date}T${pad(h)}:00`;
      const matches = matchesSnap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((m) => m.dateTime.slice(0, 13) === slot.slice(0, 13) && m.status !== 'cancelled')
        .map((m) => ({
          id: m.id,
          hora: m.dateTime.slice(11, 16),
          modalidad: m.modality,
          organiza: m.teamA?.name || 'Partido',
          rival: m.teamB?.name || null,
          confirmados: Number(m.confirmedPlayers) || 0,
          cupos: Number(m.maxPlayers) || null,
          estado: m.status,
        }));
      const block = blocks.get(slot);
      const blocked = block ? Number(block.courts) || 0 : 0;
      slots.push({
        hora: `${pad(h)}:00`,
        slot,
        partidos: matches,
        bloqueadas: blocked,
        nota: block?.note || '',
        libres: Math.max(pitch.courts - matches.filter((m) => m.estado !== 'cancelled').length - blocked, 0),
      });
    }
    const { managers, ...pitchInfo } = pitch;
    return res.status(200).json({ cancha: pitchInfo, fecha: date, turnos: slots });
  } catch (error) {
    return sendError(res, error, 'No se pudo cargar el día.');
  }
};

// POST /turnos/:pitchId/bloqueos { slot: "YYYY-MM-DDTHH:00", courts, note }
const setBlock = async (req, res) => {
  const slot = String(req.body?.slot || '');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:00$/.test(slot)) return res.status(400).json({ mensaje: 'Horario inválido.' });
  try {
    const pitch = await assertCanManage(req, req.params.pitchId);
    const courts = Math.max(0, Math.min(Number.parseInt(req.body?.courts, 10) || 0, pitch.courts));
    const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 120) : '';
    const ref = db.collection('pitchBlocks').doc(`${pitch.id}_${slot}`);
    if (courts === 0) {
      await ref.delete();
    } else {
      await ref.set({
        pitchId: pitch.id, slot, date: slot.slice(0, 10), courts, note,
        by: req.user.uid, updatedAt: FieldValue.serverTimestamp(),
      });
    }
    return res.status(200).json({ mensaje: courts ? `Bloqueaste ${courts} cancha(s) a las ${slot.slice(11)}.` : 'Horario liberado.' });
  } catch (error) {
    return sendError(res, error, 'No se pudo guardar el bloqueo.');
  }
};

// PATCH /turnos/:pitchId/config { courts, openHour, closeHour, price }
const updateConfig = async (req, res) => {
  try {
    if (!isAdmin(req.user)) throw new HttpError(403, 'La configuración la hace el equipo de Mi Potrero. Pedí el cambio desde "Pedir un cambio".');
    const pitch = await loadPitch(req.params.pitchId);
    const update = {};
    if (req.body?.courts !== undefined) {
      const courts = Number.parseInt(req.body.courts, 10);
      if (!Number.isInteger(courts) || courts < 1 || courts > 30) throw new HttpError(400, 'Cantidad de canchas inválida (1 a 30).');
      update.courts = courts;
    }
    const openHour = req.body?.openHour !== undefined ? Number.parseInt(req.body.openHour, 10) : pitch.openHour;
    const closeHour = req.body?.closeHour !== undefined ? Number.parseInt(req.body.closeHour, 10) : pitch.closeHour;
    if (!Number.isInteger(openHour) || !Number.isInteger(closeHour) || openHour < 0 || closeHour > 24 || openHour >= closeHour) {
      throw new HttpError(400, 'Horario inválido: la apertura tiene que ser antes del cierre (0 a 24 h).');
    }
    update.openHour = openHour;
    update.closeHour = closeHour;
    if (req.body?.price !== undefined) {
      const price = Number(req.body.price);
      if (!Number.isFinite(price) || price < 0 || price > 1000000) throw new HttpError(400, 'Precio inválido.');
      update.price = Math.round(price);
    }
    update.updatedAt = FieldValue.serverTimestamp();
    await db.collection('pitches').doc(pitch.id).set(update, { merge: true });
    return res.status(200).json({ mensaje: 'Configuración guardada.' });
  } catch (error) {
    return sendError(res, error, 'No se pudo guardar la configuración.');
  }
};

// GET /turnos/duenos (solo admin): cada dueño/encargado con las canchas que maneja
const listOwners = async (req, res) => {
  try {
    if (!isAdmin(req.user)) throw new HttpError(403, 'Solo el equipo de Mi Potrero ve los dueños.');
    const all = await Promise.all(PITCHES.map((p) => loadPitch(p.id)));
    const byUid = {};
    all.forEach((p) => p.managers.forEach((uid) => { (byUid[uid] = byUid[uid] || []).push(p.id); }));
    const docs = await Promise.all(Object.keys(byUid).map((id) => db.collection('users').doc(id).get()));
    return res.status(200).json({
      canchas: all.map((p) => ({ id: p.id, name: p.name })),
      duenos: docs.map((d) => ({ uid: d.id, nombre: d.exists ? d.data().nombre || 'Usuario' : '(usuario borrado)', canchas: byUid[d.id] })),
    });
  } catch (error) {
    return sendError(res, error, 'No se pudieron cargar los dueños.');
  }
};

// PUT /turnos/duenos/:uid { canchas: [pitchId...] } (solo admin): deja al usuario como dueño de exactamente esas canchas
const setOwnerPitches = async (req, res) => {
  try {
    if (!isAdmin(req.user)) throw new HttpError(403, 'Solo el equipo de Mi Potrero asigna dueños.');
    const uid = String(req.params.uid || '').trim();
    const wanted = Array.isArray(req.body?.canchas) ? [...new Set(req.body.canchas.map(String))] : null;
    if (!uid || !wanted) throw new HttpError(400, 'Datos inválidos.');
    if (wanted.some((id) => !getPitchById(id))) throw new HttpError(400, 'Hay una cancha que no existe.');
    if (wanted.length) {
      const userSnap = await db.collection('users').doc(uid).get();
      if (!userSnap.exists) throw new HttpError(404, 'No encontramos a ese usuario.');
    }
    const batch = db.batch();
    PITCHES.forEach((p) => batch.set(db.collection('pitches').doc(p.id), {
      managers: wanted.includes(p.id) ? FieldValue.arrayUnion(uid) : FieldValue.arrayRemove(uid),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true }));
    await batch.commit();
    return res.status(200).json({
      mensaje: wanted.length ? `Listo: ahora maneja ${wanted.length} cancha(s).` : 'Listo: ya no maneja ninguna cancha.',
    });
  } catch (error) {
    return sendError(res, error, 'No se pudieron guardar las canchas del dueño.');
  }
};

// GET /partidos/pitches/:pitchId/disponible?dateTime=... (para avisar en "Crear partido")
const getSlotAvailability = async (req, res) => {
  const dateTime = String(req.query?.dateTime || '');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(dateTime)) return res.status(400).json({ mensaje: 'Horario inválido.' });
  try {
    const { free } = await checkSlotAvailable(req.params.pitchId, dateTime);
    return res.status(200).json({ disponible: true, libres: free });
  } catch (error) {
    if (error instanceof HttpError && error.status === 409) {
      return res.status(200).json({ disponible: false, motivo: error.message });
    }
    return sendError(res, error, 'No se pudo consultar el turno.');
  }
};

// GET /partidos/pitches/:pitchId/dia?date=  -> horas del día con lugares libres (para "Crear partido")
const getPublicDay = async (req, res) => {
  const date = String(req.query?.date || '');
  if (!DATE_RE.test(date)) return res.status(400).json({ mensaje: 'Fecha inválida.' });
  try {
    const pitch = await loadPitch(req.params.pitchId);
    const [matchesSnap, blocksSnap] = await Promise.all([
      db.collection('matches')
        .where('location.id', '==', pitch.id)
        .where('dateTime', '>=', `${date}T00:00`)
        .where('dateTime', '<=', `${date}T23:59`)
        .get(),
      db.collection('pitchBlocks').where('pitchId', '==', pitch.id).where('date', '==', date).get(),
    ]);
    const taken = {};
    matchesSnap.docs.forEach((d) => {
      if (!['open', 'full'].includes(d.data().status)) return;
      const h = d.data().dateTime.slice(11, 13);
      taken[h] = (taken[h] || 0) + 1;
    });
    blocksSnap.docs.forEach((d) => {
      const h = d.data().slot.slice(11, 13);
      taken[h] = (taken[h] || 0) + (Number(d.data().courts) || 0);
    });
    const horas = [];
    for (let h = pitch.openHour; h < pitch.closeHour; h += 1) {
      horas.push({ hora: `${pad(h)}:00`, libres: Math.max(pitch.courts - (taken[pad(h)] || 0), 0) });
    }
    return res.status(200).json({ cancha: pitch.name, openHour: pitch.openHour, closeHour: pitch.closeHour, horas });
  } catch (error) {
    return sendError(res, error, 'No se pudieron cargar los horarios.');
  }
};

// ---- Pedidos de cambio de los dueños (precio u horario); los aprueba Mi Potrero ----
// POST /turnos/:pitchId/pedidos { price?, message }
const createChangeRequest = async (req, res) => {
  try {
    const pitch = await assertCanManage(req, req.params.pitchId);
    const message = typeof req.body?.message === 'string' ? req.body.message.trim().slice(0, 500) : '';
    const price = req.body?.price !== undefined && req.body.price !== '' ? Math.round(Number(req.body.price)) : null;
    if (price !== null && (!Number.isFinite(price) || price < 0 || price > 1000000)) throw new HttpError(400, 'Precio inválido.');
    if (price === null && !message) throw new HttpError(400, 'Contanos qué querés cambiar (precio nuevo o un mensaje).');
    const userSnap = await db.collection('users').doc(req.user.uid).get();
    await db.collection('pitchRequests').add({
      pitchId: pitch.id,
      pitchName: pitch.name,
      requestedBy: req.user.uid,
      requestedByName: userSnap.data()?.nombre || req.user.email || 'Encargado',
      currentPrice: pitch.price,
      price,
      message,
      status: 'pending',
      createdAt: FieldValue.serverTimestamp(),
    });
    return res.status(201).json({ mensaje: 'Pedido enviado. El equipo de Mi Potrero lo revisa y te avisa.' });
  } catch (error) {
    return sendError(res, error, 'No se pudo enviar el pedido.');
  }
};

const serializeRequest = (d) => {
  const r = d.data();
  return {
    id: d.id,
    pitchId: r.pitchId,
    cancha: r.pitchName,
    pidio: r.requestedByName,
    precioActual: r.currentPrice ?? null,
    precioNuevo: r.price ?? null,
    mensaje: r.message || '',
    estado: r.status,
    fecha: r.createdAt?.toDate ? r.createdAt.toDate().toISOString() : null,
  };
};

// GET /turnos/pedidos?pitchId=  (admin: todos los pendientes; dueño: los de su cancha)
const listChangeRequests = async (req, res) => {
  try {
    const pitchId = String(req.query?.pitchId || '');
    let snap;
    if (isAdmin(req.user) && !pitchId) {
      snap = await db.collection('pitchRequests').where('status', '==', 'pending').limit(50).get();
    } else {
      await assertCanManage(req, pitchId);
      snap = await db.collection('pitchRequests').where('pitchId', '==', pitchId).limit(50).get();
    }
    const pedidos = snap.docs.map(serializeRequest).sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));
    return res.status(200).json({ pedidos });
  } catch (error) {
    return sendError(res, error, 'No se pudieron cargar los pedidos.');
  }
};

// POST /turnos/pedidos/:requestId { action: 'approve' | 'reject' }  (solo admin)
const resolveChangeRequest = async (req, res) => {
  try {
    if (!isAdmin(req.user)) throw new HttpError(403, 'Solo el equipo de Mi Potrero resuelve los pedidos.');
    const action = req.body?.action;
    if (!['approve', 'reject'].includes(action)) throw new HttpError(400, 'Acción inválida.');
    const ref = db.collection('pitchRequests').doc(String(req.params.requestId));
    const snap = await ref.get();
    if (!snap.exists) throw new HttpError(404, 'Pedido no encontrado.');
    const r = snap.data();
    if (r.status !== 'pending') throw new HttpError(400, 'Ese pedido ya se resolvió.');
    if (action === 'approve' && typeof r.price === 'number') {
      await db.collection('pitches').doc(r.pitchId).set({ price: r.price, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    }
    await ref.update({ status: action === 'approve' ? 'approved' : 'rejected', resolvedBy: req.user.uid, resolvedAt: FieldValue.serverTimestamp() });
    return res.status(200).json({ mensaje: action === 'approve' ? 'Pedido aprobado.' : 'Pedido rechazado.' });
  } catch (error) {
    return sendError(res, error, 'No se pudo resolver el pedido.');
  }
};

// ---- Resumen para el equipo de Mi Potrero ----
// GET /turnos/admin/resumen
const getAdminSummary = async (req, res) => {
  try {
    if (!isAdmin(req.user)) throw new HttpError(403, 'Solo el equipo de Mi Potrero ve el resumen.');
    const now = Date.now();
    const since = (days) => Timestamp.fromMillis(now - days * 24 * 3600e3);
    const count = async (q) => (await q.count().get()).data().count;
    const nowAR = new Date(now - 3 * 3600e3).toISOString().slice(0, 16);
    const [usuarios, nuevos7, nuevos30, equipos, partidosTotal, partidos30, proximos, pedidosPendientes, recentSnap] = await Promise.all([
      count(db.collection('users')),
      count(db.collection('users').where('createdAt', '>=', since(7))),
      count(db.collection('users').where('createdAt', '>=', since(30))),
      count(db.collection('teams')),
      count(db.collection('matches')),
      count(db.collection('matches').where('createdAt', '>=', since(30))),
      count(db.collection('matches').where('status', 'in', ['open', 'full']).where('dateTime', '>=', nowAR)),
      count(db.collection('pitchRequests').where('status', '==', 'pending')),
      db.collection('matches').where('createdAt', '>=', since(30)).limit(1000).get(),
    ]);
    const porEstado = {};
    const porCancha = {};
    const porModalidad = {};
    let jugadores = 0;
    recentSnap.docs.forEach((d) => {
      const m = d.data();
      porEstado[m.status || 'sin estado'] = (porEstado[m.status || 'sin estado'] || 0) + 1;
      const cancha = m.location?.name || 'Sin cancha aliada';
      porCancha[cancha] = (porCancha[cancha] || 0) + 1;
      porModalidad[m.modality || 'Otra'] = (porModalidad[m.modality || 'Otra'] || 0) + 1;
      if (m.status !== 'cancelled') jugadores += Number(m.confirmedPlayers) || 0;
    });
    return res.status(200).json({
      usuarios: { total: usuarios, nuevos7, nuevos30 },
      equipos,
      partidos: { total: partidosTotal, ultimos30: partidos30, proximos, porEstado, porCancha, porModalidad, jugadoresConfirmados30: jugadores },
      pedidosPendientes,
      pagos: { activo: false },
    });
  } catch (error) {
    return sendError(res, error, 'No se pudo armar el resumen.');
  }
};

module.exports = {
  getPublicDay,
  createChangeRequest,
  listChangeRequests,
  resolveChangeRequest,
  getAdminSummary,
  isAdmin,
  checkSlotAvailable,
  listMyPitches,
  getDay,
  setBlock,
  updateConfig,
  listOwners,
  setOwnerPitches,
  getSlotAvailability,
  HttpError,
};
