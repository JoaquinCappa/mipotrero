const admin = require('firebase-admin');
const fs = require('fs');

// Inicialización de Firebase Admin
// Cuando se ejecuta en Firebase Cloud Functions, la variable de entorno
// FIREBASE_CONFIG está disponible y se utiliza automáticamente.
if (admin.apps.length === 0) {
    admin.initializeApp();
}

const db = admin.firestore();
const auth = admin.auth();

/**
 * Resuelve el projectId real a partir de múltiples fuentes verificables,
 * priorizando la credencial criptográfica por sobre variables de entorno fácilmente manipulables.
 */
function resolveEffectiveProjectId() {
    // 1. Archivo de credenciales de cuenta de servicio (si está definido)
    if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
        try {
            if (fs.existsSync(process.env.GOOGLE_APPLICATION_CREDENTIALS)) {
                const raw = fs.readFileSync(process.env.GOOGLE_APPLICATION_CREDENTIALS, 'utf8');
                const parsed = JSON.parse(raw);
                if (parsed.project_id) {
                    return parsed.project_id;
                }
            }
        } catch (_err) {
            // Error de lectura/parseo, continúa con los siguientes checks
        }
    }

    // 2. Opciones de inicialización explícitas de la app de Firebase Admin
    if (admin.apps.length > 0) {
        const appOpts = admin.app().options || {};
        if (appOpts.projectId) {
            return appOpts.projectId;
        }
        if (appOpts.credential && appOpts.credential.projectId) {
            return appOpts.credential.projectId;
        }
    }

    // 3. Metadata oficial inyectada por Cloud Functions runtime
    if (process.env.FIREBASE_CONFIG) {
        try {
            const parsed = JSON.parse(process.env.FIREBASE_CONFIG);
            if (parsed.projectId) {
                return parsed.projectId;
            }
        } catch (_err) {
            // Ignorar error de parseo
        }
    }

    // 4. Variables de entorno de Google Cloud (GCLOUD_PROJECT / GOOGLE_CLOUD_PROJECT)
    return process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || '';
}

/**
 * Obtiene la información del proyecto y entorno activo con validación de contradicciones.
 */
function getEnvironmentInfo() {
    const effectiveProjectId = resolveEffectiveProjectId();
    const gcloudProject = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || '';
    const isEmulator = Boolean(process.env.FIRESTORE_EMULATOR_HOST || process.env.FIREBASE_AUTH_EMULATOR_HOST);

    // Detección de discrepancias / contradicciones críticas:
    // Si GCLOUD_PROJECT fue definido pero contradice la credencial real efectiva:
    const hasCredentialMismatch = Boolean(
        gcloudProject &&
        effectiveProjectId &&
        gcloudProject !== effectiveProjectId &&
        !isEmulator
    );

    const appEnv = process.env.APP_ENV || (effectiveProjectId === 'mi-potrero-82' ? 'production' : (effectiveProjectId === 'mi-potrero-partidos' || effectiveProjectId === 'mi-potrero-staging' ? 'staging' : 'development'));

    return {
        env: appEnv,
        projectId: effectiveProjectId || (isEmulator ? 'emulator-local' : 'unknown'),
        isProduction: effectiveProjectId === 'mi-potrero-82',
        isStaging: effectiveProjectId === 'mi-potrero-partidos' || effectiveProjectId === 'mi-potrero-staging',
        isEmulator,
        hasCredentialMismatch,
        effectiveProjectId
    };
}

/**
 * Barrera de seguridad estricta (Fail-Closed):
 * Lanza una excepción inmediata si el entorno detectado es de Producción o si hay inconsistencias.
 * @param {string} actionName - Nombre de la acción que se intenta ejecutar.
 */
function assertNotProduction(actionName = 'Esta operación') {
    const info = getEnvironmentInfo();

    // Falla bloqueante si hay contradicción entre credenciales reales y variables de entorno
    if (info.hasCredentialMismatch) {
        const mismatchMsg = `[SEGURIDAD FAIL-CLOSED] Contradicción crítica de credenciales: GCLOUD_PROJECT='${process.env.GCLOUD_PROJECT}' pero la credencial pertenece a '${info.effectiveProjectId}'. ${actionName} abortada.`;
        console.error('\x1b[41m\x1b[37m' + mismatchMsg + '\x1b[0m');
        throw new Error(mismatchMsg);
    }

    // Falla bloqueante si apunta a producción
    if (info.isProduction || info.projectId === 'mi-potrero-82') {
        const errorMsg = `[SEGURIDAD BLOQUEANTE] ${actionName} no está permitida en PRODUCCIÓN (mi-potrero-82). Operación abortada.`;
        console.error('\x1b[41m\x1b[37m' + errorMsg + '\x1b[0m');
        throw new Error(errorMsg);
    }
}

/**
 * Valida que el entorno y proyecto de ejecución correspondan exactamente al esperado.
 */
function validateEnvironmentSafety(expectedEnv = 'staging') {
    const info = getEnvironmentInfo();
    assertNotProduction(`Validación de entorno '${expectedEnv}'`);

    if (expectedEnv === 'staging' && info.projectId !== 'mi-potrero-partidos' && info.projectId !== 'mi-potrero-staging' && !info.isEmulator) {
        throw new Error(`[SEGURIDAD FAIL-CLOSED] Se esperaba proyecto de staging ('mi-potrero-partidos') pero se detectó '${info.projectId}'.`);
    }
}

module.exports = { admin, db, auth, getEnvironmentInfo, assertNotProduction, validateEnvironmentSafety, resolveEffectiveProjectId };
