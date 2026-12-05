import { initializeApp } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js";
import { initializeAppCheck, ReCaptchaV3Provider, getToken } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-app-check.js";

let appCheck = null;
try {
  const config = typeof window.__firebase_config === "string" ? JSON.parse(window.__firebase_config) : null;
  if (config && window.__app_check_site_key) {
    appCheck = initializeAppCheck(initializeApp(config), { provider: new ReCaptchaV3Provider(window.__app_check_site_key) });
  }
} catch (error) {
  console.warn("App Check no disponible:", error);
}

const $ = (id) => document.getElementById(id);
$("form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("error").hidden = true;
  $("send").disabled = true;
  try {
    const headers = { "Content-Type": "application/json" };
    if (appCheck) {
      try { const { token } = await getToken(appCheck); if (token) headers["X-Firebase-AppCheck"] = token; } catch {}
    }
    const body = Object.fromEntries(["nombre", "email", "fechaPago", "detalle"].map((k) => [k, $(k).value]));
    const res = await fetch(`${window.__api_base}/pagos/arrepentimiento`, { method: "POST", headers, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.mensaje || "No se pudo enviar. Escribinos a mipotrero.oficial@gmail.com.");
    $("code").textContent = data.codigo;
    $("done-msg").textContent = `Te vamos a escribir a ${body.email.trim()} para gestionar la devolución.`;
    $("form").hidden = true;
    $("done").hidden = false;
  } catch (error) {
    $("error").textContent = error.message;
    $("error").hidden = false;
    $("send").disabled = false;
  }
});
  
