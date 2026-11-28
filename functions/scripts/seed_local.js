/**
 * Carga datos de prueba en los EMULADORES locales (nunca en produccion).
 * Uso: con `npm run dev` corriendo, en otra terminal: `npm run seed`
 *
 * Cuentas de prueba (contrasena para todas: potrero123):
 *   capitan@mipotrero.test  -> capitan de "Los Pibes" (5 jugadores)
 *   rival@mipotrero.test    -> capitan de "La Banda" (5 jugadores)
 *   jugador@mipotrero.test  -> jugador suelto, sin equipo
 *   (capitan@ también es admin del panel de turnos: http://localhost:5000/turnos.html)
 */
process.env.GCLOUD_PROJECT = 'demo-mipotrero';
process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
process.env.FIREBASE_AUTH_EMULATOR_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
process.env.FIREBASE_STORAGE_EMULATOR_HOST = process.env.FIREBASE_STORAGE_EMULATOR_HOST || '127.0.0.1:9199';

const { admin, db, validateEnvironmentSafety } = require('../config/firebase');
const { FieldValue } = require('firebase-admin/firestore');

const PASSWORD = 'potrero123';

const upsertUser = async (email, nombre, phone, edad) => {
  let user;
  try {
    user = await admin.auth().getUserByEmail(email);
  } catch {
    // capitan@ tiene el email verificado: en los emuladores es admin del panel de turnos.
    user = await admin.auth().createUser({ email, password: PASSWORD, displayName: nombre, phoneNumber: phone, emailVerified: email === 'capitan@mipotrero.test' });
  }
  const profile = {
    email,
    nombre,
    nombreLower: nombre.toLowerCase(),
    phoneNumber: phone,
    phoneVerified: true,
    edad,
    age: edad,
    teams: [],
    createdAt: FieldValue.serverTimestamp(),
  };
  await Promise.all([
    db.collection('users').doc(user.uid).set(profile, { merge: true }),
    db.collection('usuarios').doc(user.uid).set(profile, { merge: true }),
  ]);
  return { uid: user.uid, nombre };
};

const createTeam = async (id, name, color, owner, others) => {
  const members = [owner, ...others];
  await db.collection('teams').doc(id).set({
    name,
    nameLower: name.toLowerCase(),
    ownerId: owner.uid,
    members: members.map((m) => m.uid),
    memberNames: members.map((m) => m.nombre),
    description: `Equipo de prueba ${name}.`,
    jerseyColor: color,
    jerseyColorText: 'Color de prueba',
    shieldUrl: null,
    createdAt: FieldValue.serverTimestamp(),
  });
  await Promise.all(members.map((m) => db.collection('users').doc(m.uid)
    .set({ teams: FieldValue.arrayUnion(id) }, { merge: true })));
};

(async () => {
  validateEnvironmentSafety('Seed local');

  const capitan = await upsertUser('capitan@mipotrero.test', 'Capitan Prueba', '+5492610000001', 28);
  const rival = await upsertUser('rival@mipotrero.test', 'Rival Prueba', '+5492610000002', 31);
  await upsertUser('jugador@mipotrero.test', 'Jugador Suelto', '+5492610000003', 22);

  const extras = [];
  for (let i = 1; i <= 8; i += 1) {
    extras.push(await upsertUser(`extra${i}@mipotrero.test`, `Extra ${i}`, `+54926100001${String(i).padStart(2, '0')}`, 20 + i));
  }

  await createTeam('los-pibes', 'Los Pibes', '#10b981', capitan, extras.slice(0, 4));
  await createTeam('la-banda', 'La Banda', '#3b82f6', rival, extras.slice(4, 8));

  console.log('Datos de prueba cargados. Entra en http://localhost:5000 con capitan@mipotrero.test / potrero123');
  process.exit(0);
})().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
