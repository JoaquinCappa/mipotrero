const { admin } = require('../config/firebase');

/**
 * Verifica el token de App Check (header X-Firebase-AppCheck) para frenar bots y scripts.
 * - Si viene un token, tiene que ser valido.
 * - Si no viene, solo se rechaza cuando APP_CHECK_ENFORCE=true. Activarlo recien cuando
 *   el frontend tenga configurada la site key de reCAPTCHA y se vea trafico verificado en la consola.
 */
const verifyAppCheck = async (req, res, next) => {
  const token = req.header('X-Firebase-AppCheck');
  if (!token) {
    if (process.env.APP_CHECK_ENFORCE === 'true') {
      return res.status(401).json({ mensaje: 'No se pudo verificar la app. Actualiza la pagina.' });
    }
    return next();
  }
  try {
    await admin.appCheck().verifyToken(token);
    return next();
  } catch (_error) {
    return res.status(401).json({ mensaje: 'No se pudo verificar la app. Actualiza la pagina.' });
  }
};

module.exports = verifyAppCheck;
