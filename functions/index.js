/**
 * Cloud Functions de Mi Potrero.
 * Toda la logica vive en la API Express (server.js -> /api/v1).
 * Las funciones callable viejas (createTeam, invitePlayer, createMatch, joinMatch,
 * respondToInvitation) se eliminaron: el frontend no las usaba y salteaban validaciones.
 */
const { onRequest } = require('firebase-functions/v2/https');
const { setGlobalOptions } = require('firebase-functions/v2');

setGlobalOptions({ region: 'us-central1' });

const app = require('./server');
exports.api = onRequest(app);
