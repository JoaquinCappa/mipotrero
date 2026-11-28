const express = require('express');
const checkAuth = require('../middleware/auth.middleware');
const {
  listMyPitches,
  getDay,
  setBlock,
  updateConfig,
  updateManagers,
  listManagers,
} = require('../controllers/turnos.controller');

const router = express.Router();

router.get('/mis-canchas', checkAuth, listMyPitches);
router.get('/:pitchId', checkAuth, getDay);
router.post('/:pitchId/bloqueos', checkAuth, setBlock);
router.patch('/:pitchId/config', checkAuth, updateConfig);
router.get('/:pitchId/encargados', checkAuth, listManagers);
router.post('/:pitchId/encargados', checkAuth, updateManagers);

module.exports = router;
