/**
 * SISTEMA DE CONFIGURACIÓN Y AISLAMIENTO ESTRICTO DE ENTORNOS — MI POTRERO
 * Política: Fail-Closed (Cierre por defecto ante hostnames no reconocidos o discrepancias).
 * 
 * Reglas Fundamentales:
 * 1. Producción solo puede activarse en dominios oficiales explícitos.
 * 2. Jamás se permite fallback a producción ante hosts desconocidos o IPs locales.
 * 3. Las variables del navegador (?env=production) no pueden habilitar producción en hosts no autorizados.
 * 4. Staging mantiene la API bloqueada hasta que exista un despliegue verificado.
 */
(function (global) {
  'use strict';

  // 1. LISTA BLANCA ESTRICTA DE DOMINIOS
  const PRODUCTION_HOSTNAMES = new Set([
    'mi-potrero-82.web.app',
    'mi-potrero-82.firebaseapp.com',
    'mipotrero.com.ar',
    'www.mipotrero.com.ar'
  ]);

  const STAGING_HOSTNAMES = new Set([
    'mi-potrero-partidos.web.app',
    'mi-potrero-partidos.firebaseapp.com',
    'mi-potrero-staging.web.app',
    'mi-potrero-staging.firebaseapp.com',
    'staging.mipotrero.com.ar'
  ]);

  const LOCAL_DEV_HOSTNAMES = new Set([
    'localhost',
    '127.0.0.1'
  ]);

  // Expresión regular para detectar IPs privadas de red local (RFC 1918)
  const PRIVATE_IP_REGEX = /^(192\.168\.|10\.|172\.(1[6-9]|2[0-9]|3[0-1])\.)/;

  // 2. DEFINICIÓN DE ENTORNOS
  const ENVIRONMENTS = {
    development: {
      name: 'development',
      projectId: 'mi-potrero-partidos',
      apiBase: 'http://localhost:5001/mi-potrero-partidos/us-central1/api/api/v1',
      apiBlocked: false,
      firebaseConfig: {
        apiKey: 'AIzaSyBRo2ZoKk-XbgPkNl1BOtRcGhSB4JEuocM',
        authDomain: 'mi-potrero-partidos.firebaseapp.com',
        projectId: 'mi-potrero-partidos',
        storageBucket: 'mi-potrero-partidos.firebasestorage.app',
        messagingSenderId: '555922222113',
        appId: '1:555922222113:web:dd2f79d5e20f0d96cac760'
      },
      adminEmails: ['mipotrerooficial+dev@gmail.com'],
      fcmVapidKey: '',
      // Site key de reCAPTCHA v3 registrada en Firebase App Check (vacio = App Check apagado).
      appCheckSiteKey: '',
      isProduction: false
    },
    staging: {
      name: 'staging',
      projectId: 'mi-potrero-partidos',
      apiBase: 'https://us-central1-mi-potrero-partidos.cloudfunctions.net/api/api/v1',
      apiBlocked: false,
      firebaseConfig: {
        apiKey: 'AIzaSyBRo2ZoKk-XbgPkNl1BOtRcGhSB4JEuocM',
        authDomain: 'mi-potrero-partidos.firebaseapp.com',
        projectId: 'mi-potrero-partidos',
        storageBucket: 'mi-potrero-partidos.firebasestorage.app',
        messagingSenderId: '555922222113',
        appId: '1:555922222113:web:dd2f79d5e20f0d96cac760'
      },
      adminEmails: ['mipotrerooficial+staging@gmail.com'],
      fcmVapidKey: '',
      // Site key de reCAPTCHA v3 registrada en Firebase App Check (vacio = App Check apagado).
      appCheckSiteKey: '',
      isProduction: false
    },
    production: {
      name: 'production',
      projectId: 'mi-potrero-82',
      apiBase: 'https://api-3cjz3n6ona-uc.a.run.app/api/v1',
      apiBlocked: false,
      firebaseConfig: {
        apiKey: 'AIzaSyBL5df93NYGv5kYoXREGimdY9HSvF5v-To',
        authDomain: 'mi-potrero-82.firebaseapp.com',
        projectId: 'mi-potrero-82',
        storageBucket: 'mi-potrero-82.firebasestorage.app',
        messagingSenderId: '1076957719235',
        appId: '1:1076957719235:web:8280c3d168a09948089076'
      },
      adminEmails: ['mipotrerooficial@gmail.com'],
      fcmVapidKey: 'BC9t6eKxXniMpLi75kaR_WzF5W7_-eCrxKmcQPvjNHAeK2d5ajNOTEKOce-1MVI-5a_oiNWugCzhvFdBkOZ_F_s',
      // Site key de reCAPTCHA v3 registrada en Firebase App Check (vacio = App Check apagado).
      appCheckSiteKey: '6LeoDRksAAAAAPqaoObuuxUzXbju4GY6Q-D7r2ja',
      isProduction: true
    }
  };

  // Función para escapar texto en HTML
  function escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // Renderiza pantalla de bloqueo si el entorno no está autorizado
  function renderUnauthorizedUI(host, reason) {
    if (typeof document !== 'undefined') {
      const render = () => {
        if (!document.body) return;
        document.body.innerHTML = `
          <div style="min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0b1320;color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;padding:1.5rem;box-sizing:border-box;">
            <div style="max-width:520px;width:100%;background:#131d2e;padding:2.5rem;border-radius:1rem;border:1px solid #ef4444;box-shadow:0 20px 30px -10px rgba(0,0,0,0.7);text-align:center;">
              <div style="font-size:3rem;margin-bottom:1rem;line-height:1;">🛡️</div>
              <h1 style="color:#ef4444;font-size:1.4rem;margin:0 0 0.75rem 0;font-weight:700;letter-spacing:-0.02em;">ENTORNO NO AUTORIZADO</h1>
              <p style="color:#94a3b8;font-size:0.95rem;line-height:1.5;margin:0 0 1.25rem 0;">
                El origen <code style="background:#1e293b;color:#38bdf8;padding:0.2rem 0.45rem;border-radius:0.35rem;font-size:0.9em;word-break:break-all;">${escapeHtml(host || '(hostname vacío)')}</code> no está autorizado para acceder a Mi Potrero.
              </p>
              <div style="background:rgba(239,68,68,0.1);border-left:3px solid #ef4444;padding:0.75rem 1rem;text-align:left;margin-bottom:1.5rem;border-radius:0.25rem;">
                <span style="color:#fca5a5;font-size:0.85rem;line-height:1.4;display:block;">${escapeHtml(reason)}</span>
              </div>
              <p style="color:#64748b;font-size:0.8rem;margin:0;">
                Seguridad DevOps: Acceso bloqueado de forma estricta (Fail-Closed) para prevenir conexiones cruzadas con producción.
              </p>
            </div>
          </div>
        `;
      };

      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', render);
      } else {
        render();
      }
    }
  }

  // 3. MOTOR DE DETECCIÓN Y RESOLUCIÓN DE ENTORNO
  function resolveEnvironment() {
    const host = (global.location && global.location.hostname) ? global.location.hostname.trim().toLowerCase() : '';
    const searchParams = (global.location && global.location.search) ? new URLSearchParams(global.location.search) : null;
    const requestedEnv = searchParams ? searchParams.get('env') : (global.__APP_ENV || null);

    // BARRERA 1: Si no hay hostname (ej. file:// o ejecución no estándar)
    if (!host) {
      renderUnauthorizedUI('', 'Acceso directo sin hostname no permitido.');
      throw new Error('[SEGURIDAD FAIL-CLOSED] Hostname no definido. Inicialización detenida.');
    }

    // BARRERA 2: Protección estricta de Producción
    // Bajo ninguna circunstancia se permite habilitar producción fuera de sus dominios oficiales
    if (requestedEnv === 'production' && !PRODUCTION_HOSTNAMES.has(host)) {
      const msg = `Intento denegado de forzar entorno 'production' desde host no oficial (${host}).`;
      renderUnauthorizedUI(host, msg);
      throw new Error(`[SEGURIDAD BLOQUEANTE] ${msg}`);
    }

    // CASO A: Dominio oficial de Producción
    if (PRODUCTION_HOSTNAMES.has(host)) {
      return 'production';
    }

    // CASO B: Dominio oficial de Staging
    if (STAGING_HOSTNAMES.has(host)) {
      return 'staging';
    }

    // CASO C: Desarrollo Local (localhost / 127.0.0.1)
    if (LOCAL_DEV_HOSTNAMES.has(host)) {
      // En localhost permitimos explícitamente simular staging para QA previo
      if (requestedEnv === 'staging') {
        return 'staging';
      }
      return 'development';
    }

    // CASO D: IP de red local (ej. 192.168.x.x, 10.x.x.x) para pruebas móviles
    if (PRIVATE_IP_REGEX.test(host)) {
      // Solo se permite si el tester solicita explícitamente el entorno Staging
      if (requestedEnv === 'staging') {
        console.warn(`[Mi Potrero Security] Acceso LAN IP (${host}) concedido para pruebas controladas en STAGING.`);
        return 'staging';
      }
      // Sin bandera explícita, se bloquea por defecto (NUNCA va a producción)
      const msg = `Acceso desde IP privada (${host}) bloqueado por defecto. Para pruebas móviles en Staging agregue '?env=staging'.`;
      renderUnauthorizedUI(host, msg);
      throw new Error(`[SEGURIDAD FAIL-CLOSED] ${msg}`);
    }

    // CASO E: Host desconocido, túnel no autorizado, etc.
    // BLOQUEO ABSOLUTO: Cero fallback a producción
    const msg = `El hostname '${host}' no figura en la lista blanca de entornos autorizados.`;
    renderUnauthorizedUI(host, msg);
    throw new Error(`[SEGURIDAD FAIL-CLOSED] ${msg}`);
  }

  // 4. EJECUCIÓN DEL RESOLVEDOR Y VERIFICACIÓN
  let activeEnvName = null;
  try {
    activeEnvName = resolveEnvironment();
  } catch (err) {
    // Desactivar variables para evitar cualquier uso accidental
    global.__current_env = null;
    global.__firebase_config = null;
    global.__app_id = null;
    global.__api_base = null;
    global.__api_blocked = true;
    throw err;
  }

  const activeConfig = ENVIRONMENTS[activeEnvName];
  if (!activeConfig) {
    renderUnauthorizedUI(global.location?.hostname, 'Configuración inexistente para: ' + activeEnvName);
    throw new Error('[SEGURIDAD FAIL-CLOSED] Configuración no encontrada para entorno: ' + activeEnvName);
  }

  // BARRERA 3: Validación de integridad cruzada
  if (activeEnvName !== 'production' && activeConfig.firebaseConfig.projectId === 'mi-potrero-82') {
    const fatalMsg = `Violación crítica: El entorno '${activeEnvName}' tiene asignado el projectId de producción (mi-potrero-82).`;
    renderUnauthorizedUI(global.location?.hostname, fatalMsg);
    throw new Error(`[SEGURIDAD BLOQUEANTE] ${fatalMsg}`);
  }

  if (activeEnvName === 'staging' && activeConfig.firebaseConfig.projectId !== 'mi-potrero-partidos' && activeConfig.firebaseConfig.projectId !== 'mi-potrero-staging') {
    const fatalMsg = `Staging debe apuntar exclusivamente a 'mi-potrero-partidos'. Asignado: '${activeConfig.firebaseConfig.projectId}'.`;
    renderUnauthorizedUI(global.location?.hostname, fatalMsg);
    throw new Error(`[SEGURIDAD BLOQUEANTE] ${fatalMsg}`);
  }

  // 5. INYECCIÓN SEGURA EN EL ENTORNO GLOBAL
  global.__current_env = activeEnvName;
  global.__firebase_config = JSON.stringify(activeConfig.firebaseConfig);
  global.__app_id = activeConfig.projectId;
  global.__api_base = activeConfig.apiBase;
  global.__api_blocked = activeConfig.apiBlocked;
  global.__api_blocked_reason = activeConfig.apiBlockedReason || '';
  global.__fcm_vapid_key = activeConfig.fcmVapidKey;
  global.__app_check_site_key = activeConfig.appCheckSiteKey || '';
  global.__admin_emails = activeConfig.adminEmails;
  global.__env_info = {
    environment: activeEnvName,
    projectId: activeConfig.projectId,
    apiBase: activeConfig.apiBase,
    apiBlocked: activeConfig.apiBlocked,
    isProduction: activeConfig.isProduction
  };

  console.info(`%c[Mi Potrero Security] Entorno verificado: [${activeEnvName.toUpperCase()}] -> Proyecto: ${activeConfig.projectId}`, 'color:#10b981;font-weight:bold;');

})(typeof window !== 'undefined' ? window : globalThis);
