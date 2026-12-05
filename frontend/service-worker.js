const CACHE_VERSION = "2026-12-05-02";
const CACHE_NAME = `mi-potrero-static-${CACHE_VERSION}`;
const ASSETS = [
  "./",
  "./index.html",
  "./style.css",
  "./app.js",
  "./sw-register.js",
  "./manifest.webmanifest",
  "./icons/app-icon-16.png",
  "./icons/app-icon-32.png",
  "./icons/app-icon-180.png",
  "./icons/app-icon-192.png",
  "./icons/app-icon-512.png",
  "./icons/pwa-icon.svg"
];

const FIREBASE_MESSAGING_SCRIPTS = [
  "https://www.gstatic.com/firebasejs/11.6.1/firebase-app-compat.js",
  "https://www.gstatic.com/firebasejs/11.6.1/firebase-messaging-compat.js"
];
let messagingReady = false;

const initFirebaseMessaging = (config) => {
  if (messagingReady || !config) return;
  try {
    importScripts(...FIREBASE_MESSAGING_SCRIPTS);
    if (!self.firebase?.apps?.length) {
      self.firebase.initializeApp(config);
    }
    const messaging = self.firebase.messaging();
    messaging.onBackgroundMessage((payload) => {
      const title = payload.notification?.title || "Mi Potrero";
      const options = {
        body: payload.notification?.body,
        icon: "/icons/app-icon-192.png",
        data: payload.data || {}
      };
      self.registration.showNotification(title, options);
    });
    messagingReady = true;
  } catch (error) {
    console.warn("No se pudo inicializar Firebase Messaging en SW principal:", error);
  }
};

if (self.__firebase_config) {
  initFirebaseMessaging(self.__firebase_config);
}

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "FIREBASE_CONFIG") {
    self.__firebase_config = event.data.payload;
    messagingReady = false;
    initFirebaseMessaging(self.__firebase_config);
  }
});

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((oldKey) => caches.delete(oldKey))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // REGLA DE SEGURIDAD ABSOLUTA:
  // La configuración de entorno (env.config.js) JAMÁS debe servirse desde la caché ni almacenarse en caché.
  // Debe obtenerse siempre en vivo por red (Network-Only). Si la red falla, NO devolver configuración antigua.
  if (url.pathname.includes("env.config.js")) {
    event.respondWith(
      fetch(request, { cache: "no-store" }).catch(() => {
        return new Response(
          "/* [SEGURIDAD SW] Error de red: No se pudo obtener la configuración de entorno en vivo. */",
          {
            status: 503,
            statusText: "Service Unavailable",
            headers: { "Content-Type": "application/javascript" }
          }
        );
      })
    );
    return;
  }

  // Todo el código (páginas, .js, .css) se pide a la red primero: si no, una página nueva como
  // turnos.js quedaba guardada vieja para siempre. La caché solo se usa sin conexión.
  const networkFirst =
    request.mode === "navigate" ||
    url.pathname === "/" ||
    /\.(html|js|css|webmanifest)$/.test(url.pathname);

  if (networkFirst) {
    event.respondWith(
      // cache: "no-cache" revalida con el servidor: tras publicar nunca queda el app.js viejo.
      fetch(request, { cache: "no-cache" })
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          return response;
        })
        .catch(() => caches.match(request))
    );
    return;
  }

  event.respondWith(
    caches.match(request).then(
      (cached) =>
        cached ||
        fetch(request).then((response) => {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          return response;
        })
    )
  );
});
