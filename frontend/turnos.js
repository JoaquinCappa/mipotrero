// Panel de gestión de turnos de las canchas aliadas. Usa el mismo proyecto y la misma API que la app.
import { initializeApp } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js";
import {
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  GoogleAuthProvider,
  signOut,
  connectAuthEmulator
} from "https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js";
import { initializeAppCheck, ReCaptchaV3Provider, getToken as getAppCheckToken } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-app-check.js";

const $ = (id) => document.getElementById(id);
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const config = typeof window.__firebase_config === "string" ? JSON.parse(window.__firebase_config) : null;
if (!config) throw new Error("Sin configuración de Firebase.");
const app = initializeApp(config);
const auth = getAuth(app);
if (window.__use_emulators === true) connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
let appCheck = null;
if (window.__app_check_site_key) {
  try {
    appCheck = initializeAppCheck(app, { provider: new ReCaptchaV3Provider(window.__app_check_site_key), isTokenAutoRefreshEnabled: true });
  } catch (error) {
    console.warn("App Check no disponible:", error);
  }
}

const api = async (path, { method = "GET", body } = {}) => {
  const headers = { "Content-Type": "application/json", Authorization: `Bearer ${await auth.currentUser.getIdToken()}` };
  if (appCheck) {
    try {
      const { token } = await getAppCheckToken(appCheck);
      if (token) headers["X-Firebase-AppCheck"] = token;
    } catch {}
  }
  const res = await fetch(`${window.__api_base}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.mensaje || `Error ${res.status}`);
  return data;
};

let msgTimer = null;
const show = (text, type = "ok") => {
  const el = $("msg");
  el.textContent = text;
  el.className = `msg${type === "error" ? " error" : ""}`;
  clearTimeout(msgTimer);
  msgTimer = setTimeout(() => el.classList.add("hidden"), 4000);
};

const views = ["login-view", "no-access-view", "panel-view"];
const showView = (id) => views.forEach((v) => $(v).classList.toggle("hidden", v !== id));

const pad = (n) => String(n).padStart(2, "0");
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const shiftDay = (dateStr, days) => {
  const d = new Date(`${dateStr}T12:00`);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const state = { admin: false, canchas: [], pitchId: null, date: todayStr() };
const currentPitch = () => state.canchas.find((c) => c.id === state.pitchId);

const renderDay = (data) => {
  const { cancha, turnos } = data;
  const libres = turnos.reduce((sum, t) => sum + t.libres, 0);
  const partidos = turnos.reduce((sum, t) => sum + t.partidos.length, 0);
  $("day-summary").textContent = `${cancha.courts} cancha(s) · abre de ${cancha.openHour} a ${cancha.closeHour} h · ${partidos} partido(s) armados · ${libres} turno(s) libres`;
  if (!turnos.length) {
    $("slots").innerHTML = '<p class="muted">La cancha está cerrada este día según la configuración.</p>';
    return;
  }
  $("slots").innerHTML = turnos.map((t) => {
    const used = cancha.courts - t.libres;
    const status = t.libres === 0
      ? '<span class="status full">Completo</span>'
      : used > 0
      ? `<span class="status partial">${t.libres} libre(s)</span>`
      : `<span class="status free">Libre${cancha.courts > 1 ? ` (${t.libres})` : ""}</span>`;
    const matches = t.partidos.map((m) => `
      <div class="match">⚽ <strong>${esc(m.hora)}</strong> · ${esc(m.modalidad || "Partido")} · ${esc(m.organiza)}${m.rival ? ` vs ${esc(m.rival)}` : ""}
        <span class="muted"> · ${esc(m.confirmados)}${m.cupos ? `/${esc(m.cupos)}` : ""} jugadores${m.estado === "full" ? " · completo" : ""}</span></div>`).join("");
    const maxBlock = Math.max(cancha.courts - t.partidos.length, 0);
    return `
      <div class="slot" data-slot="${esc(t.slot)}">
        <div class="slot-hour">${esc(t.hora)}</div>
        <div class="slot-body">
          <div>${status}</div>
          ${matches}
          <div class="block-row">
            <span>Bloqueadas:</span>
            <button type="button" class="btn btn-small btn-block" data-delta="-1" ${t.bloqueadas <= 0 ? "disabled" : ""} aria-label="Liberar una cancha a las ${esc(t.hora)}">−</button>
            <strong aria-live="polite">${esc(t.bloqueadas)}</strong>
            <button type="button" class="btn btn-small btn-block" data-delta="1" ${t.bloqueadas >= maxBlock ? "disabled" : ""} aria-label="Bloquear una cancha a las ${esc(t.hora)}">+</button>
            <input type="text" class="block-note" maxlength="120" placeholder="Nota (ej: alquilado por teléfono)" value="${esc(t.nota)}" aria-label="Nota del bloqueo de las ${esc(t.hora)}">
          </div>
        </div>
      </div>`;
  }).join("");
  $("slots").querySelectorAll(".btn-block").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const row = btn.closest(".slot");
      const slot = turnos.find((t) => t.slot === row.dataset.slot);
      const courts = slot.bloqueadas + Number(btn.dataset.delta);
      btn.disabled = true;
      try {
        const res = await api(`/turnos/${encodeURIComponent(state.pitchId)}/bloqueos`, {
          method: "POST",
          body: { slot: slot.slot, courts, note: row.querySelector(".block-note").value }
        });
        show(res.mensaje);
        await loadDay();
      } catch (error) {
        show(error.message, "error");
        btn.disabled = false;
      }
    });
  });
};

const loadDay = async () => {
  if (!state.pitchId) return;
  $("slots").innerHTML = '<p class="muted">Cargando...</p>';
  try {
    renderDay(await api(`/turnos/${encodeURIComponent(state.pitchId)}?date=${state.date}`));
  } catch (error) {
    $("slots").innerHTML = `<p class="muted">${esc(error.message)}</p>`;
  }
};

const fillConfig = () => {
  const p = currentPitch();
  if (!p) return;
  $("cfg-courts").value = p.courts;
  $("cfg-open").value = p.openHour;
  $("cfg-close").value = p.closeHour;
  $("cfg-price").value = p.price;
};

const loadManagers = async () => {
  if (!state.admin) return;
  try {
    const { encargados } = await api(`/turnos/${encodeURIComponent(state.pitchId)}/encargados`);
    $("managers-list").innerHTML = encargados.length
      ? encargados.map((e) => `<li><span>${esc(e.nombre)}</span><button type="button" class="btn btn-small btn-remove-manager" data-uid="${esc(e.uid)}">Quitar</button></li>`).join("")
      : '<li class="muted">Sin encargados todavía.</li>';
    $("managers-list").querySelectorAll(".btn-remove-manager").forEach((b) => b.addEventListener("click", () => setManager(b.dataset.uid, "remove")));
  } catch (error) {
    $("managers-list").innerHTML = `<li class="muted">${esc(error.message)}</li>`;
  }
};

const setManager = async (uid, action) => {
  try {
    const res = await api(`/turnos/${encodeURIComponent(state.pitchId)}/encargados`, { method: "POST", body: { uid, action } });
    show(res.mensaje);
    $("manager-search").value = "";
    $("manager-results").innerHTML = "";
    await loadManagers();
  } catch (error) {
    show(error.message, "error");
  }
};

let searchTimer = null;
$("manager-search").addEventListener("input", () => {
  clearTimeout(searchTimer);
  const q = $("manager-search").value.trim();
  if (q.length < 2) {
    $("manager-results").innerHTML = "";
    return;
  }
  searchTimer = setTimeout(async () => {
    try {
      const players = await api(`/equipos/players/search?query=${encodeURIComponent(q)}`);
      $("manager-results").innerHTML = players.length
        ? players.map((p) => `<button type="button" class="btn btn-small" data-uid="${esc(p.uid)}">+ ${esc(p.nombre)}</button>`).join("")
        : '<p class="muted">No encontramos a nadie con ese nombre.</p>';
      $("manager-results").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => setManager(b.dataset.uid, "add")));
    } catch (error) {
      $("manager-results").innerHTML = `<p class="muted">${esc(error.message)}</p>`;
    }
  }, 350);
});

$("pitch-select").addEventListener("change", () => {
  state.pitchId = $("pitch-select").value;
  fillConfig();
  loadDay();
  loadManagers();
});
$("day-input").addEventListener("change", () => {
  if ($("day-input").value) {
    state.date = $("day-input").value;
    loadDay();
  }
});
$("day-prev").addEventListener("click", () => {
  state.date = shiftDay(state.date, -1);
  $("day-input").value = state.date;
  loadDay();
});
$("day-next").addEventListener("click", () => {
  state.date = shiftDay(state.date, 1);
  $("day-input").value = state.date;
  loadDay();
});

$("config-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const body = {
      courts: Number($("cfg-courts").value),
      openHour: Number($("cfg-open").value),
      closeHour: Number($("cfg-close").value),
      price: Number($("cfg-price").value)
    };
    const res = await api(`/turnos/${encodeURIComponent(state.pitchId)}/config`, { method: "PATCH", body });
    show(res.mensaje);
    Object.assign(currentPitch(), body);
    await loadDay();
  } catch (error) {
    show(error.message, "error");
  }
});

$("login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await signInWithEmailAndPassword(auth, $("login-email").value.trim(), $("login-password").value);
  } catch {
    show("Email o contraseña incorrectos.", "error");
  }
});
$("btn-google").addEventListener("click", async () => {
  try {
    await signInWithPopup(auth, new GoogleAuthProvider());
  } catch {
    show("No se pudo entrar con Google.", "error");
  }
});
$("btn-logout").addEventListener("click", () => signOut(auth));

onAuthStateChanged(auth, async (user) => {
  $("btn-logout").classList.toggle("hidden", !user);
  $("who").textContent = user ? user.email || "" : "";
  if (!user) {
    showView("login-view");
    return;
  }
  try {
    const { admin, canchas } = await api("/turnos/mis-canchas");
    state.admin = admin;
    state.canchas = canchas;
    if (!canchas.length) {
      showView("no-access-view");
      return;
    }
    $("who").textContent = `${user.email || ""}${admin ? " · equipo Mi Potrero" : " · encargado"}`;
    $("pitch-select").innerHTML = canchas.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join("");
    state.pitchId = canchas[0].id;
    $("day-input").value = state.date;
    $("managers-card").classList.toggle("hidden", !admin);
    fillConfig();
    showView("panel-view");
    await Promise.all([loadDay(), loadManagers()]);
  } catch (error) {
    show(error.message, "error");
    showView("no-access-view");
  }
});
