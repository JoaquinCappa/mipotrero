/**
 * Cloud Functions de Mi Potrero.
 * Toda la logica vive en la API Express (server.js -> /api/v1).
 * Las funciones callable viejas (createTeam, invitePlayer, createMatch, joinMatch,
 * respondToInvitation) se eliminaron: el frontend no las usaba y salteaban validaciones.
 */
const { onRequest } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { setGlobalOptions } = require('firebase-functions/v2');

setGlobalOptions({ region: 'us-central1' });

const app = require('./server');
// Cobro online: cuando exista el secreto, agregar { secrets: ['MP_ACCESS_TOKEN'] } como primer parámetro.
exports.api = onRequest(app);

// Recordatorios de partidos: 24 h y 2 h antes, a los jugadores anotados.
const { sendMatchReminders } = require('./controllers/partidos.controller');
exports.matchReminders = onSchedule(
  { schedule: 'every 30 minutes', timeZone: 'America/Argentina/Mendoza' },
  async () => {
    const result = await sendMatchReminders();
    console.log('Recordatorios enviados', result);
  }
);
