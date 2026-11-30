const express = require('express');
const checkAuth = require('../middleware/auth.middleware');
const {
  listMyPitches,
  getDay,
  setBlock,
  updateConfig,
  updateManagers,
  listManagers,
  createChangeRequest,
  listChangeRequests,
  resolveChangeRequest,
  getAdminSummary,
} = require('../controllers/turnos.controller');

const router = express.Router();

router.get('/mis-canchas', checkAuth, listMyPitches);
router.get('/admin/resumen', checkAuth, getAdminSummary);
router.get('/pedidos', checkAuth, listChangeRequests);
router.post('/pedidos/:requestId', checkAuth, resolveChangeRequest);
router.get('/:pitchId', checkAuth, getDay);
router.post('/:pitchId/bloqueos', checkAuth, setBlock);
router.patch('/:pitchId/config', checkAuth, updateConfig);
router.get('/:pitchId/encargados', checkAuth, listManagers);
router.post('/:pitchId/encargados', checkAuth, updateManagers);
router.post('/:pitchId/pedidos', checkAuth, createChangeRequest);

module.exports = router;
