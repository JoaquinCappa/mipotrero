const express = require('express');
const {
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
} = require('../controllers/partidos.controller');
const checkAuth = require('../middleware/auth.middleware');
const { getSlotAvailability, getPublicDay } = require('../controllers/turnos.controller');
const rateLimit = require('../middleware/rateLimit.middleware');
const router = express.Router();

router.get('/pitches', listPitchOptions);
router.get('/pitches/:pitchId/disponible', checkAuth, getSlotAvailability);
router.get('/pitches/:pitchId/dia', checkAuth, getPublicDay);
router.get('/public', rateLimit({ name: 'publicMatches', max: 60, windowMs: 60 * 1000 }), listPublicMatches);
router.post('/', checkAuth, createMatch);
router.get('/', checkAuth, getMatches);
router.post('/join', checkAuth, joinMatch);
router.post('/cancel', checkAuth, cancelMatch);
router.post('/confirm', checkAuth, respondCallUp);
router.post('/leave', checkAuth, leaveMatch);
router.post('/individual/request', checkAuth, requestIndividualJoin);
router.post('/individual/respond', checkAuth, respondIndividualJoin);
router.get('/individual/pending', checkAuth, listIndividualRequests);

module.exports = router;
