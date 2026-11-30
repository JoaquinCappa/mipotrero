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

const showTab = (tab) => {
  ["resumen", "turnos", "pedidos"].forEach((t) => {
    $(`view-${t}`).classList.toggle("hidden", t !== tab);
    $(`tab-${t}`).setAttribute("aria-selected", String(t === tab));
  });
  if (tab === "resumen") {
    loadSummary();
    loadPayments();
  }
  if (tab === "pedidos") loadRequests();
};
document.querySelectorAll(".tab").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));

const loadSummary = async () => {
  try {
    const s = await api("/turnos/admin/resumen");
    const tile = (n, label) => `<div class="tile"><strong>${esc(n)}</strong><span>${esc(label)}</span></div>`;
    $("summary").innerHTML = [
      tile(s.usuarios.total, "usuarios registrados"),
      tile(s.usuarios.nuevos7, "nuevos esta semana"),
      tile(s.usuarios.nuevos30, "nuevos en 30 días"),
      tile(s.equipos, "equipos"),
      tile(s.partidos.total, "partidos en total"),
      tile(s.partidos.ultimos30, "partidos en 30 días"),
      tile(s.partidos.proximos, "próximos partidos"),
      tile(s.partidos.jugadoresConfirmados30, "jugadores confirmados (30 días)"),
      tile(s.pedidosPendientes, "pedidos de canchas sin responder"),
    ].join("");
    const bars = (obj) => Object.entries(obj).sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `<li><span>${esc(k)}</span><strong>${esc(v)}</strong></li>`).join("") || '<li class="muted">Sin datos todavía.</li>';
    const estados = { open: "Abiertos", full: "Completos", cancelled: "Cancelados", completed: "Jugados" };
    $("summary-pitches").innerHTML = bars(s.partidos.porCancha);
    $("summary-status").innerHTML = bars(Object.fromEntries([
      ...Object.entries(s.partidos.porEstado).map(([k, v]) => [estados[k] || k, v]),
      ...Object.entries(s.partidos.porModalidad),
    ]));
  } catch (error) {
    $("summary").innerHTML = `<p class="muted">${esc(error.message)}</p>`;
  }
};

const loadPayments = async () => {
  const box = $("summary-payments");
  try {
    const p = await api("/pagos/admin");
    if (!p.activo) {
      box.innerHTML = '<p class="muted">El cobro online todavía no está activado. Se activa cuando cargues el token de Mercado Pago.</p>';
      return;
    }
    const money = (n) => `$${Number(n || 0).toLocaleString("es-AR")}`;
    const owed = p.canchas.reduce((s, c) => s + c.aPagar, 0);
    const rows = p.canchas.length ? p.canchas.map((c) => `
        <li><span><strong>${esc(c.cancha)}</strong><br><span class="muted">${esc(c.pagos)} pago(s) · cobrado ${esc(money(c.cobrado))} · a pagar ${esc(money(c.aPagar))}</span></span>
        ${c.aPagar > 0 && c.pitchId ? `<button type="button" class="btn btn-small btn-settle" data-pitch="${esc(c.pitchId)}" data-name="${esc(c.cancha)}" data-amount="${esc(c.aPagar)}">Marcar pagado</button>` : '<span class="muted">al día</span>'}</li>`).join("")
      : '<li class="muted">Todavía no hay pagos.</li>';
    box.innerHTML = `<div class="tiles"><div class="tile"><strong>${esc(money(p.total))}</strong><span>cobrado en total</span></div>
      <div class="tile"><strong>${esc(money(owed))}</strong><span>falta pagar a las canchas</span></div>
      <div class="tile"><strong>${esc(money(p.devuelto))}</strong><span>devuelto a jugadores</span></div></div>
      <ul class="bars">${rows}</ul>
      ${(p.devolucionesPendientes || []).length ? `<p style="margin-top:0.75rem"><strong>Devoluciones para hacer a mano</strong> (Mercado Pago no las aceptó; hacelas desde tu cuenta de MP):</p>
      <ul class="bars">${p.devolucionesPendientes.map((d) => `<li><span>${esc(d.cancha)} · ${esc(String(d.partido).replace("T", " "))}<br><span class="muted">pago MP ${esc(d.mpPaymentId || "-")}</span></span><strong>${esc(money(d.monto))}</strong></li>`).join("")}</ul>` : ""}`;
    box.querySelectorAll(".btn-settle").forEach((b) => b.addEventListener("click", async () => {
      if (!window.confirm(`¿Ya le pagaste ${money(b.dataset.amount)} a ${b.dataset.name}? Se marca todo lo cobrado hasta ahora como pagado.`)) return;
      b.disabled = true;
      try {
        const res = await api("/pagos/admin/liquidar", { method: "POST", body: { pitchId: b.dataset.pitch } });
        show(res.mensaje);
        await loadPayments();
      } catch (error) {
        show(error.message, "error");
        b.disabled = false;
      }
    }));
  } catch (error) {
    box.innerHTML = `<p class="muted">${esc(error.message)}</p>`;
  }
};

const estadoPedido = { pending: "Pendiente", approved: "Aprobado", rejected: "Rechazado" };
const loadRequests = async () => {
  $("requests-list").innerHTML = '<p class="muted">Cargando...</p>';
  try {
    // Mi Potrero: todos los pendientes de todas las canchas. Dueño: los de su cancha.
    const { pedidos } = await api(state.admin ? "/turnos/pedidos" : `/turnos/pedidos?pitchId=${encodeURIComponent(state.pitchId)}`);
    $("requests-title").textContent = state.admin ? "Pedidos de las canchas para revisar" : "Tus pedidos";
    if (state.admin) {
      const badge = $("pending-count");
      badge.textContent = pedidos.length;
      badge.classList.toggle("hidden", !pedidos.length);
    }
    $("requests-list").innerHTML = pedidos.length ? pedidos.map((p) => `
      <div class="request">
        <div><strong>${esc(p.cancha)}</strong> · <span class="badge ${esc(p.estado)}">${esc(estadoPedido[p.estado] || p.estado)}</span></div>
        ${p.precioNuevo !== null ? `<div>Precio: $${esc(p.precioActual)} → <strong>$${esc(p.precioNuevo)}</strong> por jugador</div>` : ""}
        ${p.mensaje ? `<div class="muted">"${esc(p.mensaje)}"</div>` : ""}
        <div class="muted" style="font-size:0.8rem">Pidió ${esc(p.pidio)}${p.fecha ? ` · ${esc(new Date(p.fecha).toLocaleString("es-AR"))}` : ""}</div>
        ${state.admin && p.estado === "pending" ? `<div class="actions">
          <button type="button" class="btn btn-primary btn-small btn-resolve" data-id="${esc(p.id)}" data-action="approve">Aprobar${p.precioNuevo !== null ? " y aplicar precio" : ""}</button>
          <button type="button" class="btn btn-small btn-resolve" data-id="${esc(p.id)}" data-action="reject">Rechazar</button>
        </div>` : ""}
      </div>`).join("") : `<p class="muted">${state.admin ? "No hay pedidos pendientes." : "Todavía no hiciste pedidos."}</p>`;
    $("requests-list").querySelectorAll(".btn-resolve").forEach((b) => b.addEventListener("click", async () => {
      b.disabled = true;
      try {
        const res = await api(`/turnos/pedidos/${encodeURIComponent(b.dataset.id)}`, { method: "POST", body: { action: b.dataset.action } });
        show(res.mensaje);
        const refreshed = await api("/turnos/mis-canchas");
        state.canchas = refreshed.canchas;
        fillConfig();
        await loadRequests();
      } catch (error) {
        show(error.message, "error");
        b.disabled = false;
      }
    }));
  } catch (error) {
    $("requests-list").innerHTML = `<p class="muted">${esc(error.message)}</p>`;
  }
};

$("request-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const res = await api(`/turnos/${encodeURIComponent(state.pitchId)}/pedidos`, {
      method: "POST",
      body: { price: $("req-price").value, message: $("req-message").value }
    });
    show(res.mensaje);
    $("request-form").reset();
    await loadRequests();
  } catch (error) {
    show(error.message, "error");
  }
});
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
  if (!state.admin && !$("view-pedidos").classList.contains("hidden")) loadRequests();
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
    // Mi Potrero configura y ve el resumen; el dueño pide los cambios.
    $("config-card").classList.toggle("hidden", !admin);
    $("tab-resumen").classList.toggle("hidden", !admin);
    $("request-form-card").classList.toggle("hidden", admin);
    fillConfig();
    showView("panel-view");
    showTab(admin ? "resumen" : "turnos");
    await Promise.all([loadDay(), loadManagers()]);
    if (admin) loadRequests();
  } catch (error) {
    show(error.message, "error");
    showView("no-access-view");
  }
});
