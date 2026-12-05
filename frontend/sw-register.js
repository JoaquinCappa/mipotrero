if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    const swUrl = `./service-worker.js?v=${Date.now()}`;
    navigator.serviceWorker.register(swUrl, { updateViaCache: "none" }).catch((err) => {
      console.warn("No se pudo registrar el service worker:", err);
    });
  });
}
  
