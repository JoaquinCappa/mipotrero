const { admin, auth, db } = require('../config/firebase');
const { FieldValue } = require('firebase-admin/firestore');
const { COLLECTIONS, setDocument, getDocument, findDocuments } = require('../services/firestore.service');

const normalizePhoneInput = (value = '') => {
  if (typeof value !== 'string') return '';
  let phone = value.trim();
  if (!phone) return '';

  // Remove spaces, hyphens and parentheses but keep leading +
  const startsWithPlus = phone.startsWith('+');
  phone = phone.replace(/[^\d+]/g, '');

  if (!phone) return '';

  if (startsWithPlus) {
    const normalized = `+${phone.slice(1).replace(/\D/g, '')}`;
    return normalized.length >= 10 ? normalized : '';
  }

  let digits = phone.replace(/\D/g, '');
  if (!digits) return '';

  digits = digits.replace(/^0+/, '');

  if (digits.startsWith('549')) {
    return `+${digits}`;
  }

  if (digits.startsWith('54')) {
    return `+549${digits.slice(2)}`;
  }

  return `+549${digits}`;
};

const normalizeAge = (value) => {
  const num = Number(value);
  if (!Number.isFinite(num)) return null;
  const rounded = Math.floor(num);
  if (rounded < 10 || rounded > 90) return null;
  return rounded;
};

const hasPhoneConflict = async (normalizedPhone, excludeUid = null) => {
  if (!normalizedPhone) return false;

  const usersCollection = db.collection(COLLECTIONS.USERS);
  const legacyCollection = db.collection(COLLECTIONS.USUARIOS);

  const [verifiedSnap, pendingSnap, legacySnap] = await Promise.all([
    usersCollection.where('phoneNumber', '==', normalizedPhone).limit(5).get(),
    usersCollection.where('pendingPhoneNumber', '==', normalizedPhone).limit(5).get(),
    legacyCollection.where('phoneNumber', '==', normalizedPhone).limit(5).get(),
  ]);

  const conflicts = [verifiedSnap, pendingSnap, legacySnap].some((snapshot) =>
    snapshot.docs.some((doc) => (excludeUid ? doc.id !== excludeUid : true))
  );

  return conflicts;
};

// Nombre de usuario: 3 a 24 caracteres, letras (con tildes), números, espacio, punto, guion o guion bajo.
const normalizeUsername = (value) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '');
const isValidUsername = (name) => /^[\p{L}\p{N} ._-]{3,24}$/u.test(name);

// Busca el nombre en la reserva (usernames) y en perfiles viejos que no tienen reserva.
const isUsernameTaken = async (name) => {
  const lower = name.toLowerCase();
  const [reserved, legacyLower, usersLower] = await Promise.all([
    db.collection('usernames').doc(lower).get(),
    db.collection(COLLECTIONS.USUARIOS).where('nombreLower', '==', lower).limit(1).get(),
    db.collection(COLLECTIONS.USERS).where('nombreLower', '==', lower).limit(1).get(),
  ]);
  return reserved.exists || !legacyLower.empty || !usersLower.empty;
};

const checkUsernamePublic = async (req, res) => {
  const name = normalizeUsername(req.body?.nombre);
  if (!isValidUsername(name)) {
    return res.status(200).json({ disponible: false, motivo: 'Usá entre 3 y 24 letras o números.' });
  }
  try {
    const taken = await isUsernameTaken(name);
    return res.status(200).json(taken ? { disponible: false, motivo: 'Ese nombre ya está en uso.' } : { disponible: true });
  } catch (error) {
    console.error('Error al verificar nombre:', error);
    return res.status(500).json({ mensaje: 'No se pudo verificar el nombre.' });
  }
};

const syncUserPhoneData = async (uid, data) => {
  await Promise.all([
    setDocument(COLLECTIONS.USUARIOS, uid, data),
    db.collection(COLLECTIONS.USERS).doc(uid).set(data, { merge: true }),
  ]);
};

/**
 * Registers a user in Firebase Auth and stores their profile in Firestore.
 */
const registerUser = async (req, res) => {
  const {
    email,
    password,
    nombre,
    esCapitan = false,
    phoneNumber: rawPhoneNumber,
    edad: rawEdad,
  } = req.body || {};

  if (!email || !password || !nombre) {
    return res
      .status(400)
      .json({ mensaje: 'Faltan datos requeridos (email, password, nombre).' });
  }

  const edad = normalizeAge(rawEdad ?? req.body?.age);
  if (edad === null) {
    return res
      .status(400)
      .json({ mensaje: 'Ingresa una edad valida.' });
  }

  const normalizedPhone = normalizePhoneInput(rawPhoneNumber || '');
  if (!normalizedPhone) {
    return res.status(400).json({ mensaje: 'Numero de telefono invalido.' });
  }

  const isMinor = edad < 18;
  if (isMinor && req.body?.guardianConsent !== true) {
    return res.status(400).json({
      mensaje: 'Si tenés menos de 18 años necesitás la autorización de tu madre, padre o tutor.',
    });
  }

  const normalizedNombre = normalizeUsername(nombre);
  if (!isValidUsername(normalizedNombre)) {
    return res.status(400).json({ mensaje: 'El nombre de usuario debe tener entre 3 y 24 letras o números.' });
  }
  const nombreLower = normalizedNombre.toLowerCase();
  const usernameRef = db.collection('usernames').doc(nombreLower);
  let reserved = false;

  try {
    const [nameTaken, phoneInUse] = await Promise.all([
      isUsernameTaken(normalizedNombre),
      hasPhoneConflict(normalizedPhone),
    ]);

    if (nameTaken) {
      return res
        .status(409)
        .json({ mensaje: 'El nombre de usuario ya está en uso. Elegí otro.' });
    }

    if (phoneInUse) {
      return res
        .status(409)
        .json({ mensaje: 'Ese número de teléfono ya está asociado a otra cuenta.' });
    }

    // create() falla si ya existe: evita que dos personas registren el mismo nombre a la vez.
    try {
      await usernameRef.create({ createdAt: FieldValue.serverTimestamp() });
      reserved = true;
    } catch (_conflict) {
      return res.status(409).json({ mensaje: 'El nombre de usuario ya está en uso. Elegí otro.' });
    }

    const userRecord = await auth.createUser({
      email,
      password,
      displayName: normalizedNombre,
    });
    await usernameRef.set({ uid: userRecord.uid }, { merge: true });

    const uid = userRecord.uid;
    const timestamp = FieldValue.serverTimestamp();

    const profileData = {
      email,
      nombre: normalizedNombre,
      nombreLower,
      esCapitan,
      nombreOriginal: nombre,
      phoneVerified: false,
      phoneNumber: null,
      pendingPhoneNumber: normalizedPhone,
      edad,
      age: edad,
      // Declaracion del usuario al registrarse (no es una verificacion de identidad).
      guardianConsent: isMinor ? true : null,
      guardianConsentAt: isMinor ? timestamp : null,
      teams: [],
      createdAt: timestamp,
      updatedAt: timestamp,
    };

    if (esCapitan) {
      profileData.equipoCapitaneadoId = null;
    }

    await Promise.all([
      setDocument(COLLECTIONS.USUARIOS, uid, profileData),
      db.collection(COLLECTIONS.USERS).doc(uid).set(profileData, { merge: true }),
    ]);

    return res.status(201).json({
      uid,
      email,
      nombre,
      esCapitan,
      edad,
      mensaje: 'Usuario registrado exitosamente. Ahora inicie sesion.',
    });
  } catch (error) {
    console.error('Error en el registro:', error.message);
    // Si fallo la creacion de la cuenta, liberar el nombre reservado.
    if (reserved) await usernameRef.delete().catch(() => {});
    if (error?.code === 'auth/email-already-exists') {
      return res
        .status(409)
        .json({ mensaje: 'Ya existe una cuenta registrada con ese correo electronico.' });
    }
    return res.status(500).json({
      mensaje: 'Error al registrar el usuario.',
    });
  }
};

/**
 * Returns the profile for the authenticated user.
 */
const getProfile = async (req, res) => {
  const { uid } = req.user;

  try {
    const userProfile = await getDocument(COLLECTIONS.USUARIOS, uid);

    if (!userProfile) {
      return res.status(404).json({ mensaje: 'Perfil de usuario no encontrado.' });
    }

    delete userProfile.nombreOriginal;

    return res.status(200).json(userProfile);
  } catch (error) {
    console.error('Error al obtener el perfil:', error.message);
    return res.status(500).json({ mensaje: 'Error al obtener el perfil.' });
  }
};

/**
 * Vincula un numero de telefono verificado al perfil del usuario.
 * Enforce uniqueness across usuarios collection.
 */
const linkPhoneNumber = async (req, res) => {
  const { uid } = req.user || {};
  const rawPhone = req.body?.phoneNumber;
  const normalizedPhone = normalizePhoneInput(rawPhone);

  if (!uid) {
    return res.status(401).json({ mensaje: 'No autorizado.' });
  }
  if (!normalizedPhone) {
    return res.status(400).json({ mensaje: 'Numero de telefono invalido.' });
  }

  try {
    const authUser = await auth.getUser(uid);
    const verifiedAuthPhone = normalizePhoneInput(authUser.phoneNumber || '');
    if (!verifiedAuthPhone || verifiedAuthPhone !== normalizedPhone) {
      return res.status(400).json({
        mensaje: 'El telefono indicado no esta verificado en Firebase Auth para esta cuenta.',
      });
    }

    const conflict = await hasPhoneConflict(normalizedPhone, uid);
    if (conflict) {
      return res.status(409).json({ mensaje: 'El numero de telefono ya esta vinculado a otra cuenta.' });
    }

    await syncUserPhoneData(uid, {
      phoneNumber: normalizedPhone,
      phoneVerified: true,
      pendingPhoneNumber: FieldValue.delete(),
      updatedAt: FieldValue.serverTimestamp(),
    });

    return res.status(200).json({ mensaje: 'Telefono actualizado.' });
  } catch (error) {
    console.error('Error al vincular telefono:', error);
    return res.status(500).json({ mensaje: 'No se pudo actualizar el telefono.' });
  }
};

const startPhoneVerification = async (req, res) => {
  const { uid } = req.user || {};
  const rawPhone = req.body?.phoneNumber;
  const normalizedPhone = normalizePhoneInput(rawPhone);

  if (!uid) {
    return res.status(401).json({ mensaje: 'No autorizado.' });
  }
  if (!normalizedPhone) {
    return res.status(400).json({ mensaje: 'Numero de telefono invalido.' });
  }

  try {
    const conflict = await hasPhoneConflict(normalizedPhone, uid);
    if (conflict) {
      return res.status(409).json({
        mensaje: 'Ese numero ya esta asociado a otra cuenta.',
      });
    }

    await syncUserPhoneData(uid, {
      pendingPhoneNumber: normalizedPhone,
      phoneVerified: false,
      updatedAt: FieldValue.serverTimestamp(),
    });

    return res.status(200).json({ mensaje: 'Telefono pendiente actualizado.' });
  } catch (error) {
    console.error('Error al preparar verificacion de telefono:', error);
    return res.status(500).json({
      mensaje: 'No se pudo preparar la verificacion del telefono.',
    });
  }
};

const checkPhoneAvailabilityPublic = async (req, res) => {
  const rawPhone = req.body?.phoneNumber;
  const excludeUid = typeof req.body?.excludeUid === 'string' ? req.body.excludeUid.trim() : null;
  const normalizedPhone = normalizePhoneInput(rawPhone);

  if (!normalizedPhone) {
    return res.status(400).json({ mensaje: 'Numero de telefono invalido.' });
  }

  try {
    const conflict = await hasPhoneConflict(normalizedPhone, excludeUid);
    if (conflict) {
      return res.status(409).json({
        disponible: false,
        available: false,
        mensaje: 'Ese numero ya esta asociado a otra cuenta.',
      });
    }

    return res.status(200).json({ disponible: true, available: true });
  } catch (error) {
    console.error('Error al verificar disponibilidad de telefono:', error);
    return res.status(500).json({
      mensaje: 'No se pudo validar el numero de telefono.',
    });
  }
};

const validateProfileFields = async (req, res) => {
  const currentUid = req.user?.uid;
  if (!currentUid) {
    return res.status(401).json({ mensaje: 'No autorizado.' });
  }

  const sanitize = (value) => {
    if (typeof value !== 'string') return '';
    return value.trim();
  };

  const nombre = sanitize(req.body?.nombre || '');
  const phoneNumber = normalizePhoneInput(req.body?.phoneNumber || '');
  const email = sanitize(req.body?.email || '');
  const nombreLower = nombre ? nombre.toLowerCase() : '';

  if (!nombre && !phoneNumber && !email) {
    return res.status(400).json({ mensaje: 'No se recibieron datos para validar.' });
  }

  const usersCollection = db.collection('users');

  const checkUnique = async (field, value, message) => {
    if (!value) return null;
    const snapshot = await usersCollection.where(field, '==', value).limit(1).get();
    if (!snapshot.empty) {
      const doc = snapshot.docs[0];
      if (doc.id !== currentUid) {
        const error = new Error(message);
        error.status = 409;
        error.field = field;
        throw error;
      }
    }
    return null;
  };

  try {
    const validations = [];
    if (nombreLower) validations.push(checkUnique('nombreLower', nombreLower, 'Ese nombre ya esta en uso.'));
    if (nombre) validations.push(checkUnique('nombre', nombre, 'Ese nombre ya esta en uso.'));
    if (phoneNumber) validations.push(checkUnique('phoneNumber', phoneNumber, 'Ese numero de telefono ya esta verificado por otro jugador.'));
    if (email) validations.push(checkUnique('email', email, 'Ya existe un perfil con ese correo electronico.'));

    if (!validations.length) {
      return res.status(400).json({ mensaje: 'No se recibieron datos para validar.' });
    }

    await Promise.all(validations);
    return res.status(200).json({ ok: true });
  } catch (error) {
    if (error.status === 409) {
      return res.status(409).json({ mensaje: error.message, campo: error.field });
    }
    console.error('Error al validar perfil:', error);
    return res.status(500).json({ mensaje: 'No se pudo validar el perfil.' });
  }
};

const savePushToken = async (req, res) => {
  const uid = req.user?.uid;
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
  if (!uid) return res.status(401).json({ mensaje: 'No autorizado.' });
  if (!token) return res.status(400).json({ mensaje: 'Token de notificacion invalido.' });
  try {
    await Promise.all([
      db.collection(COLLECTIONS.USERS).doc(uid).set({
        pushTokens: FieldValue.arrayUnion(token),
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true }),
      setDocument(COLLECTIONS.USUARIOS, uid, {
        pushTokens: FieldValue.arrayUnion(token),
        updatedAt: FieldValue.serverTimestamp(),
      }),
    ]);
    return res.status(200).json({ mensaje: 'Token registrado.' });
  } catch (error) {
    console.error('No se pudo guardar el token push:', error);
    return res.status(500).json({ mensaje: 'No se pudo guardar el token.' });
  }
};

/**
 * Borra la cuenta del usuario autenticado y sus datos personales.
 * Equipos propios: si quedan otros miembros se transfieren al siguiente; si no, se borran.
 */
const deleteAccount = async (req, res) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ mensaje: 'No autorizado.' });
  if (req.body?.confirm !== 'ELIMINAR') {
    return res.status(400).json({ mensaje: 'Falta confirmar escribiendo ELIMINAR.' });
  }

  try {
    const userSnap = await db.collection(COLLECTIONS.USERS).doc(uid).get();
    const displayName = userSnap.data()?.nombre || null;
    let keepShields = false;

    const teamsSnap = await db.collection('teams').where('members', 'array-contains', uid).get();
    for (const teamDoc of teamsSnap.docs) {
      const team = teamDoc.data();
      const others = (team.members || []).filter((m) => m !== uid);
      if (team.ownerId === uid && others.length === 0) {
        await teamDoc.ref.delete();
        continue;
      }
      const update = {
        members: FieldValue.arrayRemove(uid),
      };
      // shortcut: memberNames guarda nombres, no uids; si dos jugadores se llaman igual se quita uno solo de la lista visible.
      if (displayName) update.memberNames = FieldValue.arrayRemove(displayName);
      if (team.ownerId === uid) {
        update.ownerId = others[0];
        keepShields = true;
      }
      await teamDoc.ref.update(update);
    }

    // Partidos: el historial queda, pero sin el nombre ni la edad de quien borro su cuenta.
    // shortcut: recorre toda la coleccion matches (no se puede filtrar por un campo dentro del array); con miles de partidos, guardar un array de uids y filtrar con array-contains.
    const matchesSnap = await db.collection('matches').get();
    for (const matchDoc of matchesSnap.docs) {
      const match = matchDoc.data();
      const update = {};
      const players = Array.isArray(match.individualPlayers) ? match.individualPlayers : [];
      if (players.some((p) => p?.userId === uid)) {
        update.individualPlayers = players.map((p) => (p?.userId === uid
          ? { ...p, userId: null, name: 'Jugador eliminado', age: null }
          : p));
      }
      ['teamA', 'teamB'].forEach((side) => {
        if (match[side]?.captainId === uid) {
          update[`${side}.captainName`] = 'Capitán eliminado';
        }
      });
      if (Object.keys(update).length) await matchDoc.ref.update(update);
    }

    const related = await Promise.all([
      db.collection('invitations').where('toUserId', '==', uid).get(),
      db.collection('invitations').where('fromUserId', '==', uid).get(),
      db.collection('teamJoinRequests').where('userId', '==', uid).get(),
      db.collection('individualRequests').where('requesterId', '==', uid).get(),
      db.collection('matchConfirmations').where('userId', '==', uid).get(),
    ]);
    const refs = related.flatMap((snap) => snap.docs.map((d) => d.ref));
    refs.push(db.collection(COLLECTIONS.USERS).doc(uid), db.collection(COLLECTIONS.USUARIOS).doc(uid));
    if (userSnap.data()?.nombreLower) refs.push(db.collection('usernames').doc(userSnap.data().nombreLower));
    for (let i = 0; i < refs.length; i += 400) {
      const batch = db.batch();
      refs.slice(i, i + 400).forEach((ref) => batch.delete(ref));
      await batch.commit();
    }

    try {
      const bucket = admin.storage().bucket();
      await bucket.deleteFiles({ prefix: `users/${uid}/` });
      // Los escudos se guardan por usuario: solo se borran si no quedo un equipo transferido que los use.
      if (!keepShields) await bucket.deleteFiles({ prefix: `teams/${uid}/` });
    } catch (storageError) {
      console.error('No se pudieron borrar archivos de Storage del usuario', uid, storageError.message);
    }

    await auth.deleteUser(uid);
    return res.status(200).json({ mensaje: 'Tu cuenta fue eliminada.' });
  } catch (error) {
    console.error('Error al eliminar cuenta:', error);
    return res.status(500).json({ mensaje: 'No se pudo eliminar la cuenta. Intenta de nuevo.' });
  }
};

module.exports = {
  registerUser,
  getProfile,
  linkPhoneNumber,
  validateProfileFields,
  checkPhoneAvailabilityPublic,
  startPhoneVerification,
  savePushToken,
  deleteAccount,
  checkUsernamePublic,
};
