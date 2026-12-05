const express = require('express');
const cors = require('cors');
const apiRoutes = require('./routes/index');
const { getEnvironmentInfo } = require('./config/firebase');
const verifyAppCheck = require('./middleware/appCheck.middleware');
const { handleWebhook } = require('./controllers/pagos.controller');

const normalizeOrigin = (value) => {
  if (!value || typeof value !== 'string') return '';
  return value.trim().replace(/\/+$/, '').toLowerCase();
};

const buildAllowedOrigins = () => {
  const fromEnv =
    process.env.SECURITY_ALLOWED_ORIGINS ||
    process.env.ALLOWED_RETURN_ORIGINS ||
    process.env.ALLOWED_ORIGINS ||
    '';

  const defaults = [
    // Producción
    'https://mi-potrero-82.web.app',
    'https://mi-potrero-82.firebaseapp.com',
    'https://mipotrero.com.ar',
    'https://www.mipotrero.com.ar',
    // Pruebas (mi-potrero-pruebas)
    'https://mi-potrero-pruebas.web.app',
    'https://mi-potrero-pruebas.firebaseapp.com',
    // Desarrollo Local
    'http://localhost:5000',
    'http://localhost:5173',
    'http://127.0.0.1:5000',
    'http://127.0.0.1:5173',
  ];

  const entries = fromEnv
    .split(',')
    .map((item) => normalizeOrigin(item))
    .filter(Boolean);

  const allowed = new Set(defaults.map(normalizeOrigin));
  entries.forEach((item) => allowed.add(item));

  return allowed;
};

const allowedOrigins = buildAllowedOrigins();

const corsOptions = {
  origin: (origin, callback) => {
    if (!origin) {
      return callback(null, true);
    }
    const normalized = normalizeOrigin(origin);
    if (allowedOrigins.has(normalized)) {
      return callback(null, true);
    }
    console.warn(`CORS bloqueado para origen no permitido: ${origin}`);
    return callback(new Error('Origen no permitido por CORS'));
  },
  methods: ['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE'],
  allowedHeaders: ['Authorization', 'Content-Type', 'X-Requested-With', 'X-Firebase-AppCheck'],
  maxAge: 3600,
};

const app = express();
app.disable('x-powered-by');
// Detras del proxy de Google: req.ip es la IP real del cliente (para el limitador).
app.set('trust proxy', true);

app.use(cors(corsOptions));
app.use(express.json());

// Middleware informativo de entorno
app.use((_req, res, next) => {
  const envInfo = getEnvironmentInfo();
  res.setHeader('X-Environment', envInfo.env);
  res.setHeader('X-Firebase-Project', envInfo.projectId);
  next();
});

// Aviso de Mercado Pago: público y sin App Check (lo llama Mercado Pago, no la app).
app.post('/api/v1/pagos/webhook', handleWebhook);
app.use('/api/v1', verifyAppCheck, apiRoutes);

app.get('/', (_req, res) => {
  const envInfo = getEnvironmentInfo();
  res.status(200).json({
    message: 'Bienvenido a la API de Mi Potrero (v1)',
    environment: envInfo.env,
    project: envInfo.projectId
  });
});

module.exports = app;
