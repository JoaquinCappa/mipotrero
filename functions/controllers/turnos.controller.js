/**
 * Gestión de turnos de las canchas aliadas (página /turnos.html).
 * - El equipo de Mi Potrero (admin) ve y gestiona todas las canchas y asigna encargados.
 * - Cada encargado ve y gestiona solo las canchas que tiene asignadas.
 * Datos: pitches/{pitchId} (configuración) y pitchBlocks/{pitchId}_{fechaHora} (horarios bloqueados).
 */
const { db } = require('../config/firebase');
const { FieldValue } = require('firebase-admin/firestore');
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
    const pitch = await assertCanManage(req, req.params.pitchId);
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

// POST /turnos/:pitchId/encargados { uid, action: 'add' | 'remove' }  (solo admin)
const updateManagers = async (req, res) => {
  try {
    if (!isAdmin(req.user)) throw new HttpError(403, 'Solo el equipo de Mi Potrero asigna encargados.');
    const pitch = await loadPitch(req.params.pitchId);
    const uid = String(req.body?.uid || '').trim();
    const action = req.body?.action;
    if (!uid || !['add', 'remove'].includes(action)) throw new HttpError(400, 'Datos inválidos.');
    if (action === 'add') {
      const userSnap = await db.collection('users').doc(uid).get();
      if (!userSnap.exists) throw new HttpError(404, 'No encontramos a ese usuario.');
    }
    await db.collection('pitches').doc(pitch.id).set({
      managers: action === 'add' ? FieldValue.arrayUnion(uid) : FieldValue.arrayRemove(uid),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return res.status(200).json({ mensaje: action === 'add' ? 'Encargado agregado.' : 'Encargado quitado.' });
  } catch (error) {
    return sendError(res, error, 'No se pudieron actualizar los encargados.');
  }
};

// GET /turnos/:pitchId/encargados (solo admin): nombres de los encargados
const listManagers = async (req, res) => {
  try {
    if (!isAdmin(req.user)) throw new HttpError(403, 'Solo el equipo de Mi Potrero ve los encargados.');
    const pitch = await loadPitch(req.params.pitchId);
    const docs = await Promise.all(pitch.managers.map((id) => db.collection('users').doc(id).get()));
    return res.status(200).json({
      encargados: docs.map((d) => ({ uid: d.id, nombre: d.exists ? d.data().nombre || 'Usuario' : '(usuario borrado)' })),
    });
  } catch (error) {
    return sendError(res, error, 'No se pudieron cargar los encargados.');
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

module.exports = {
  isAdmin,
  checkSlotAvailable,
  listMyPitches,
  getDay,
  setBlock,
  updateConfig,
  updateManagers,
  listManagers,
  getSlotAvailability,
  HttpError,
};
