/**
 * Cobro online con Mercado Pago (Checkout Pro). La plata entra a la cuenta de Mi Potrero
 * y después Mi Potrero le paga a cada cancha (se marca en el panel de turnos).
 *
 * Se activa cuando existe el secreto MP_ACCESS_TOKEN (firebase functions:secrets:set MP_ACCESS_TOKEN).
 * Sin token, todo responde "no activado" y la app no muestra el botón de pago.
 * Datos: payments/{matchId}__{uid}
 */
const { db } = require('../config/firebase');
const { FieldValue } = require('firebase-admin/firestore');
const { isAdmin } = require('./turnos.controller');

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

const mpToken = () => (process.env.MP_ACCESS_TOKEN || '').trim();
const mpBase = () => process.env.MP_API_BASE || 'https://api.mercadopago.com';
const paymentsEnabled = () => Boolean(mpToken());
// Interruptor del panel de turnos: pausa los pagos nuevos. Devoluciones y avisos de MP siguen andando.
const switchRef = () => db.collection('config').doc('pagos');
const checkoutOpen = async () => paymentsEnabled() && (await switchRef().get()).data()?.apagado !== true;

const mpFetch = async (path, options = {}) => {
  const res = await fetch(`${mpBase()}${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mpToken()}`, ...(options.headers || {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error('Mercado Pago respondió con error', res.status, body?.message || '');
    throw new HttpError(502, 'Mercado Pago no respondió bien. Probá de nuevo en un rato.');
  }
  return body;
};

const paymentId = (matchId, uid) => `${matchId}__${uid}`;

// Quien cuenta en el partido: jugador suelto aceptado o confirmado por convocatoria / capitán.
const isParticipant = (match, uid) => (
  (match.individualPlayers || []).some((p) => p?.userId === uid)
  || ['teamA', 'teamB'].some((s) => match[s]?.captainId === uid
    || (Array.isArray(match[s]?.confirmedIds) && match[s].confirmedIds.includes(uid)))
);

// GET /pagos/estado?matchIds=a,b  -> si el cobro está activo y qué partidos ya pagó el usuario
const getStatus = async (req, res) => {
  try {
    if (!paymentsEnabled()) return res.status(200).json({ activo: false, pagos: {} });
    const activo = await checkoutOpen();
    const ids = String(req.query?.matchIds || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 30);
    const docs = await Promise.all(ids.map((id) => db.collection('payments').doc(paymentId(id, req.user.uid)).get()));
    const pagos = {};
    docs.forEach((d, i) => { if (d.exists) pagos[ids[i]] = d.data().status; });
    return res.status(200).json({ activo, pagos });
  } catch (error) {
    return sendError(res, error, 'No se pudo consultar el estado del pago.');
  }
};

// Origen de la web que pidió el pago (para volver ahí). Solo dominios conocidos.
const KNOWN_ORIGINS = new Set([
  'https://www.mipotrero.com.ar', 'https://mipotrero.com.ar', 'https://mi-potrero-82.web.app',
  'https://mi-potrero-82.firebaseapp.com', 'https://mi-potrero-pruebas.web.app',
  'https://mi-potrero-pruebas.firebaseapp.com', 'http://localhost:5000', 'http://127.0.0.1:5000',
]);
const returnOrigin = (req) => {
  const origin = (req.get('origin') || '').replace(/\/+$/, '').toLowerCase();
  return KNOWN_ORIGINS.has(origin) ? origin : 'https://www.mipotrero.com.ar';
};
const webhookUrl = (req) => {
  if (process.env.MP_WEBHOOK_URL) return process.env.MP_WEBHOOK_URL;
  const host = req.get('x-forwarded-host') || req.get('host');
  return `https://${host}/api/v1/pagos/webhook`;
};

// POST /pagos/checkout { matchId }  -> link de Mercado Pago para pagar el lugar
const createCheckout = async (req, res) => {
  const uid = req.user.uid;
  const matchId = String(req.body?.matchId || '').trim();
  if (!matchId) return res.status(400).json({ mensaje: 'matchId es requerido.' });
  try {
    if (!paymentsEnabled()) throw new HttpError(503, 'El pago online todavía no está activado.');
    if (!(await checkoutOpen())) throw new HttpError(503, 'El pago online está pausado por ahora. Arreglá el pago con el organizador.');
    const matchSnap = await db.collection('matches').doc(matchId).get();
    if (!matchSnap.exists) throw new HttpError(404, 'Partido no encontrado.');
    const match = matchSnap.data();
    if (match.status === 'cancelled') throw new HttpError(400, 'El partido está cancelado.');
    if (!isParticipant(match, uid)) throw new HttpError(403, 'Solo pagan los jugadores anotados en el partido.');
    const amount = Number(match.perPlayerCost) || 0;
    if (amount <= 0) throw new HttpError(400, 'Este partido no tiene precio cargado.');

    const ref = db.collection('payments').doc(paymentId(matchId, uid));
    const existing = await ref.get();
    if (existing.exists && existing.data().status === 'approved') throw new HttpError(409, 'Ya pagaste tu lugar en este partido.');

    const origin = returnOrigin(req);
    const back = (estado) => `${origin}/?pago=${estado}&partido=${encodeURIComponent(matchId)}`;
    const cancha = match.location?.name || 'Cancha a coordinar';
    const preference = await mpFetch('/checkout/preferences', {
      method: 'POST',
      body: JSON.stringify({
        items: [{
          id: matchId,
          title: `Turno ${match.modality || 'fútbol'} ${String(match.dateTime).replace('T', ' ')} · ${cancha}`,
          quantity: 1,
          currency_id: 'ARS',
          unit_price: amount,
        }],
        external_reference: paymentId(matchId, uid),
        back_urls: { success: back('ok'), pending: back('pendiente'), failure: back('error') },
        auto_return: 'approved',
        notification_url: webhookUrl(req),
        statement_descriptor: 'MI POTRERO',
        metadata: { match_id: matchId, user_id: uid },
      }),
    });

    await ref.set({
      matchId,
      userId: uid,
      amount,
      currency: 'ARS',
      pitchId: match.location?.id || null,
      pitchName: match.location?.name || null,
      matchDateTime: match.dateTime || null,
      preferenceId: preference.id || null,
      // Si se había bajado (pago anulado o devuelto) y volvió a anotarse, arranca de cero.
      status: existing.exists && !existing.data().voided ? existing.data().status : 'pending',
      voided: false,
      refundReason: FieldValue.delete(),
      refundError: FieldValue.delete(),
      settled: false,
      createdAt: existing.exists ? existing.data().createdAt : FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });

    // Con credenciales de prueba se usa el link de sandbox.
    const url = mpToken().startsWith('TEST-') ? (preference.sandbox_init_point || preference.init_point) : preference.init_point;
    return res.status(200).json({ url });
  } catch (error) {
    return sendError(res, error, 'No se pudo iniciar el pago.');
  }
};

// POST /pagos/webhook  (lo llama Mercado Pago). No confiamos en el cuerpo: consultamos el pago a Mercado Pago.
const MP_STATUS = { approved: 'approved', authorized: 'approved', in_process: 'pending', pending: 'pending', rejected: 'rejected', cancelled: 'rejected', refunded: 'refunded', charged_back: 'refunded' };
const handleWebhook = async (req, res) => {
  try {
    if (!paymentsEnabled()) return res.status(200).send('ok');
    const type = req.body?.type || req.query?.type || req.query?.topic;
    const id = req.body?.data?.id || req.query?.['data.id'] || req.query?.id;
    if (type !== 'payment' || !id || !/^\d{1,30}$/.test(String(id))) return res.status(200).send('ignored');

    const payment = await mpFetch(`/v1/payments/${encodeURIComponent(id)}`);
    const ref = String(payment.external_reference || '');
    if (!/^[^/]+__[^/]+$/.test(ref)) return res.status(200).send('ignored');
    const docRef = db.collection('payments').doc(ref);
    const snap = await docRef.get();
    if (!snap.exists) return res.status(200).send('unknown');
    const status = MP_STATUS[payment.status] || 'pending';
    // El monto tiene que coincidir con lo que pedimos.
    const amountOk = Number(payment.transaction_amount) >= Number(snap.data().amount);
    await docRef.update({
      status: status === 'approved' && !amountOk ? 'review' : status,
      mpPaymentId: String(payment.id),
      mpStatus: payment.status,
      paidAmount: Number(payment.transaction_amount) || null,
      paidAt: status === 'approved' ? FieldValue.serverTimestamp() : snap.data().paidAt || null,
      updatedAt: FieldValue.serverTimestamp(),
    });
    // Pagó después de que se cancelara el partido o de bajarse: se devuelve.
    if (status === 'approved' && amountOk && snap.data().voided) await refundOne(await docRef.get(), snap.data().refundReason || 'cancelado');
    return res.status(200).send('ok');
  } catch (error) {
    console.error('Error en webhook de Mercado Pago:', error.message);
    // 500 para que Mercado Pago reintente más tarde.
    return res.status(500).send('error');
  }
};

// ---- Devoluciones ----
// Regla: si se cancela el partido se devuelve a todos; si un jugador se baja, solo con 24 h o más de anticipación.
// La comisión de Mercado Pago la absorbe Mi Potrero (devolución total).
const REFUND_MIN_HOURS = 24;
const hoursUntil = (dateTime, nowMs = Date.now()) => (Date.parse(`${dateTime}:00-03:00`) - nowMs) / 36e5;
const canRefundOnLeave = (dateTime, nowMs = Date.now()) => hoursUntil(dateTime, nowMs) >= REFUND_MIN_HOURS;

const paymentDocs = async (matchId, userIds) => {
  if (!userIds) return (await db.collection('payments').where('matchId', '==', matchId).get()).docs;
  const snaps = await Promise.all(userIds.map((u) => db.collection('payments').doc(paymentId(matchId, u)).get()));
  return snaps.filter((s) => s.exists);
};

const refundOne = async (doc, reason) => {
  const p = doc.data();
  if (p.status !== 'approved' || !p.mpPaymentId) {
    // Todavía no se acreditó: si después se aprueba, el webhook la devuelve.
    if (['pending', 'review'].includes(p.status)) await doc.ref.update({ voided: true, refundReason: reason, updatedAt: FieldValue.serverTimestamp() });
    return null;
  }
  try {
    const refund = await mpFetch(`/v1/payments/${encodeURIComponent(p.mpPaymentId)}/refunds`, {
      method: 'POST',
      headers: { 'X-Idempotency-Key': `refund-${doc.id}` },
      body: '{}',
    });
    await doc.ref.update({
      status: 'refunded', voided: true, refundReason: reason, refundId: String(refund.id || ''), refundError: FieldValue.delete(),
      refundedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
    });
    return { ok: true, amount: Number(p.paidAmount || p.amount) || 0 };
  } catch (error) {
    // Queda aprobada y marcada: aparece en el panel como devolución pendiente.
    await doc.ref.update({ voided: true, refundReason: reason, refundError: error.message, updatedAt: FieldValue.serverTimestamp() });
    return { ok: false, amount: Number(p.paidAmount || p.amount) || 0 };
  }
};

// Devuelve los pagos de un partido (de todos o de algunos jugadores). Nunca tira error: el partido ya cambió.
const refundMatchPayments = async ({ matchId, userIds = null, reason }) => {
  const out = { devueltos: 0, fallidos: 0, monto: 0 };
  if (!paymentsEnabled()) return out;
  try {
    const docs = await paymentDocs(matchId, userIds);
    for (const doc of docs) {
      const r = await refundOne(doc, reason);
      if (!r) continue;
      if (r.ok) { out.devueltos += 1; out.monto += r.amount; } else out.fallidos += 1;
    }
  } catch (error) {
    console.error('No se pudieron devolver los pagos del partido', matchId, error.message);
  }
  return out;
};

// Cuántos de estos jugadores ya pagaron (para avisar que no se devuelve).
const countApprovedPayments = async (matchId, userIds) => {
  if (!paymentsEnabled()) return 0;
  const docs = await paymentDocs(matchId, userIds).catch(() => []);
  return docs.filter((d) => d.data().status === 'approved').length;
};

// POST /pagos/arrepentimiento (público, sin cuenta): botón de arrepentimiento (Res. 424/2020).
// Guarda el pedido y devuelve un código; la devolución la gestiona Mi Potrero a mano desde el panel.
const requestWithdrawal = async (req, res) => {
  try {
    const clean = (v, max) => String(v || '').trim().replace(/\s+/g, ' ').slice(0, max);
    const nombre = clean(req.body?.nombre, 80);
    const email = clean(req.body?.email, 120).toLowerCase();
    const detalle = clean(req.body?.detalle, 500);
    const fechaPago = clean(req.body?.fechaPago, 10);
    if (nombre.length < 2) throw new HttpError(400, 'Escribí tu nombre.');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, 'Escribí un email válido para responderte.');
    if (fechaPago && !/^\d{4}-\d{2}-\d{2}$/.test(fechaPago)) throw new HttpError(400, 'Fecha de pago inválida.');
    const codigo = `ARR-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    await db.collection('withdrawalRequests').doc(codigo).set({
      codigo, nombre, email, detalle, fechaPago: fechaPago || null, status: 'pending', createdAt: FieldValue.serverTimestamp(),
    });
    return res.status(201).json({ codigo, mensaje: `Recibimos tu pedido. Tu código es ${codigo}. Te escribimos a ${email} para gestionar la devolución.` });
  } catch (error) {
    return sendError(res, error, 'No se pudo registrar el pedido. Escribinos por mail o WhatsApp.');
  }
};

// POST /pagos/admin/arrepentimiento/:codigo (Mi Potrero): marcar el pedido como resuelto
const resolveWithdrawal = async (req, res) => {
  try {
    if (!isAdmin(req.user)) throw new HttpError(403, 'Solo el equipo de Mi Potrero resuelve estos pedidos.');
    const ref = db.collection('withdrawalRequests').doc(String(req.params.codigo || ''));
    const snap = await ref.get();
    if (!snap.exists) throw new HttpError(404, 'Pedido no encontrado.');
    await ref.update({ status: 'resolved', resolvedBy: req.user.uid, resolvedAt: FieldValue.serverTimestamp() });
    return res.status(200).json({ mensaje: 'Pedido marcado como resuelto.' });
  } catch (error) {
    return sendError(res, error, 'No se pudo actualizar el pedido.');
  }
};

// GET /pagos/admin  (Mi Potrero): cobrado y adeudado a cada cancha
const adminSummary = async (req, res) => {
  try {
    if (!isAdmin(req.user)) throw new HttpError(403, 'Solo el equipo de Mi Potrero ve los pagos.');
    const [snap, refundedSnap, withdrawalsSnap] = await Promise.all([
      db.collection('payments').where('status', '==', 'approved').limit(2000).get(),
      db.collection('payments').where('status', '==', 'refunded').limit(2000).get(),
      db.collection('withdrawalRequests').where('status', '==', 'pending').limit(100).get(),
    ]);
    const arrepentimientos = withdrawalsSnap.docs.map((d) => {
      const w = d.data();
      return { codigo: w.codigo, nombre: w.nombre, email: w.email, detalle: w.detalle, fechaPago: w.fechaPago };
    });
    const porCancha = {};
    let total = 0;
    const devolucionesPendientes = [];
    snap.docs.forEach((d) => {
      if (d.data().voided) {
        const p = d.data();
        devolucionesPendientes.push({ cancha: p.pitchName || 'Sin cancha aliada', partido: p.matchDateTime || '', monto: Number(p.paidAmount || p.amount) || 0, mpPaymentId: p.mpPaymentId || null });
        return;
      }
      const p = d.data();
      const key = p.pitchId || 'sin-cancha';
      porCancha[key] = porCancha[key] || { pitchId: p.pitchId || null, cancha: p.pitchName || 'Sin cancha aliada', cobrado: 0, aPagar: 0, pagos: 0 };
      porCancha[key].cobrado += Number(p.paidAmount || p.amount) || 0;
      porCancha[key].pagos += 1;
      if (!p.settled) porCancha[key].aPagar += Number(p.paidAmount || p.amount) || 0;
      total += Number(p.paidAmount || p.amount) || 0;
    });
    const devuelto = refundedSnap.docs.reduce((s, d) => s + (Number(d.data().paidAmount || d.data().amount) || 0), 0);
    return res.status(200).json({ activo: paymentsEnabled(), cobrando: await checkoutOpen(), total, canchas: Object.values(porCancha), devuelto, devolucionesPendientes, arrepentimientos });
  } catch (error) {
    return sendError(res, error, 'No se pudieron cargar los pagos.');
  }
};

// POST /pagos/admin/liquidar { pitchId }  (Mi Potrero): marca como pagado a la cancha todo lo cobrado hasta ahora
const settlePitch = async (req, res) => {
  try {
    if (!isAdmin(req.user)) throw new HttpError(403, 'Solo el equipo de Mi Potrero liquida a las canchas.');
    const pitchId = String(req.body?.pitchId || '').trim();
    if (!pitchId) throw new HttpError(400, 'Falta la cancha.');
    const snap = await db.collection('payments')
      .where('pitchId', '==', pitchId)
      .where('status', '==', 'approved')
      .get();
    const pending = snap.docs.filter((d) => !d.data().settled && !d.data().voided);
    if (!pending.length) throw new HttpError(400, 'No hay nada pendiente de pagar a esa cancha.');
    const total = pending.reduce((sum, d) => sum + (Number(d.data().paidAmount || d.data().amount) || 0), 0);
    for (let i = 0; i < pending.length; i += 400) {
      const batch = db.batch();
      pending.slice(i, i + 400).forEach((d) => batch.update(d.ref, { settled: true, settledAt: FieldValue.serverTimestamp(), settledBy: req.user.uid }));
      await batch.commit();
    }
    await db.collection('pitchSettlements').add({ pitchId, total, payments: pending.length, by: req.user.uid, createdAt: FieldValue.serverTimestamp() });
    return res.status(200).json({ mensaje: `Marcaste $${total.toLocaleString('es-AR')} como pagados a la cancha.`, total });
  } catch (error) {
    return sendError(res, error, 'No se pudo registrar el pago a la cancha.');
  }
};

// POST /pagos/admin/interruptor { cobrando: true|false }  (Mi Potrero): prende o apaga el pago online
const setPaymentsSwitch = async (req, res) => {
  try {
    if (!isAdmin(req.user)) throw new HttpError(403, 'Solo el equipo de Mi Potrero prende o apaga los pagos.');
    if (typeof req.body?.cobrando !== 'boolean') throw new HttpError(400, 'Falta indicar si se cobra o no.');
    await switchRef().set({ apagado: !req.body.cobrando, updatedAt: FieldValue.serverTimestamp(), updatedBy: req.user.uid }, { merge: true });
    return res.status(200).json({ cobrando: req.body.cobrando, mensaje: req.body.cobrando ? 'Pago online prendido.' : 'Pago online apagado. Los jugadores ya no ven el botón de pagar.' });
  } catch (error) {
    return sendError(res, error, 'No se pudo cambiar el pago online.');
  }
};

module.exports = {
  setPaymentsSwitch,
  getStatus, createCheckout, handleWebhook, adminSummary, settlePitch, paymentsEnabled, requestWithdrawal, resolveWithdrawal,
  refundMatchPayments, countApprovedPayments, canRefundOnLeave, REFUND_MIN_HOURS,
};
