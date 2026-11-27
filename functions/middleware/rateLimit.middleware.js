const crypto = require('crypto');
const { db } = require('../config/firebase');
const { Timestamp } = require('firebase-admin/firestore');

/**
 * Limita pedidos por IP con contadores en Firestore (coleccion rateLimits, sin acceso desde el cliente).
 * Se guardan en Firestore y no en memoria porque Cloud Functions corre varias instancias.
 * Conviene activar una politica TTL sobre el campo expireAt para que se borren solos.
 */
const rateLimit = ({ name, max, windowMs }) => async (req, res, next) => {
  const ip = req.ip || req.headers['x-forwarded-for'] || 'unknown';
  // Hash: no guardar IPs en claro.
  const key = crypto.createHash('sha256').update(`${name}:${ip}`).digest('hex').slice(0, 40);
  const ref = db.collection('rateLimits').doc(key);
  const now = Date.now();

  try {
    const allowed = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const data = snap.exists ? snap.data() : null;
      const fresh = !data || now - data.windowStart >= windowMs;
      const count = fresh ? 1 : data.count + 1;
      if (count > max) return false;
      tx.set(ref, {
        count,
        windowStart: fresh ? now : data.windowStart,
        expireAt: Timestamp.fromMillis((fresh ? now : data.windowStart) + windowMs),
      });
      return true;
    });
    if (!allowed) {
      res.set('Retry-After', String(Math.ceil(windowMs / 1000)));
      return res.status(429).json({ mensaje: 'Demasiados intentos. Proba de nuevo en unos minutos.' });
    }
  } catch (error) {
    // Si falla el limitador no bloqueamos al usuario: la API sigue funcionando.
    console.error(`rateLimit(${name}) fallo:`, error.message);
  }
  return next();
};

module.exports = rateLimit;
