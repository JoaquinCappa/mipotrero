const express = require('express');
const {
  registerUser,
  getProfile,
  linkPhoneNumber,
  validateProfileFields,
  checkPhoneAvailabilityPublic,
  startPhoneVerification,
  savePushToken,
  deleteAccount,
  checkUsernamePublic,
} = require('../controllers/auth.controller');
const checkAuth = require('../middleware/auth.middleware');
const rateLimit = require('../middleware/rateLimit.middleware');
const router = express.Router();

router.post('/register', rateLimit({ name: 'register', max: 5, windowMs: 60 * 60 * 1000 }), registerUser);
router.post('/phone', checkAuth, linkPhoneNumber);
router.post('/phone/pending', checkAuth, rateLimit({ name: 'phonePending', max: 10, windowMs: 60 * 60 * 1000 }), startPhoneVerification);
router.post('/name/check', rateLimit({ name: 'nameCheck', max: 40, windowMs: 60 * 1000 }), checkUsernamePublic);
router.post('/phone/check', rateLimit({ name: 'phoneCheck', max: 20, windowMs: 10 * 60 * 1000 }), checkPhoneAvailabilityPublic);
router.post('/profile/validate', checkAuth, validateProfileFields);
router.post('/push-token', checkAuth, savePushToken);
router.delete('/account', checkAuth, deleteAccount);
// No necesitamos una ruta de login aquí, ya que el frontend usa el Client SDK 
// y el token se genera automáticamente, pero incluimos una ruta de perfil protegida.
router.get('/profile', checkAuth, getProfile);

module.exports = router;
