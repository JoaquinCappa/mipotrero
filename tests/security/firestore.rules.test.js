const fs = require('fs');
const assert = require('assert');
const {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} = require('@firebase/rules-unit-testing');

async function main() {
  const rules = fs.readFileSync('./firestore.rules', 'utf8');

  const testEnv = await initializeTestEnvironment({
    projectId: 'mi-potrero-82',
    firestore: {
      host: '127.0.0.1',
      port: 8080,
      rules,
    },
  });

  try {
    const alice = testEnv.authenticatedContext('alice');
    const bob = testEnv.authenticatedContext('bob');

    const aliceDb = alice.firestore();
    const bobDb = bob.firestore();

    // Usuario NO puede crear su propio perfil desde el cliente (solo el backend).
    await assertFails(
      aliceDb.collection('users').doc('alice').set({
        nombre: 'Alice',
        email: 'alice@test.com',
      })
    );

    // Usuario NO puede crear el perfil de otro UID.
    await assertFails(
      aliceDb.collection('users').doc('bob').set({
        nombre: 'Bob',
        email: 'bob@test.com',
      })
    );

    // Sembrar un perfil para probar actualizaciones.
    await testEnv
      .withSecurityRulesDisabled(async (context) => {
        await context.firestore().collection('users').doc('alice').set({
          nombre: 'Alice',
          posicion: 'Delantero',
          descripcion: 'Jugador',
          edad: 18,
          photoUrl: '',
        });
      });

    // Puede modificar únicamente campos permitidos.
    await assertSucceeds(
      aliceDb.collection('users').doc('alice').update({
        posicion: 'Arquero',
        descripcion: 'Nuevo perfil',
        edad: 19,
        age: 19,
      })
    );

    // Edad: no cruza los 18 (alice es mayor) ni puede ser cualquier cosa.
    await assertFails(aliceDb.collection('users').doc('alice').update({ edad: 15, age: 15 }));
    await assertFails(aliceDb.collection('users').doc('alice').update({ edad: 200, age: 200 }));
    await assertFails(aliceDb.collection('users').doc('alice').update({ edad: 25, age: 15 }));
    // Foto: solo un archivo propio en Firebase Storage.
    await assertFails(aliceDb.collection('users').doc('alice').update({ photoUrl: 'https://example.com/a.jpg' }));
    await assertFails(aliceDb.collection('users').doc('alice').update({
      photoUrl: 'https://firebasestorage.googleapis.com/v0/b/x.appspot.com/o/users%2Fbob%2FprofilePhotos%2Fa.jpg?alt=media',
    }));
    await assertSucceeds(aliceDb.collection('users').doc('alice').update({
      photoUrl: 'https://firebasestorage.googleapis.com/v0/b/x.appspot.com/o/users%2Falice%2FprofilePhotos%2Fa.jpg?alt=media&token=t',
    }));
    await assertFails(aliceDb.collection('users').doc('alice').update({ posicion: 'x'.repeat(41) }));

    // Un menor (registrado con permiso del adulto) no puede pasar a mayor.
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await context.firestore().collection('users').doc('carla').set({ nombre: 'Carla', edad: 15, age: 15, guardianConsent: true });
    });
    const carlaDb = testEnv.authenticatedContext('carla').firestore();
    await assertSucceeds(carlaDb.collection('users').doc('carla').update({ edad: 16, age: 16 }));
    await assertFails(carlaDb.collection('users').doc('carla').update({ edad: 18, age: 18 }));

    // Campos nuevos del perfil: valores permitidos si, inventados no.
    await assertSucceeds(
      aliceDb.collection('users').doc('alice').update({ piernaHabil: 'Izquierda', nivel: 'Tranqui' })
    );
    await assertFails(
      aliceDb.collection('users').doc('alice').update({ nivel: 'Leyenda absoluta' })
    );
    await assertSucceeds(
      aliceDb.collection('users').doc('alice').update({ zona: 'Godoy Cruz', avatar: 'foca' })
    );
    await assertFails(
      aliceDb.collection('users').doc('alice').update({ avatar: 'dragon-dorado' })
    );

    // Convocatorias: cada uno lee solo las suyas y nadie las escribe desde el cliente.
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await context.firestore().collection('matchConfirmations').doc('m_alice').set({ userId: 'alice', status: 'pending' });
    });
    await assertSucceeds(aliceDb.collection('matchConfirmations').doc('m_alice').get());
    await assertFails(bobDb.collection('matchConfirmations').doc('m_alice').get());
    await assertFails(aliceDb.collection('matchConfirmations').doc('m_alice').update({ status: 'accepted' }));

    // No puede modificar un campo protegido como nombre.
    await assertFails(
      aliceDb.collection('users').doc('alice').update({
        nombre: 'Nombre cambiado',
      })
    );

    // No puede modificar el perfil de otro usuario.
    await assertFails(
      bobDb.collection('users').doc('alice').update({
        posicion: 'Defensor',
      })
    );

    // Los clientes NO pueden crear equipos directamente.
    await assertFails(
      aliceDb.collection('teams').doc('team1').set({
        name: 'Equipo de prueba',
        ownerId: 'alice',
      })
    );

    // Los clientes NO pueden escribir partidos directamente.
    await assertFails(
      aliceDb.collection('matches').doc('match1').set({
        modality: 'Fútbol 5',
      })
    );

    console.log('? Firestore Rules: todas las pruebas pasaron.');
  } finally {
    await testEnv.cleanup();
  }
}

main().catch((error) => {
  console.error('? Firestore Rules: prueba fallida');
  console.error(error);
  process.exit(1);
});
