const express = require('express');
const {
  updateTeam,
  getPublicProfile,
  leaveTeam,
  listTeams,
  createTeam,
  searchPlayers,
  invitePlayer,
  respondToInvitation,
  getPendingInvites,
  requestToJoinTeam,
  respondJoinRequest,
} = require('../controllers/equipos.controller');
const checkAuth = require('../middleware/auth.middleware');
const rateLimit = require('../middleware/rateLimit.middleware');
const router = express.Router();

router.get('/', checkAuth, listTeams);
router.post('/', checkAuth, createTeam);
router.patch('/:teamId', checkAuth, updateTeam);
router.get('/players/search', checkAuth, rateLimit({ name: 'playerSearch', max: 60, windowMs: 60 * 1000 }), searchPlayers);
router.get('/players/:uid', checkAuth, getPublicProfile);
router.post('/invite', checkAuth, invitePlayer);
router.post('/invite/respond', checkAuth, respondToInvitation);
router.get('/invites/pending', checkAuth, getPendingInvites);
router.post('/join-request', checkAuth, requestToJoinTeam);
router.post('/join-request/respond', checkAuth, respondJoinRequest);
router.post('/leave', checkAuth, leaveTeam);

module.exports = router;
