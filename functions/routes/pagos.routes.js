const express = require('express');
const checkAuth = require('../middleware/auth.middleware');
const { getStatus, createCheckout, adminSummary, settlePitch } = require('../controllers/pagos.controller');

// El webhook de Mercado Pago no va acá: se monta en server.js antes de App Check (Mercado Pago no manda ese token).
const router = express.Router();

router.get('/estado', checkAuth, getStatus);
router.post('/checkout', checkAuth, createCheckout);
router.get('/admin', checkAuth, adminSummary);
router.post('/admin/liquidar', checkAuth, settlePitch);

module.exports = router;
