const express = require('express');
const checkAuth = require('../middleware/auth.middleware');
const rateLimit = require('../middleware/rateLimit.middleware');
const {
  getStatus, createCheckout, adminSummary, settlePitch, requestWithdrawal, resolveWithdrawal, setPaymentsSwitch,
} = require('../controllers/pagos.controller');

// El webhook de Mercado Pago no va acá: se monta en server.js antes de App Check (Mercado Pago no manda ese token).
const router = express.Router();

router.get('/estado', checkAuth, getStatus);
router.post('/checkout', checkAuth, createCheckout);
router.get('/admin', checkAuth, adminSummary);
router.post('/admin/liquidar', checkAuth, settlePitch);
router.post('/admin/interruptor', checkAuth, setPaymentsSwitch);
router.post('/admin/arrepentimiento/:codigo', checkAuth, resolveWithdrawal);
// Botón de arrepentimiento: sin cuenta (lo exige la Res. 424/2020), con límite para evitar abuso.
router.post('/arrepentimiento', rateLimit({ name: 'withdrawal', max: 5, windowMs: 60 * 60 * 1000 }), requestWithdrawal);

module.exports = router;
