import { initializeApp } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js";
import {
  getAuth,
  signInWithEmailAndPassword,
  GoogleAuthProvider,
  signInWithPopup,
  sendPasswordResetEmail,
  sendEmailVerification,
  connectAuthEmulator,
  onAuthStateChanged,
  signOut,
  RecaptchaVerifier,
  linkWithPhoneNumber
} from "https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js";
import {
  getFirestore,
  collection,
  doc,
  getDoc,
  setDoc,
  deleteDoc,
  query,
  where,
  onSnapshot,
  connectFirestoreEmulator
} from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";
import {
  getStorage,
  ref as storageRef,
  uploadBytes,
  getDownloadURL,
  connectStorageEmulator
} from "https://www.gstatic.com/firebasejs/11.6.1/firebase-storage.js";
import {
  getMessaging,
  getToken,
  onMessage
} from "https://www.gstatic.com/firebasejs/11.6.1/firebase-messaging.js";
import { initializeAppCheck, ReCaptchaV3Provider, getToken as getAppCheckToken } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-app-check.js";

const SECTION_SUFFIX = "-section";

let app = null;
let auth = null;
let db = null;
let appCheckInstance = null;

let currentUserId = null;
let currentUserEmail = null;
let currentUserName = null;
let currentUserPhone = null;
let currentUserAge = null;
let hasLoadedInitialData = false;
let phoneRecaptchaVerifier = null;
let phoneConfirmationResult = null;
let pendingPhoneNumber = "";
let userTeamsCache = [];
let userTeamsPromise = null;
let messaging = null;
let messagingToken = null;
let firebaseConfig = null;
let messagingSwRegistration = null;

let unsubscribeAvailableMatches = null;
let unsubscribeUserMatches = null;
let unsubscribeUserPendingRequests = null;
let unsubscribeInvitations = null;
let unsubscribeJoinRequests = null;
let unsubscribeIndividualRequests = null;
let unsubscribeAdminMatches = null;
const teamDetailsCache = new Map();
const realtimeUnsubs = new Set();
const pendingMatchDeletions = new Set();
const dom = {};
const PRIVACY_CONSENT_KEY = "mp_privacy_consent_v1";
const NOTIFICATION_PREF_KEY = "mp_notifications_pref_v1";
let pitchOptions = [];
let pitchOptionsPromise = null;
let closeMobileMenu = null;
let storage = null;
let currentUserPhotoUrl = null;
let defaultProfilePhotoSrc = "";
let isAdminUser = false;
const ADMIN_AUTO_PHONE = "+549999999999";
const ADMIN_AUTO_AGE = 30;
const MAX_IMAGE_SIZE_BYTES = 2 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const DEFAULT_TEAM_COLOR = "#1b4a35";
const normalizeEmail = (value) => {
  if (typeof value !== "string") return "";
  return value.trim().toLowerCase();
};

const canonicalizeEmail = (value) => {
  const normalized = normalizeEmail(value);
  if (!normalized || !normalized.includes("@")) return normalized;
  const [local, domain] = normalized.split("@");
  if (domain === "gmail.com" || domain === "googlemail.com") {
    const withoutPlus = local.split("+")[0];
    const noDots = withoutPlus.replace(/\./g, "");
    return `${noDots}@gmail.com`;
  }
  return normalized;
};

const ADMIN_EMAILS = (() => {
  const base = ["mipotrerooficial@gmail.com"];
  const source = Array.isArray(window.__admin_emails) ? window.__admin_emails : [];
  const merged = [...base, ...source];
  const seen = new Set();
  return merged
    .map((value) => (typeof value === "string" ? canonicalizeEmail(value) : ""))
    .filter((value) => {
      if (!value || seen.has(value)) return false;
      seen.add(value);
      return true;
    });
})();

const normalizeOrigin = (value) => {
  if (typeof value !== "string") return "";
  return value.trim().replace(/\/+$/, "");
};

const isBackendApiBlocked = () => {
  if (typeof window.__api_blocked !== "undefined" && window.__api_blocked) {
    return true;
  }
  return false;
};

const getEffectiveApiBase = () => {
  if (isBackendApiBlocked()) {
    return null;
  }
  const explicitApiBase = normalizeOrigin(window.__api_base);
  const customFunctionsDomain = normalizeOrigin(window.__functions_domain);
  const currentEnv = typeof window.__current_env !== "undefined" ? window.__current_env : "";
  if (currentEnv !== "production" && !explicitApiBase && !customFunctionsDomain) {
    return null;
  }
  return explicitApiBase || (customFunctionsDomain ? `${customFunctionsDomain}/api/v1` : "/api/v1");
};

const composeApiUrl = (path = "") => {
  if (isBackendApiBlocked()) {
    const reason = window.__api_blocked_reason || "El servicio backend de la API no está disponible. Operación bloqueada.";
    throw new Error(`[SERVICIO NO DISPONIBLE] ${reason}`);
  }
  const baseUrl = getEffectiveApiBase();
  if (!baseUrl) {
    throw new Error("[SERVICIO NO DISPONIBLE] URL de API no configurada para este entorno.");
  }
  return path.startsWith("/") ? `${baseUrl}${path}` : `${baseUrl}/${path}`;
};

const byId = (id) => (typeof id === "string" ? document.getElementById(id) : null);

const toggleHidden = (element, hide) => {
  if (!element) return;
  element.classList.toggle("hidden", Boolean(hide));
};

const isAllowedAdminEmail = (email) => ADMIN_EMAILS.includes(canonicalizeEmail(email));

const deriveAdminDefaults = (email) => {
  const local = normalizeEmail(email).split("@")[0] || "admin";
  const name = local ? `${local}` : "Administrador";
  return {
    name: name.charAt(0).toUpperCase() + name.slice(1),
    phone: ADMIN_AUTO_PHONE,
    age: ADMIN_AUTO_AGE
  };
};

const updateAdminUiState = () => {
  if (dom.adminPanel) {
    toggleHidden(dom.adminPanel, !isAdminUser);
  }
  if (dom.adminMatches && !isAdminUser) {
    dom.adminMatches.innerHTML =
      '<p class="info-message">Accedé con el correo autorizado para ver los partidos organizados.</p>';
  }
};

const applyAdminModeUi = () => {
  if (isAdminUser) {
    setPhoneGateState(true);
    if (dom.phoneBlocker) toggleHidden(dom.phoneBlocker, true);
    if (dom.crearPartidoForm) dom.crearPartidoForm.classList.add("admin-disabled");
    if (dom.btnCrear) dom.btnCrear.disabled = true;
    if (dom.createTeamForm) {
      dom.createTeamForm.classList.add("admin-disabled");
      dom.createTeamForm.querySelectorAll("button, input, textarea, select").forEach((el) => {
        el.disabled = true;
      });
    }
    if (dom.joinRequestsList) toggleHidden(dom.joinRequestsList.closest(".notifications-column") || dom.joinRequestsList, false);
    if (dom.individualRequestsList) toggleHidden(dom.individualRequestsList.closest(".notifications-column") || dom.individualRequestsList, false);
    if (dom.invitationsList) toggleHidden(dom.invitationsList.closest(".notifications-column") || dom.invitationsList, false);
    if (dom.teamsDirectory) toggleHidden(dom.teamsDirectory, false);
    enforceAdminPhoneBypass();
  } else {
    if (dom.btnCrear) dom.btnCrear.disabled = false;
    if (dom.crearPartidoForm) dom.crearPartidoForm.classList.remove("admin-disabled");
    if (dom.createTeamForm) {
      dom.createTeamForm.classList.remove("admin-disabled");
      dom.createTeamForm.querySelectorAll("button, input, textarea, select").forEach((el) => {
        el.disabled = false;
      });
    }
    if (dom.joinRequestsList) toggleHidden(dom.joinRequestsList.closest(".notifications-column") || dom.joinRequestsList, false);
    if (dom.individualRequestsList) toggleHidden(dom.individualRequestsList.closest(".notifications-column") || dom.individualRequestsList, false);
    if (dom.invitationsList) toggleHidden(dom.invitationsList.closest(".notifications-column") || dom.invitationsList, false);
    if (dom.teamsDirectory) toggleHidden(dom.teamsDirectory, false);
  }
};

const setAdminFromUser = async (userOrEmail) => {
  const candidates = [];
  if (typeof userOrEmail === "string") {
    candidates.push(userOrEmail);
  } else if (userOrEmail && typeof userOrEmail === "object") {
    if (userOrEmail.email) candidates.push(userOrEmail.email);
    if (Array.isArray(userOrEmail.providerData)) {
      userOrEmail.providerData.forEach((provider) => {
        if (provider?.email) candidates.push(provider.email);
      });
    }
  }
  const canonicalCandidates = candidates.map((value) => canonicalizeEmail(value)).filter(Boolean);
  let allowed = canonicalCandidates.some((email) => isAllowedAdminEmail(email));
  if (!allowed && userOrEmail?.getIdTokenResult) {
    try {
      const token = await userOrEmail.getIdTokenResult();
      const claims = token?.claims || {};
      if (claims.admin || claims.isAdmin) allowed = true;
    } catch (error) {
      console.warn("No se pudieron leer claims de admin:", error);
    }
  }
  isAdminUser = allowed;
  updateAdminUiState();
  applyAdminModeUi();
  return isAdminUser;
};

const setAdminFromEmail = (email) => setAdminFromUser(email);

const showGlobalMessage = (text, type = "info") => {
  const el = byId("global-mensaje");
  if (!el) {
    console[type === "error" ? "error" : "log"](text);
    return;
  }
  el.textContent = text;
  el.className = "mensaje";
  el.classList.add(`mensaje-${type}`);
  el.classList.remove("hidden");
  clearTimeout(showGlobalMessage.timer);
  showGlobalMessage.timer = setTimeout(() => el.classList.add("hidden"), 5000);
};

const formatTeamColor = (value, fallback = DEFAULT_TEAM_COLOR) => {
  if (typeof value !== "string") return fallback;
  const normalized = value.trim();
  return /^#([0-9a-f]{6})$/i.test(normalized) ? normalized : fallback;
};

const initialsFromName = (value) => {
  if (typeof value !== "string") return "MP";
  const letters = value
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0].toUpperCase());
  return letters.length ? letters.join("") : "MP";
};

const buildTeamShieldPlaceholder = (name, color) => {
  const initials = initialsFromName(name);
  const background = formatTeamColor(color);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 160 160"><rect width="160" height="160" rx="36" fill="${background}"/><text x="50%" y="55%" dominant-baseline="middle" text-anchor="middle" font-family="Poppins, sans-serif" font-size="48" fill="#ffffff">${initials}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
};

// Avatares genéricos (animales y cosas de fútbol) para quien no sube foto.
const PLAYER_AVATARS = { foca: "🦭", tortuga: "🐢", mujer: "👩🏻", mujer2: "👩🏽", hombre: "👨🏻", hombre2: "👨🏽", leon: "🦁", tigre: "🐯", zorro: "🦊", lobo: "🐺", aguila: "🦅", oso: "🐻", panda: "🐼", toro: "🐂", tiburon: "🦈", pulpo: "🐙", pelota: "⚽", guante: "🧤" };
const AVATAR_COLORS = ["#10b981", "#3b82f6", "#f59e0b", "#ef4444", "#8b5cf6", "#14b8a6"];
const buildAvatarSrc = (avatarId) => {
  const emoji = PLAYER_AVATARS[avatarId];
  if (!emoji) return null;
  const color = AVATAR_COLORS[Object.keys(PLAYER_AVATARS).indexOf(avatarId) % AVATAR_COLORS.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 160 160"><circle cx="80" cy="80" r="80" fill="${color}"/><text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle" font-size="84">${emoji}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
};

// Foto del jugador > avatar elegido > iniciales.
const playerImageSrc = (player) => {
  if (typeof player?.photoUrl === "string" && player.photoUrl.trim()) return player.photoUrl;
  return buildAvatarSrc(player?.avatar) || buildTeamShieldPlaceholder(player?.nombre || "Jugador", "#10b981");
};

let currentUserAvatar = null;

// Nombre de jugador tocable: abre su perfil público.
const playerLink = (uid, name) => {
  const label = escapeHtml(name || "Jugador");
  if (!uid || typeof uid !== "string") return label;
  return `<button type="button" class="btn-secondary player-link" data-player-uid="${escapeHtml(uid)}">${label}</button>`;
};

const closePlayerProfile = () => {
  const modal = byId("player-modal");
  if (!modal || modal.classList.contains("hidden")) return;
  modal.classList.add("hidden");
  playerProfileOpener?.focus?.();
};
let playerProfileOpener = null;

const openPlayerProfile = async (uid, opener) => {
  const modal = byId("player-modal");
  const body = byId("player-modal-body");
  if (!modal || !body || !uid) return;
  playerProfileOpener = opener || null;
  body.innerHTML = '<p class="player-modal-loading">Cargando perfil...</p>';
  modal.classList.remove("hidden");
  byId("player-modal-close")?.focus();
  try {
    const p = await callApiWithRetry(`/equipos/players/${encodeURIComponent(uid)}`);
    const tags = [
      p.posicion,
      p.piernaHabil ? `Pierna ${p.piernaHabil.toLowerCase()}` : null,
      p.nivel,
      p.zona ? `📍 ${p.zona}` : null
    ].filter(Boolean);
    body.innerHTML = `
      <div class="player-modal-head">
        <img src="${escapeHtml(playerImageSrc(p))}" alt="" class="player-modal-photo">
        <div>
          <h3 id="player-modal-name">${escapeHtml(p.nombre)}${p.phoneVerified ? ' <span class="verified-badge">✓ verificado</span>' : ""}</h3>
          ${typeof p.edad === "number" ? `<p class="player-modal-age">${p.edad} años</p>` : ""}
        </div>
      </div>
      ${tags.length ? `<p class="pf-tags">${tags.map((t) => `<span class="pf-tag">${escapeHtml(t)}</span>`).join("")}</p>` : ""}
      <p class="pf-bio">${escapeHtml(p.descripcion || "Todavía no contó cómo juega.")}</p>
      ${Array.isArray(p.equipos) && p.equipos.length
        ? `<p class="player-modal-teams"><strong>Equipos:</strong> ${p.equipos.map(escapeHtml).join(", ")}</p>`
        : ""}`;
  } catch (error) {
    body.innerHTML = `<p class="player-modal-loading">${escapeHtml(error?.data?.mensaje || "No se pudo cargar el perfil.")}</p>`;
  }
};

const setupPlayerProfiles = () => {
  document.addEventListener("click", (event) => {
    const link = event.target.closest("[data-player-uid]");
    if (link) {
      event.preventDefault();
      openPlayerProfile(link.dataset.playerUid, link);
      return;
    }
    if (event.target.id === "player-modal") closePlayerProfile();
  });
  byId("player-modal-close")?.addEventListener("click", closePlayerProfile);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closePlayerProfile();
  });
};

const sanitizeFileName = (name = "") => {
  if (!name) return `archivo-${Date.now()}`;
  return name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/gi, "-")
    .replace(/^-+|-+$/g, "");
};

const validateImageFile = (file) => {
  if (!file) return "Selecciona una imagen para continuar.";
  if (file.size > MAX_IMAGE_SIZE_BYTES) {
    return "La imagen debe pesar menos de 2 MB.";
  }
  if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
    return "Usa una imagen JPG, PNG o WEBP.";
  }
  return null;
};

const uploadImageFile = async (file, destinationPath) => {
  if (!storage) {
    throw new Error("El almacenamiento no está inicializado.");
  }
  const fileRef = storageRef(storage, destinationPath);
  await uploadBytes(fileRef, file, { contentType: file.type });
  return getDownloadURL(fileRef);
};

const updateProfilePhotoPreview = (url) => {
  if (!dom.profilePhotoPreview) return;
  // Sin foto: iniciales del jugador (más personal que un genérico).
  const hasName = currentUserName && currentUserName !== "-";
  const source = typeof url === "string" && url.trim()
    ? url
    : buildAvatarSrc(currentUserAvatar) || (hasName ? buildTeamShieldPlaceholder(currentUserName, "#10b981") : defaultProfilePhotoSrc);
  if (source) {
    dom.profilePhotoPreview.src = source;
    dom.profilePhotoPreview.alt =
      currentUserName && currentUserName !== "-"
        ? `Foto de ${currentUserName}`
        : "Foto de jugador";
  }
};

const getTeamShieldUrl = (team) => {
  if (!team) return buildTeamShieldPlaceholder("Equipo", DEFAULT_TEAM_COLOR);
  if (typeof team.shieldUrl === "string" && team.shieldUrl.trim()) {
    return team.shieldUrl;
  }
  return buildTeamShieldPlaceholder(team.name || "Equipo", team.jerseyColor || DEFAULT_TEAM_COLOR);
};

const normalizePhoneInput = (value = "") => {
  if (typeof value !== "string") return "";
  let phone = value.trim();
  if (!phone) return "";
  const startsWithPlus = phone.startsWith("+");
  phone = phone.replace(/[^\d+]/g, "");
  if (!phone) return "";
  if (startsWithPlus) {
    const normalized = `+${phone.slice(1).replace(/\D/g, "")}`;
    return normalized.length >= 10 ? normalized : "";
  }
  let digits = phone.replace(/\D/g, "");
  digits = digits.replace(/^0+/, "");
  if (!digits) return "";
  if (digits.startsWith("549")) return `+${digits}`;
  if (digits.startsWith("54")) return `+549${digits.slice(2)}`;
  return `+549${digits}`;
};

const normalizeAnyPhone = (value) => {
  if (typeof value === "number") value = String(value);
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed) return "";
  return normalizePhoneInput(trimmed) || trimmed;
};

// Fecha local en el mismo formato que guarda el formulario ("2026-12-05T21:00"): sirve para filtrar en Firestore.
const localDateTimeString = (date = new Date()) => {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

const isMatchExpired = (match) => {
  const status = buildMatchStatus(match);
  return status.hasValidDate && status.date.getTime() < Date.now();
};

const doesTeamIncludeUser = (team) => {
  if (!team || !currentUserId) return false;
  const sources = [
    team.members,
    team.memberIds,
    team.membersIds,
    team.memberIDs,
    team.players,
    team.roster
  ];
  for (const source of sources) {
    if (!Array.isArray(source)) continue;
    for (const item of source) {
      if (typeof item === "string" && item === currentUserId) return true;
      if (item && typeof item === "object") {
        const id = item.uid || item.userId || item.id;
        if (id === currentUserId) return true;
      }
    }
  }
  if (team.ownerId && team.ownerId === currentUserId) return true;
  return false;
};

const scheduleDeleteMatch = async (matchId) => {
  // Borrado deshabilitado en cliente para evitar errores de permisos.
  return;
};

const extractPhoneFromRecord = (value) => {
  if (!value) return "";
  if (typeof value === "string" || typeof value === "number") return normalizeAnyPhone(value);
  if (typeof value !== "object") return "";
  const candidates = [
    value.phoneNumber,
    value.phone,
    value.telefono,
    value.captainPhone,
    value.captainPhoneNumber,
    value.captain?.phone,
    value.captain?.phoneNumber,
    value.contactPhone,
    value.contact?.phone,
    value.contact?.phoneNumber
  ];
  const found = candidates.map((item) => normalizeAnyPhone(item)).find(Boolean);
  return found || "";
};

const formatPhoneLink = (phone) => {
  const normalized = normalizeAnyPhone(phone);
  return normalized ? `<a href="tel:${normalized}">${normalized}</a>` : "Sin telefono";
};

const extractPlayersFromTeam = (team, details = {}) => {
  if (!team || typeof team !== "object") return [];
  const sources = [
    team.players,
    team.members,
    team.roster,
    team.playerList,
    team.playerIds,
    team.memberIds,
    team.membersIds,
    team.memberIDs,
    team.playersList
  ];
  for (const source of sources) {
    if (Array.isArray(source) && source.length) {
      return source.map((p) => {
        if (typeof p === "string") return { id: null, name: p, phone: "" };
        if (!p || typeof p !== "object") return { id: null, name: "Jugador", phone: "" };
        return {
          id: p.uid || p.userId || p.id || null,
          name: p.name || p.displayName || p.fullName || p.alias || (p.id ? `Jugador ${p.id}` : "Jugador"),
          phone: extractPhoneFromRecord(p)
        };
      });
    }
  }
  const memberNames = Array.isArray(team.memberNames?.length ? team.memberNames : details.memberNames)
    ? team.memberNames || details.memberNames
    : [];
  const memberPhones = Array.isArray(team.memberPhones?.length ? team.memberPhones : details.memberPhones)
    ? team.memberPhones || details.memberPhones
    : [];
  if (memberNames.length) {
    return memberNames.map((name, idx) => ({
      id: null,
      name: typeof name === "string" ? name : "Jugador",
      phone: normalizeAnyPhone(memberPhones[idx])
    }));
  }
  return [];
};

const computeTeamSize = (team, details = {}, fallback = 0) => {
  if (!team) return fallback;
  const numbers = [
    team.playersCount,
    team.playerCount,
    team.memberCount,
    team.count,
    team.size,
    team.totalPlayers
  ].filter((n) => Number.isFinite(n) && n >= 0);
  const arrays = [
    team.players,
    team.members,
    team.roster,
    team.playerList,
    team.memberIds,
    team.membersIds,
    team.memberIDs,
    team.playerIds,
    team.playersList
  ].filter((arr) => Array.isArray(arr));
  const detailArrays = [details.memberNames].filter((arr) => Array.isArray(arr));
  const arrayLengths = [...arrays, ...detailArrays].map((arr) => arr.length);
  const maxArray = arrayLengths.length ? Math.max(...arrayLengths) : 0;
  const maxNumber = numbers.length ? Math.max(...numbers) : 0;
  const maxValue = Math.max(maxArray, maxNumber);
  if (maxValue > 0) return maxValue;
  return fallback;
};

const getDefaultTeamSize = () => 0;

const MATCH_CAPACITY_BY_MODALITY = {
  "Futbol 5": 10,
  "Futbol 7": 14
};

const countConfirmedPlayers = (match) => {
  const fallback = getDefaultTeamSize(match);
  const teamAPlayers = computeTeamSize(match?.teamA, {}, fallback);
  const teamBPlayers = computeTeamSize(match?.teamB, {}, fallback);
  const individuals = Array.isArray(match?.individualPlayers) ? match.individualPlayers.length : 0;
  return teamAPlayers + teamBPlayers + individuals;
};
const buildMatchStatus = (match) => {
  const date = match?.dateTime ? new Date(match.dateTime) : null;
  const hasValidDate = date instanceof Date && !Number.isNaN(date?.getTime());
  const hoursToMatch = hasValidDate ? (date.getTime() - Date.now()) / 36e5 : null;
  const inferredPlayers = countConfirmedPlayers(match);
  const confirmedPlayers = Math.max(
    inferredPlayers,
    Number(match?.confirmedPlayers) || 0,
    Number(match?.playerCount) || 0
  );
  const capacity = Number(match?.maxPlayers) || MATCH_CAPACITY_BY_MODALITY[match?.modality] || null;
  const state = String(match?.status || "open").toLowerCase();
  const isCancelled = state === "cancelled";
  const isCompleted = state === "completed";
  const isFull = state === "full" || (capacity !== null && confirmedPlayers >= capacity);
  const missing = capacity === null ? null : Math.max(capacity - confirmedPlayers, 0);
  const isUnavailable = isCancelled || isCompleted || isFull;
  return {
    date,
    hasValidDate,
    hoursToMatch,
    confirmedPlayers,
    capacity,
    missing,
    isFull,
    isCancelled,
    isCompleted,
    isUnavailable
  };
};

const normalizeAgeValue = (value) => {
  const ageNumber = Number(value);
  if (!Number.isFinite(ageNumber)) return null;
  const rounded = Math.floor(ageNumber);
  if (rounded < 10 || rounded > 90) return null;
  return rounded;
};

const callApiWithRetry = async (path, options = {}, attempt = 1) => {
  if (isBackendApiBlocked()) {
    const reason = window.__api_blocked_reason || "El servicio backend no está disponible.";
    if (typeof showToast === "function") {
      showToast(reason, "error");
    }
    throw new Error(`[SERVICIO NO DISPONIBLE] ${reason}`);
  }
  const {
    method = "GET",
    body,
    headers = {},
    authRequired = true,
    signal
  } = options;

  const requestHeaders = {
    "Content-Type": "application/json",
    ...headers
  };

  if (appCheckInstance) {
    try {
      const { token } = await getAppCheckToken(appCheckInstance);
      if (token) requestHeaders["X-Firebase-AppCheck"] = token;
    } catch (error) {
      console.warn("No se pudo obtener token de App Check:", error);
    }
  }

  if (authRequired) {
    if (!auth?.currentUser) throw new Error("Debes iniciar sesion.");
    requestHeaders.Authorization = `Bearer ${await auth.currentUser.getIdToken(attempt > 1)}`;
  }

  const response = await fetch(composeApiUrl(path), {
    method,
    headers: requestHeaders,
    signal,
    body: body === undefined ? undefined : JSON.stringify(body)
  });

  if (response.status === 401 && authRequired && attempt < 2) {
    await auth.currentUser?.getIdToken(true);
    return callApiWithRetry(path, options, attempt + 1);
  }

  const contentType = response.headers.get("content-type") || "";
  const payload = contentType.includes("application/json")
    ? await response.json().catch(() => null)
    : await response.text().catch(() => null);

  if (!response.ok) {
    const error = new Error(payload?.mensaje || payload?.message || `Error HTTP ${response.status}`);
    error.status = response.status;
    error.data = payload;
    throw error;
  }

  return payload;
};

const initFirebase = () => {
  if (app) return;
  const rawConfig = typeof window.__firebase_config !== "undefined" ? window.__firebase_config : null;
  if (!rawConfig) throw new Error("No se encontro la configuracion de Firebase.");
  firebaseConfig = typeof rawConfig === "string" ? JSON.parse(rawConfig) : rawConfig;

  // Barrera de seguridad estricta: Prevenir conexiones no autorizadas o accidentales a producción
  const currentEnv = typeof window.__current_env !== "undefined" ? window.__current_env : "production";
  if (currentEnv !== "production" && firebaseConfig.projectId === "mi-potrero-82") {
    const errorMsg = `[SEGURIDAD BLOQUEANTE] Entorno "${currentEnv}" no puede conectarse al proyecto de producción (mi-potrero-82).`;
    console.error(errorMsg);
    throw new Error(errorMsg);
  }

  app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getFirestore(app);
  storage = getStorage(app);
  if (window.__use_emulators === true) {
    // npm run dev: todo queda en esta PC (los SMS y mails aparecen en http://127.0.0.1:4000).
    connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
    connectFirestoreEmulator(db, "127.0.0.1", 8080);
    connectStorageEmulator(storage, "127.0.0.1", 9199);
  }
  try {
    const vapidKey =
      typeof window.__fcm_vapid_key === "string" && window.__fcm_vapid_key.trim()
        ? window.__fcm_vapid_key.trim()
        : null;
    if (vapidKey && typeof Notification !== "undefined") {
      messaging = getMessaging(app);
      messaging.vapidKey = vapidKey;
    }
  } catch (error) {
    console.warn("No se pudo inicializar messaging:", error);
  }

  const siteKey = typeof window.__app_check_site_key === "string" ? window.__app_check_site_key.trim() : "";
  if (siteKey) {
    try {
      appCheckInstance = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(siteKey),
        isTokenAutoRefreshEnabled: true
      });
    } catch (error) {
      console.warn("App Check no pudo inicializarse:", error);
    }
  }
};

const cacheDom = () => {
  dom.body = document.body;
  dom.layout = document.querySelector(".layout");
  dom.authContainer = byId("auth-container");
  dom.contentContainer = byId("content-container");
  dom.registerForm = byId("register-form");
  dom.loginForm = byId("login-form");
  dom.registerName = byId("reg-nombre");
  dom.registerEmail = byId("reg-email");
  dom.registerPhone = byId("reg-phone");
  dom.registerAge = byId("reg-edad");
  dom.registerPassword = byId("reg-password");
  dom.registerAdminFlag = byId("reg-admin-flag");
  dom.loginEmail = byId("login-email");
  dom.loginPassword = byId("login-password");
  dom.showLoginLink = byId("show-login");
  dom.showRegisterLink = byId("show-register");
  dom.forgotPasswordLink = byId("forgot-password");
  dom.googleButton = byId("google-signin");
  dom.logoutButton = byId("btn-logout");
  dom.sections = Array.from(document.querySelectorAll("section[id$='-section']"));
  dom.navLinks = Array.from(document.querySelectorAll("a.nav-link"));
  dom.sidebar = byId("sidebar");
  dom.mobileMenuToggle = byId("mobile-menu-toggle");
  dom.mobileMenuClose = byId("mobile-menu-close");
  dom.mobileSidebarBackdrop = byId("mobile-sidebar-backdrop");
  dom.pitchWrapper = byId("lugar-partido-wrapper");
  dom.pitchSelect = byId("lugar-partido");
  dom.pitchDetail = byId("lugar-partido-detalle");
  dom.availableMatches = byId("lista-partidos");
  dom.userMatches = byId("mis-partidos");
  dom.invitationsList = byId("invitaciones-list");
  dom.notificationCount = byId("notification-count");
  dom.userTeamsList = byId("user-teams-list");
  dom.teamsDirectory = byId("teams-directory");
  dom.joinRequestsList = byId("join-requests-list");
  dom.individualRequestsList = byId("individual-requests-list");
  dom.individualRequestsInline = byId("individual-requests-inline");
  dom.notificationPermissionLabel = byId("notification-permission-label");
  dom.enableNotificationsButton = byId("btn-enable-notifications");
  dom.profilePhoneActions = document.querySelector(".profile-phone-actions");
  dom.createTeamForm = byId("create-team-form");
  dom.createTeamName = byId("create-team-name");
  dom.createTeamDescription = byId("create-team-description");
  dom.createTeamColorName = byId("create-team-color-name");
  dom.createTeamColor = byId("create-team-color");
  dom.createTeamColorPreview = byId("create-team-color-preview");
  dom.createTeamShield = byId("create-team-shield");
  dom.createTeamFeedback = byId("create-team-feedback");
  // Elementos de la seccion Equipos (Fase 5)
  dom.teamsViewSwitch = byId("teams-view-switch");
  dom.tabExplorarEquipos = byId("tab-explorar-equipos");
  dom.tabMisEquipos = byId("tab-mis-equipos");
  dom.tabSolicitudesEquipos = byId("tab-solicitudes-equipos");
  dom.tabCrearEquipo = byId("tab-crear-equipo");
  dom.panelExplorarEquipos = byId("panel-explorar-equipos");
  dom.panelMisEquipos = byId("panel-mis-equipos");
  dom.panelSolicitudesEquipos = byId("panel-solicitudes-equipos");
  dom.panelCrearEquipo = byId("panel-crear-equipo");
  dom.teamsSearchInput = byId("teams-search-input");
  dom.teamsSearchClear = byId("teams-search-clear");
  dom.equiposMyTeamsList = byId("equipos-my-teams-list");
  dom.equiposJoinRequestsList = byId("equipos-join-requests-list");
  dom.badgeExplorarEquipos = byId("badge-explorar-equipos-count");
  dom.badgeMisEquipos = byId("badge-mis-equipos-count");
  dom.badgeSolicitudesEquipos = byId("badge-solicitudes-equipos-count");
  dom.btnHeaderCrearEquipo = byId("btn-header-crear-equipo");
  dom.btnShortcutCrearEquipo = byId("btn-shortcut-crear-equipo");
  dom.btnGotoCrearEquipo = byId("btn-goto-crear-equipo");
  // Modales
  dom.modalTeamJoin = byId("modal-team-join-request");
  dom.modalTeamJoinName = byId("modal-team-join-name");
  dom.teamJoinMessage = byId("team-join-message");
  dom.teamJoinCharCount = byId("team-join-char-count");
  dom.btnCancelTeamJoin = byId("btn-cancel-team-join");
  dom.btnSubmitTeamJoin = byId("btn-submit-team-join");
  dom.btnCloseTeamJoin = byId("btn-close-team-join");
  dom.modalTeamJoinBackdrop = byId("modal-team-join-backdrop");
  dom.teamJoinModalFeedback = byId("team-join-modal-feedback");
  dom.modalTeamInvite = byId("modal-team-invite");
  dom.modalTeamInviteName = byId("modal-team-invite-name");
  dom.teamInviteSearchInput = byId("team-invite-search-input");
  dom.teamInviteSearchSpinner = byId("team-invite-search-spinner");
  dom.teamInviteSearchResults = byId("team-invite-search-results");
  dom.teamInviteEmailInput = byId("team-invite-email-input");
  dom.teamInviteSelectedPlayer = byId("team-invite-selected-player");
  dom.selectedPlayerName = byId("selected-player-name");
  dom.selectedPlayerEmail = byId("selected-player-email");
  dom.btnClearSelectedPlayer = byId("btn-clear-selected-player");
  dom.btnCancelTeamInvite = byId("btn-cancel-team-invite");
  dom.btnSubmitTeamInvite = byId("btn-submit-team-invite");
  dom.btnCloseTeamInvite = byId("btn-close-team-invite");
  dom.modalTeamInviteBackdrop = byId("modal-team-invite-backdrop");
  dom.teamInviteModalFeedback = byId("team-invite-modal-feedback");
  // Live Preview y validacion
  dom.teamLivePreviewCard = byId("team-live-preview-card");
  dom.previewTeamBanner = byId("preview-team-banner");
  dom.previewTeamShieldFallback = byId("preview-team-shield-fallback");
  dom.previewTeamShieldImg = byId("preview-team-shield-img");
  dom.previewTeamName = byId("preview-team-name");
  dom.previewTeamDescription = byId("preview-team-description");
  dom.previewTeamColorTag = byId("preview-team-color-tag");
  dom.previewColorDot = byId("preview-color-dot");
  dom.previewTeamColorText = byId("preview-team-color-text");
  dom.previewTeamCaptainName = byId("preview-team-captain-name");
  dom.errorTeamName = byId("error-team-name");
  dom.errorTeamDesc = byId("error-team-desc");
  dom.errorTeamColorName = byId("error-team-color-name");
  dom.crearPartidoForm = byId("crear-partido-form");
  dom.crearTeamSelect = byId("crearPartidoConEquipo");
  dom.crearFecha = byId("fecha");
  dom.crearTipo = byId("tipoFutbol");
  dom.btnCrear = byId("btnCrear");
  dom.lugarF5Notice = byId("lugar-partido-f5-notice");
  dom.previewModalityBadge = byId("preview-modality-badge");
  dom.previewStatusPill = byId("preview-status-pill");
  dom.previewDateDisplay = byId("preview-date-display");
  dom.previewLocationDisplay = byId("preview-location-display");
  dom.previewTeamDisplay = byId("preview-team-display");
  dom.previewCuposDisplay = byId("preview-cupos-display");
  dom.summaryMatchCapacity = byId("summary-match-capacity");
  dom.summaryModalityHint = byId("summary-modality-hint");
  dom.errorCrearEquipo = byId("error-crear-equipo");
  dom.errorTipoFutbol = byId("error-tipo-futbol");
  dom.errorFecha = byId("error-fecha");
  dom.errorLugarPartido = byId("error-lugar-partido");
  dom.profileName = byId("user-name-display");
  dom.explorarUserName = byId("explorar-user-name");
  dom.filterFecha = byId("filter-fecha");
  dom.filterModalidad = byId("filter-modalidad");
  dom.filterCancha = byId("filter-cancha");
  dom.filterCupos = byId("filter-cupos");
  dom.btnClearFilters = byId("btn-clear-filters");
  dom.tabBtnDisponibles = byId("tab-btn-disponibles");
  dom.tabBtnMisPartidos = byId("tab-btn-mis-partidos");
  dom.badgeDisponiblesCount = byId("badge-disponibles-count");
  dom.badgeMisCount = byId("badge-mis-count");
  dom.panelDisponibles = byId("panel-disponibles");
  dom.panelMisPartidos = byId("panel-mis-partidos");
  dom.profileAgeDisplay = byId("user-age-display");
  dom.profileEmail = byId("user-email-display");
  dom.profileId = byId("user-id-display");
  dom.profilePhone = byId("user-phone-display");
  dom.profilePositionDisplay = byId("profile-position-display");
  dom.profileDescriptionDisplay = byId("profile-description-display");
  dom.profilePhotoInput = byId("profile-photo-input");
  dom.profilePhotoPreview = byId("profile-photo-preview");
  if (!defaultProfilePhotoSrc && dom.profilePhotoPreview) {
    defaultProfilePhotoSrc = dom.profilePhotoPreview.getAttribute("src") || "";
  }
  dom.profileForm = byId("profile-extra-form");
  dom.profileAge = byId("profile-age");
  dom.profilePosition = byId("profile-position");
  dom.profileDescription = byId("profile-description");
  dom.profileFeedback = byId("profile-form-feedback");
  dom.deleteAccountButton = byId("btn-delete-account");
  dom.phoneBlocker = byId("phone-verification-blocker");
  dom.phoneBlockerOpen = byId("phone-blocker-open");
  dom.phoneModal = byId("phone-verification-modal");
  dom.phoneModalOpen = byId("open-phone-modal");
  dom.phoneModalNumber = byId("phone-modal-number");
  dom.phoneModalSend = byId("phone-modal-send");
  dom.phoneModalCodeSection = byId("phone-modal-code-section");
  dom.phoneModalCode = byId("phone-modal-code");
  dom.phoneModalConfirm = byId("phone-modal-confirm");
  dom.phoneModalCancel = byId("phone-modal-cancel");
  dom.phoneModalMessage = byId("phone-modal-message");
  dom.recaptchaContainer = byId("recaptcha-container");
  dom.privacyBanner = byId("privacy-banner");
  dom.acceptPrivacy = byId("btn-accept-privacy");
  dom.rejectPrivacy = byId("btn-reject-privacy");
  dom.adminPanel = byId("admin-panel");
  dom.adminMatches = byId("admin-matches");
  updateAdminUiState();
};
const toggleAppView = (isLoggedIn) => {
  toggleHidden(dom.authContainer, isLoggedIn);
  toggleHidden(dom.contentContainer, !isLoggedIn);
  dom.logoutButton?.classList.toggle("hidden", !isLoggedIn);
  document.body.classList.toggle("is-logged-in", isLoggedIn);
  byId("notif-bell")?.classList.toggle("hidden", !isLoggedIn);
  byId("bottom-nav")?.classList.toggle("hidden", !isLoggedIn);
  if (!isLoggedIn) closeNotifPanel();
  window.scrollTo({ top: 0 });
};

// ---- Panel de notificaciones (campanita) ----
const isNotifPanelOpen = () => document.body.classList.contains("notif-open");

const closeNotifPanel = () => {
  if (!isNotifPanelOpen()) return;
  document.body.classList.remove("notif-open");
  byId("notif-panel")?.setAttribute("aria-hidden", "true");
  byId("notif-backdrop")?.classList.add("hidden");
  const bell = byId("notif-bell");
  bell?.setAttribute("aria-expanded", "false");
  bell?.focus();
};

const openNotifPanel = () => {
  document.body.classList.add("notif-open");
  byId("notif-panel")?.setAttribute("aria-hidden", "false");
  byId("notif-backdrop")?.classList.remove("hidden");
  byId("notif-bell")?.setAttribute("aria-expanded", "true");
  byId("notif-close")?.focus();
};

// El contador suma todo lo que espera una respuesta tuya.
const updateNotifCount = () => {
  const panel = byId("notif-panel");
  if (!panel) return;
  const total = panel.querySelectorAll(".invite-card, .join-request-card").length;
  const badge = byId("notif-bell-count");
  if (badge) {
    badge.textContent = total > 9 ? "9+" : String(total);
    badge.classList.toggle("hidden", total === 0);
  }
  byId("notif-bell")?.setAttribute("aria-label", total ? `Notificaciones: ${total} pendientes` : "Notificaciones");
  byId("notif-empty")?.classList.toggle("hidden", total > 0);
  panel.querySelector(".notifications-wrapper")?.classList.toggle("hidden", total === 0);
};

const setupNotifPanel = () => {
  byId("notif-bell")?.addEventListener("click", () => (isNotifPanelOpen() ? closeNotifPanel() : openNotifPanel()));
  byId("notif-close")?.addEventListener("click", closeNotifPanel);
  byId("notif-backdrop")?.addEventListener("click", closeNotifPanel);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeNotifPanel();
  });
  const lists = ["callups-list", "invitaciones-list", "join-requests-list", "individual-requests-list"].map(byId).filter(Boolean);
  const observer = new MutationObserver(updateNotifCount);
  lists.forEach((list) => observer.observe(list, { childList: true, subtree: true }));
  updateNotifCount();
};

const updateProfileCard = (profile = {}) => {
  const resolvedName = profile.nombre || currentUserName || "-";
  if (dom.profileName) dom.profileName.textContent = resolvedName;
  if (dom.explorarUserName) dom.explorarUserName.textContent = profile.nombre || currentUserName || "Jugador";
  const ageValue = normalizeAgeValue(profile.edad ?? profile.age ?? currentUserAge);
  if (typeof ageValue === "number") {
    currentUserAge = ageValue;
  }
  if (dom.profileAgeDisplay) {
    if (typeof ageValue === "number") {
      dom.profileAgeDisplay.textContent = `${ageValue} a\u00f1os`;
      dom.profileAgeDisplay.classList.remove("hidden");
    } else {
      dom.profileAgeDisplay.classList.add("hidden");
    }
  }
  if (dom.profileEmail) dom.profileEmail.textContent = currentUserEmail || "-";
  if (dom.profileId) dom.profileId.textContent = currentUserId || "-";
  if (dom.profilePositionDisplay)
    dom.profilePositionDisplay.textContent = profile.posicion || "Sin posición";
  const setTag = (id, text) => {
    const el = byId(id);
    if (!el) return;
    el.textContent = text || "";
    el.classList.toggle("hidden", !text);
  };
  if ("piernaHabil" in profile) setTag("profile-foot-display", profile.piernaHabil ? `Pierna ${profile.piernaHabil.toLowerCase()}` : "");
  if ("nivel" in profile) setTag("profile-level-display", profile.nivel || "");
  if ("zona" in profile) setTag("profile-zone-display", profile.zona ? `📍 ${profile.zona}` : "");
  if (dom.profileDescriptionDisplay)
    dom.profileDescriptionDisplay.textContent =
      profile.descripcion || "Contá cómo jugás para que los capitanes te conozcan.";
  const emailStatus = byId("profile-email-status");
  if (emailStatus) {
    const verified = Boolean(auth?.currentUser?.emailVerified);
    emailStatus.textContent = verified ? "✓ Verificado" : "Pendiente";
    emailStatus.dataset.state = verified ? "ok" : "pending";
  }
  if (profile.photoUrl || currentUserPhotoUrl) {
    updateProfilePhotoPreview(profile.photoUrl || currentUserPhotoUrl);
  } else {
    updateProfilePhotoPreview(null);
  }
};

const updatePhoneDisplay = () => {
  if (!dom.profilePhone) return;
  const unlocked = Boolean(currentUserPhone) || isAdminUser;
  const phoneLabel = currentUserPhone || (isAdminUser ? ADMIN_AUTO_PHONE : "");
  dom.profilePhone.textContent = phoneLabel || "Sin verificar (opcional)";
  dom.profilePhone.dataset.status = unlocked ? "verified" : "missing";
  if (dom.phoneModalOpen) {
    dom.phoneModalOpen.classList.toggle("hidden", unlocked);
    dom.phoneModalOpen.disabled = unlocked;
  }
  if (dom.profilePhoneActions) {
    toggleHidden(dom.profilePhoneActions, !dom.profilePhoneActions || unlocked);
  }
  setPhoneGateState(unlocked);
};

const enforceAdminPhoneBypass = () => {
  if (!isAdminUser) return;
  if (dom.phoneBlocker) {
    dom.phoneBlocker.classList.add("hidden");
    dom.phoneBlocker.setAttribute("aria-hidden", "true");
    dom.phoneBlocker.style.pointerEvents = "none";
  }
  if (dom.phoneBlockerOpen) {
    dom.phoneBlockerOpen.disabled = true;
  }
  if (dom.phoneModalOpen) {
    dom.phoneModalOpen.classList.add("hidden");
    dom.phoneModalOpen.disabled = true;
  }
};

const setPhoneGateState = (unlocked) => {
  dom.phoneBlocker?.classList.toggle("hidden", Boolean(unlocked));
};

// Convocatorias: "¿Podés jugar?" cuando tu equipo arma o se suma a un partido.
const subscribeCallUps = () => {
  const list = byId("callups-list");
  if (!list || !currentUserId || !db) return;
  const callUpsQuery = query(
    collection(db, "matchConfirmations"),
    where("userId", "==", currentUserId),
    where("status", "==", "pending")
  );
  const unsubscribe = onSnapshot(
    callUpsQuery,
    (snapshot) => {
      const items = [];
      snapshot.forEach((docSnap) => items.push({ id: docSnap.id, ...docSnap.data() }));
      list.innerHTML = items
        .map((c) => {
          const dateLabel = c.dateTime ? formatMatchDateTimeDisplay(c.dateTime).formatted : "Fecha a confirmar";
          return `
            <div class="join-request-card callup-card">
              <h4>${escapeHtml(c.organizerName || "Tu capitán")} armó un partido con ${escapeHtml(c.teamName || "tu equipo")}</h4>
              <p class="form-hint">${escapeHtml(c.modality || "Fútbol")} · ${escapeHtml(dateLabel)} · ${escapeHtml(c.locationName || "Cancha a coordinar")}</p>
              <p><strong>¿Podés jugar?</strong></p>
              <div class="join-request-actions">
                <button type="button" class="btn-primary btn-callup" data-match-id="${escapeHtml(c.matchId)}" data-response="accepted">Voy ✓</button>
                <button type="button" class="btn-secondary btn-callup" data-match-id="${escapeHtml(c.matchId)}" data-response="declined">No puedo</button>
              </div>
            </div>`;
        })
        .join("");
      list.querySelectorAll(".btn-callup").forEach((button) => {
        button.addEventListener("click", async () => {
          list.querySelectorAll(".btn-callup").forEach((b) => { b.disabled = true; });
          try {
            const result = await callApiWithRetry("/partidos/confirm", {
              method: "POST",
              body: { matchId: button.dataset.matchId, response: button.dataset.response }
            });
            showGlobalMessage(result?.mensaje || "Respuesta enviada.", "exito");
          } catch (error) {
            showGlobalMessage(error?.data?.mensaje || "No se pudo enviar tu respuesta.", "error");
            list.querySelectorAll(".btn-callup").forEach((b) => { b.disabled = false; });
          }
        });
      });
    },
    (error) => console.error("Error al cargar convocatorias:", error)
  );
  realtimeUnsubs.add(unsubscribe);
};

const cleanupRealtime = () => {
  realtimeUnsubs.forEach((unsub) => {
    try {
      unsub();
    } catch {}
  });
  realtimeUnsubs.clear();
  unsubscribeAvailableMatches = null;
  unsubscribeUserMatches = null;
  unsubscribeUserPendingRequests = null;
  unsubscribeInvitations = null;
  unsubscribeJoinRequests = null;
  unsubscribeIndividualRequests = null;
  unsubscribeAdminMatches = null;
};

const ensureUserTeams = async (force = false) => {
  if (!auth?.currentUser || !db) return [];
  if (force) {
    userTeamsCache = [];
    userTeamsPromise = null;
  }
  if (userTeamsCache.length && !force) return userTeamsCache;
  if (!userTeamsPromise) {
    userTeamsPromise = (async () => {
      const userDoc = await getDoc(doc(db, "users", currentUserId));
      const teamIds = userDoc.exists() ? userDoc.data()?.teams || [] : [];
      if (!teamIds.length) {
        userTeamsCache = [];
        return userTeamsCache;
      }
      const snapshots = await Promise.all(teamIds.map((id) => getDoc(doc(db, "teams", id))));
      userTeamsCache = snapshots
        .filter((snap) => snap.exists())
        .map((snap) => ({ id: snap.id, ...snap.data() }));
      return userTeamsCache;
    })()
      .catch((error) => {
        console.error("No se pudieron cargar los equipos:", error);
        userTeamsCache = [];
        return [];
      })
      .finally(() => {
        userTeamsPromise = null;
      });
  }
  return userTeamsPromise;
};

const loadTeamsForCreation = async (force = false) => {
  const select = dom.crearTeamSelect;
  if (!select || !currentUserId) return;
  select.innerHTML = `
    <option value="">Elegí cómo organizás</option>
    <option value="__open__">Sin equipo: partido abierto (se suman jugadores sueltos)</option>`;
  const teams = await ensureUserTeams(force);
  // Sin equipos, lo más rápido es el partido abierto: queda elegido.
  if (!teams.length) {
    select.value = "__open__";
    return;
  }
  teams.forEach((team) => {
    const option = document.createElement("option");
    option.value = team.id;
    option.textContent = `${team.name} (${team.memberNames?.length || 0} miembros)`;
    select.appendChild(option);
  });
};

const parsePitchOptionsPayload = (payload) => {
  const rawList = Array.isArray(payload?.pitches) ? payload.pitches : Array.isArray(payload) ? payload : [];
  return rawList
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const id = typeof item.id === "string" ? item.id.trim() : "";
      const name = typeof item.name === "string" ? item.name.trim() : "";
      const price = Number(item.price);
      const currency =
        typeof item.currency === "string" && item.currency.trim()
          ? item.currency.trim().toUpperCase()
          : "ARS";
      if (!id || !name || !Number.isFinite(price) || price <= 0) return null;
      return { id, name, price, currency };
    })
    .filter(Boolean);
};

const ensurePitchOptionsLoaded = async (force = false) => {
  if (force) {
    pitchOptions = [];
    pitchOptionsPromise = null;
  }
  if (pitchOptions.length) return pitchOptions;
  if (!pitchOptionsPromise) {
    pitchOptionsPromise = (async () => {
      const response = await callApiWithRetry("/partidos/pitches", {
        method: "GET",
        authRequired: false
      });
      const parsed = parsePitchOptionsPayload(response);
      pitchOptions = parsed;
      return pitchOptions;
    })()
      .catch((error) => {
        pitchOptions = [];
        throw error;
      })
      .finally(() => {
        pitchOptionsPromise = null;
      });
  }
  return pitchOptionsPromise;
};

const getPitchOptionById = (pitchId) => {
  if (!pitchId) return null;
  return pitchOptions.find((item) => item.id === pitchId) || null;
};

const ensurePitchOptionsRendered = () => {
  if (!dom.pitchSelect) return;
  if (pitchOptions.length) {
    dom.pitchSelect.disabled = false;
    renderPitchOptions();
    updatePitchDetail();
    return;
  }
  dom.pitchSelect.disabled = true;
  dom.pitchSelect.innerHTML = '<option value="">Cargando canchas...</option>';
  ensurePitchOptionsLoaded()
    .then(() => {
      if (!dom.pitchSelect) return;
      dom.pitchSelect.disabled = false;
      renderPitchOptions();
      updatePitchDetail();
    })
    .catch((error) => {
      console.error("No se pudieron cargar las canchas:", error);
      if (dom.pitchSelect) {
        dom.pitchSelect.innerHTML = '<option value="">No pudimos cargar las canchas</option>';
        dom.pitchSelect.disabled = true;
      }
    });
};

const prefetchPitchOptions = () => {
  ensurePitchOptionsLoaded().catch((error) => {
    console.warn("No pudimos precargar las canchas:", error);
  });
};

const renderPitchOptions = () => {
  if (!dom.pitchSelect) return;
  const selected = dom.pitchSelect.value;
  dom.pitchSelect.innerHTML = '<option value="">Elegí la cancha</option>';
  if (!pitchOptions.length) {
    const emptyOption = document.createElement("option");
    emptyOption.value = "";
    emptyOption.textContent = "No hay canchas disponibles";
    emptyOption.disabled = true;
    dom.pitchSelect.appendChild(emptyOption);
    dom.pitchSelect.value = "";
    return;
  }
  pitchOptions.forEach((pitch) => {
    const option = document.createElement("option");
    option.value = pitch.id;
    const formattedPrice = pitch.price?.toLocaleString
      ? pitch.price.toLocaleString("es-AR")
      : String(pitch.price);
    option.textContent = `${pitch.name} · $${formattedPrice} por jugador`;
    dom.pitchSelect.appendChild(option);
  });
  if (selected) {
    dom.pitchSelect.value = selected;
    if (dom.pitchSelect.value !== selected) {
      dom.pitchSelect.value = "";
    }
  }
};

const updatePitchDetail = () => {
  if (!dom.pitchDetail) return;
  const pitchId = dom.pitchSelect?.value;
  if (!pitchId) {
    dom.pitchDetail.textContent = "";
    dom.pitchDetail.classList.add("hidden");
    return;
  }
  const data = getPitchOptionById(pitchId);
  if (!data) {
    dom.pitchDetail.textContent = "";
    dom.pitchDetail.classList.add("hidden");
    return;
  }
  const formatter = typeof Intl !== "undefined" ? new Intl.NumberFormat("es-AR", { style: "currency", currency: data.currency || "ARS" }) : null;
  const priceText = formatter ? formatter.format(data.price) : `$${data.price}`;
  dom.pitchDetail.textContent = `Costo estimado: ${priceText}`;
  dom.pitchDetail.classList.remove("hidden");
};

const showFieldError = (errorEl, inputEl, message) => {
  if (errorEl) {
    errorEl.textContent = message;
    errorEl.classList.remove("hidden");
  }
  if (inputEl) {
    inputEl.classList.add("is-invalid");
    inputEl.setAttribute("aria-invalid", "true");
  }
};

const clearFieldError = (errorEl, inputEl) => {
  if (errorEl) {
    errorEl.textContent = "";
    errorEl.classList.add("hidden");
  }
  if (inputEl) {
    inputEl.classList.remove("is-invalid");
    inputEl.removeAttribute("aria-invalid");
  }
};

const updateMatchPreview = () => {
  const tipoFutbol = dom.crearTipo?.value;
  if (tipoFutbol === "Futbol 5") {
    if (dom.previewModalityBadge) dom.previewModalityBadge.textContent = "⚽ Fútbol 5";
    if (dom.previewCuposDisplay) dom.previewCuposDisplay.textContent = "Cupos: 10 jugadores (5 por equipo)";
    if (dom.summaryMatchCapacity) dom.summaryMatchCapacity.textContent = "10 cupos";
    if (dom.summaryModalityHint) dom.summaryModalityHint.textContent = "5 vs 5 jugadores";
  } else if (tipoFutbol === "Futbol 7") {
    if (dom.previewModalityBadge) dom.previewModalityBadge.textContent = "⚽ Fútbol 7";
    if (dom.previewCuposDisplay) dom.previewCuposDisplay.textContent = "Cupos: 14 jugadores (7 por equipo)";
    if (dom.summaryMatchCapacity) dom.summaryMatchCapacity.textContent = "14 cupos";
    if (dom.summaryModalityHint) dom.summaryModalityHint.textContent = "7 vs 7 jugadores";
  } else {
    if (dom.previewModalityBadge) dom.previewModalityBadge.textContent = "⚽ Modalidad a definir";
    if (dom.previewCuposDisplay) dom.previewCuposDisplay.textContent = "Cupos: según modalidad";
    if (dom.summaryMatchCapacity) dom.summaryMatchCapacity.textContent = "10 / 14 cupos";
    if (dom.summaryModalityHint) dom.summaryModalityHint.textContent = "5 vs 5 o 7 vs 7";
  }

  const teamSelect = dom.crearTeamSelect;
  const selectedTeamText = teamSelect && teamSelect.selectedIndex > 0 ? teamSelect.options[teamSelect.selectedIndex].text : null;
  if (dom.previewTeamDisplay) {
    dom.previewTeamDisplay.textContent = selectedTeamText || "Selecciona tu equipo";
  }

  const dateTime = dom.crearFecha?.value;
  if (dom.previewDateDisplay) {
    if (dateTime) {
      const parsed = new Date(dateTime);
      if (!Number.isNaN(parsed.getTime())) {
        const formattedDate = parsed.toLocaleDateString("es-AR", {
          weekday: "short",
          day: "numeric",
          month: "short"
        });
        const formattedTime = parsed.toLocaleTimeString("es-AR", {
          hour: "2-digit",
          minute: "2-digit"
        });
        dom.previewDateDisplay.textContent = `${formattedDate.charAt(0).toUpperCase() + formattedDate.slice(1)}, ${formattedTime} hs`;
      } else {
        dom.previewDateDisplay.textContent = "Fecha a definir";
      }
    } else {
      dom.previewDateDisplay.textContent = "Fecha a definir";
    }
  }

  if (dom.previewLocationDisplay) {
    if (tipoFutbol === "Futbol 7") {
      const pitchId = dom.pitchSelect?.value;
      if (pitchId) {
        const pitch = getPitchOptionById(pitchId);
        dom.previewLocationDisplay.textContent = pitch ? `📍 ${pitch.name}` : "Cancha seleccionada";
      } else {
        dom.previewLocationDisplay.textContent = "📍 Elegir cancha (obligatoria F7)";
      }
    } else if (tipoFutbol === "Futbol 5") {
      dom.previewLocationDisplay.textContent = "📍 A coordinar (hasta 72hs previas)";
    } else {
      dom.previewLocationDisplay.textContent = "📍 Cancha a coordinar";
    }
  }
};

const syncPitchSection = () => {
  const tipoFutbol = dom.crearTipo?.value || "";
  const isF7 = tipoFutbol === "Futbol 7";
  const isF5 = tipoFutbol === "Futbol 5";
  toggleHidden(dom.pitchWrapper, !isF7 && !isF5);
  toggleHidden(dom.lugarF5Notice, !isF5);
  document.querySelector(".pitch-req-star")?.classList.toggle("hidden", !isF7);
  if (isF5) {
    ensurePitchOptionsRendered();
  } else if (!isF7) {
    if (dom.pitchSelect) {
      dom.pitchSelect.value = "";
      dom.pitchSelect.disabled = false;
    }
    if (dom.pitchDetail) {
      dom.pitchDetail.textContent = "";
      dom.pitchDetail.classList.add("hidden");
    }
    clearFieldError(dom.errorLugarPartido, dom.pitchSelect);
  } else {
    ensurePitchOptionsRendered();
  }
  updateMatchPreview();
};

let isCreatingMatch = false;

const handleCreateMatch = async () => {
  if (isCreatingMatch) return;
  if (isAdminUser) {
    showGlobalMessage("Modo administrador de solo lectura. No puedes crear partidos.", "info");
    return;
  }
  if (!auth?.currentUser || !currentUserId) {
    showGlobalMessage("Debes iniciar sesion para crear un partido.", "info");
    return;
  }
  const teamId = dom.crearTeamSelect?.value;
  const dateTime = dom.crearFecha?.value;
  const tipoFutbol = dom.crearTipo?.value;
  const matchDate = dateTime ? new Date(dateTime) : null;

  let hasErrors = false;
  if (!teamId) {
    showFieldError(dom.errorCrearEquipo, dom.crearTeamSelect, "Elegí tu equipo o partido abierto.");
    hasErrors = true;
  }
  if (!tipoFutbol) {
    showFieldError(dom.errorTipoFutbol, dom.crearTipo, "Seleccioná la modalidad de fútbol.");
    hasErrors = true;
  }
  if (!matchDate || Number.isNaN(matchDate.getTime())) {
    showFieldError(dom.errorFecha, dom.crearFecha, "Elegí una fecha y hora válidas.");
    hasErrors = true;
  } else {
    const hoursUntilMatch = (matchDate.getTime() - Date.now()) / 36e5;
    if (hoursUntilMatch < 24) {
      showFieldError(dom.errorFecha, dom.crearFecha, "El partido debe programarse con al menos 24 horas de anticipación.");
      hasErrors = true;
    }
  }

  let location = null;
  // Cancha: obligatoria en Fútbol 7; en Fútbol 5 se usa si la eligieron.
  if (tipoFutbol === "Futbol 7" || (tipoFutbol === "Futbol 5" && dom.pitchSelect?.value)) {
    const pitchId = dom.pitchSelect?.value;
    if (!pitchId) {
      showFieldError(dom.errorLugarPartido, dom.pitchSelect, "Seleccioná una cancha para Fútbol 7.");
      hasErrors = true;
    } else {
      let pitch = null;
      try {
        await ensurePitchOptionsLoaded();
        pitch = getPitchOptionById(pitchId);
      } catch (error) {
        console.error("No se pudieron cargar las canchas validadas:", error);
        showGlobalMessage("No pudimos validar las canchas disponibles. Intentá nuevamente.", "error");
        return;
      }
      if (!pitch) {
        showFieldError(dom.errorLugarPartido, dom.pitchSelect, "La cancha seleccionada no es válida.");
        hasErrors = true;
      } else {
        location = { id: pitch.id, name: pitch.name, price: pitch.price, currency: pitch.currency || "ARS" };
      }
    }
  }

  if (hasErrors) {
    showGlobalMessage("Revisá los campos obligatorios del partido.", "info");
    return;
  }

  try {
    isCreatingMatch = true;
    if (dom.btnCrear) {
      dom.btnCrear.disabled = true;
      dom.btnCrear.innerHTML = '<span class="loading-spinner-sm" aria-hidden="true"></span> Creando partido...';
    }
    const body = teamId === "__open__" ? { open: true, dateTime, tipoFutbol } : { teamId, dateTime, tipoFutbol };
    if (location) body.location = location;
    const result = await callApiWithRetry("/partidos", {
      method: "POST",
      body
    });
    showGlobalMessage(result?.mensaje || "Partido creado exitosamente.", "exito");
    dom.crearPartidoForm?.reset();
    refreshHourOptions();
    syncPitchSection();
    handleCreateButtonState();
    navigateTo("partidos-section");
  } catch (error) {
    console.error("Error al crear partido:", error);
    const msg = error?.data?.mensaje || error.message;
    showGlobalMessage(`Error al crear partido: ${msg}`, "error");
  } finally {
    isCreatingMatch = false;
    if (dom.btnCrear) {
      dom.btnCrear.innerHTML = '<span class="btn-text">Crear partido</span>';
      handleCreateButtonState();
    }
  }
};

const handleJoinMatch = async (matchId, teamId) => {
  if (isAdminUser) {
    showGlobalMessage("Modo administrador: no puedes unirte a partidos.", "info");
    return;
  }
  const existing = await getMatchById(matchId);
  if (existing && isUserAlreadyInMatch(existing)) {
    showGlobalMessage("Ya formas parte de este partido. No puedes unirte nuevamente.", "info");
    return;
  }
  if (!teamId) {
    showGlobalMessage("Selecciona un equipo para unirte.", "info");
    return;
  }
  try {
    const result = await callApiWithRetry("/partidos/join", {
      method: "POST",
      body: { matchId, teamId }
    });
    showGlobalMessage(result?.mensaje || "Te uniste al partido.", "exito");
    navigateTo("partidos-section");
  } catch (error) {
    console.error("Error al unirse al partido:", error);
    const msg = error?.data?.mensaje || error.message;
    showGlobalMessage(`Error al unirse: ${msg}`, "error");
  }
};

const handleIndividualJoinRequest = async (matchId, note) => {
  if (isAdminUser) {
    showGlobalMessage("Modo administrador: no puedes pedir lugar.", "info");
    return;
  }
  if (!matchId) return;
  const existing = await getMatchById(matchId);
  if (existing && isUserAlreadyInMatch(existing)) {
    showGlobalMessage("Ya formas parte de este partido. No puedes pedir lugar nuevamente.", "info");
    return;
  }
  if (!auth?.currentUser || !currentUserId) {
    showGlobalMessage("Inicia sesion para pedir lugar en un partido.", "info");
    return;
  }
  try {
    const result = await callApiWithRetry("/partidos/individual/request", {
      method: "POST",
      body: {
        matchId,
        mensaje: typeof note === "string" ? note.trim() : "",
        edad: currentUserAge
      }
    });
    showGlobalMessage(result?.mensaje || "Solicitud enviada al capitan.", "exito");
  } catch (error) {
    console.error("Error al solicitar unirte como jugador libre:", error);
    const msg = error?.data?.mensaje || error.message;
    showGlobalMessage(`No se pudo enviar tu solicitud: ${msg}`, "error");
  }
};

const escapeHtml = (str) => {
  if (typeof str !== "string") return String(str ?? "");
  return str.replace(/[&<>"']/g, (m) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[m]);
};

const formatMatchDateTimeDisplay = (dateTimeStr) => {
  if (!dateTimeStr) return { formatted: "Fecha a confirmar", isToday: false, isTomorrow: false };
  const d = new Date(dateTimeStr);
  if (Number.isNaN(d.getTime())) return { formatted: "Fecha a confirmar", isToday: false, isTomorrow: false };
  
  const now = new Date();
  const todayStr = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const matchDayTime = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const isToday = matchDayTime === todayStr;
  const isTomorrow = matchDayTime === (todayStr + 86400000);

  const dayNames = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];
  const monthNames = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];
  const dayName = dayNames[d.getDay()];
  const dayNum = d.getDate();
  const monthName = monthNames[d.getMonth()];
  const hours = String(d.getHours()).padStart(2, "0");
  const minutes = String(d.getMinutes()).padStart(2, "0");

  const formatted = `${dayName} ${dayNum} ${monthName} · ${hours}:${minutes} hs`;
  return { formatted, isToday, isTomorrow };
};

let cachedAvailableMatches = [];
let currentUserPendingPhone = null;

const formatPesos = (value) => `$${Number(value).toLocaleString("es-AR")}`;

// Fila corta de partido: lo que un jugador mira primero (cuándo, dónde, cuánto, cuántos faltan).
const renderQuickMatchItem = (match, { publicView = false } = {}) => {
  const dateInfo = formatMatchDateTimeDisplay(match.dateTime);
  const time = dateInfo.formatted.split("·")[1]?.trim() || "";
  const when = dateInfo.isToday ? `Hoy · ${time}` : dateInfo.isTomorrow ? `Mañana · ${time}` : dateInfo.formatted;
  const place = match.locationName || match.location?.name || "Cancha a coordinar";
  const status = publicView ? null : buildMatchStatus(match);
  const missing = publicView ? match.missing : status?.missing;
  const seekingRival = publicView ? match.seekingRival : !match.teamB && match.matchType !== "open";
  const price = Number(match.perPlayerCost || match.location?.price) || 0;
  const missingLabel = seekingRival
    ? "Busca rival y jugadores"
    : typeof missing === "number" && missing > 0
    ? `Faltan ${missing}`
    : "Completo";
  return `
    <button type="button" class="btn-secondary quick-match" data-match-id="${escapeHtml(match.id)}">
      <span class="quick-match-when ${dateInfo.isToday ? "is-today" : ""}">${escapeHtml(when)}</span>
      <span class="quick-match-info">
        <strong>${escapeHtml(match.modality || "Fútbol")} · ${escapeHtml(place)}</strong>
        <span>${escapeHtml(missingLabel)}${price ? ` · ${formatPesos(price)} c/u` : ""}</span>
      </span>
      <span class="quick-match-cta">${publicView ? "Quiero jugar" : "Me sumo"}</span>
    </button>`;
};

// Link de WhatsApp para invitar amigos a un partido (el link abre ese partido en la app).
const buildWhatsAppShareUrl = (match) => {
  const dateInfo = formatMatchDateTimeDisplay(match.dateTime);
  const time = dateInfo.formatted.split("·")[1]?.trim() || "";
  const when = dateInfo.isToday ? `hoy ${time}` : dateInfo.isTomorrow ? `mañana ${time}` : dateInfo.formatted;
  const place = match.location?.name || match.locationName || "cancha a coordinar";
  const missing = buildMatchStatus(match).missing;
  const price = Number(match.perPlayerCost || match.location?.price) || 0;
  const lines = [
    `⚽ ${match.modality || "Partido"} ${when} · ${place}`,
    typeof missing === "number" && missing > 0 ? `Faltan ${missing} jugadores` : "",
    price ? `${formatPesos(price)} por jugador` : "",
    `Sumate acá: ${window.location.origin}/?partido=${encodeURIComponent(match.id)}`
  ].filter(Boolean);
  return `https://wa.me/?text=${encodeURIComponent(lines.join("\n"))}`;
};

const renderShareButton = (match) => `
  <a class="btn-share-whatsapp" href="${escapeHtml(buildWhatsAppShareUrl(match))}" target="_blank" rel="noopener">
    Compartir por WhatsApp
  </a>`;

// ?partido=ID: partido que alguien compartió; se abre apenas cargan los partidos.
// ---- Cobro online (Mercado Pago). Si no está activado, no se muestra nada. ----
const hydratePayButtons = async (container) => {
  const slots = [...(container?.querySelectorAll(".pay-slot") || [])];
  if (!slots.length) return;
  try {
    const ids = slots.map((s) => s.dataset.matchId).join(",");
    const { activo, pagos } = await callApiWithRetry(`/pagos/estado?matchIds=${encodeURIComponent(ids)}`);
    slots.forEach((slot) => {
      const status = pagos?.[slot.dataset.matchId];
      if (status === "approved") {
        slot.innerHTML = '<p class="pay-done">✓ Pagaste tu lugar</p>';
        return;
      }
      if (!activo) return; // pago online apagado o sin configurar: sin botón
      const pending = status === "pending" ? '<p class="form-hint">Si ya pagaste, puede tardar unos minutos en confirmarse.</p>' : "";
      slot.innerHTML = `${pending}<button type="button" class="btn-primary btn-pay" data-match-id="${escapeHtml(slot.dataset.matchId)}">💳 Pagar mi lugar ${formatPesos(slot.dataset.amount)}</button>
        <p class="form-hint">Si te bajás con 24 h o más de anticipación, o se cancela el partido, te devolvemos el pago.</p>`;
    });
  } catch (error) {
    console.warn("No se pudo consultar el estado de pago:", error);
  }
};

document.addEventListener("click", async (event) => {
  const btn = event.target.closest(".btn-pay");
  if (!btn) return;
  btn.disabled = true;
  btn.textContent = "Abriendo Mercado Pago...";
  try {
    const { url } = await callApiWithRetry("/pagos/checkout", { method: "POST", body: { matchId: btn.dataset.matchId } });
    if (url) window.location.href = url;
  } catch (error) {
    showGlobalMessage(error?.data?.mensaje || "No se pudo iniciar el pago.", "error");
    btn.disabled = false;
    btn.textContent = "💳 Pagar mi lugar";
  }
});

// Vuelta de Mercado Pago: ?pago=ok|pendiente|error
const paymentReturn = (() => {
  try {
    return new URLSearchParams(window.location.search).get("pago");
  } catch {
    return null;
  }
})();
if (paymentReturn) {
  const messages = {
    ok: ["¡Pago recibido! En unos segundos aparece como pagado.", "exito"],
    pendiente: ["Tu pago quedó pendiente. Te avisamos cuando se acredite.", "info"],
    error: ["El pago no se completó. Podés intentarlo de nuevo desde Mis partidos.", "error"]
  };
  const [text, type] = messages[paymentReturn] || messages.error;
  setTimeout(() => showGlobalMessage(text, type), 1200);
  // El aviso de Mercado Pago puede llegar unos segundos después de la vuelta: volvemos a consultar.
  if (paymentReturn === "ok" || paymentReturn === "pendiente") {
    [4000, 10000, 20000].forEach((ms) => setTimeout(() => hydratePayButtons(document), ms));
  }
}

let sharedMatchId = (() => {
  try {
    return new URLSearchParams(window.location.search).get("partido");
  } catch {
    return null;
  }
})();

const openSharedMatchIfAny = () => {
  if (!sharedMatchId) return;
  const id = sharedMatchId;
  if (!cachedAvailableMatches.some((m) => m.id === id)) return;
  sharedMatchId = null;
  // Sacar ?partido= de la barra para que no se reabra al recargar.
  try {
    window.history.replaceState(null, "", window.location.pathname + window.location.hash);
  } catch {}
  goToMatch(id);
};

// Lleva al partido elegido dentro de la lista completa y lo resalta.
const goToMatch = (matchId) => {
  navigateTo("partidos");
  // Esperar al hashchange (que vuelve la pagina arriba) antes de bajar hasta el partido.
  setTimeout(() => {
    const card = dom.availableMatches?.querySelector(`.match-card[data-match-id="${CSS.escape(matchId)}"]`);
    if (!card) return;
    card.scrollIntoView({ behavior: "smooth", block: "start" });
    card.classList.add("match-card-highlight");
    setTimeout(() => card.classList.remove("match-card-highlight"), 2400);
  }, 80);
};

const renderQuickMatches = () => {
  const list = byId("quick-matches-list");
  if (!list) return;
  const upcoming = cachedAvailableMatches.slice(0, 3);
  if (!upcoming.length) {
    list.innerHTML = `
      <div class="quick-matches-empty">
        <p>No hay partidos con lugar ahora.</p>
        <a href="#crear" class="quick-matches-all">Armá uno vos →</a>
      </div>`;
    return;
  }
  list.innerHTML = upcoming.map((m) => renderQuickMatchItem(m)).join("");
  list.querySelectorAll(".quick-match").forEach((btn) => {
    btn.addEventListener("click", () => goToMatch(btn.dataset.matchId));
  });
};

// Sin cuenta: mostrar que hay partidos de verdad antes de pedir el registro.
const loadPublicMatches = async () => {
  const list = byId("public-matches");
  if (!list) return;
  try {
    const { matches = [] } = await callApiWithRetry("/partidos/public", { authRequired: false });
    if (!matches.length) {
      list.innerHTML = '<p class="quick-matches-empty">Ahora no hay partidos abiertos. Creá tu cuenta y armá el primero.</p>';
      return;
    }
    const shown = matches.slice(0, 4);
    const shared = sharedMatchId && matches.find((m) => m.id === sharedMatchId);
    if (shared && !shown.includes(shared)) shown.unshift(shared);
    list.innerHTML = shown.map((m) => renderQuickMatchItem(m, { publicView: true })).join("");
    if (shared) {
      list.querySelector(`.quick-match[data-match-id="${CSS.escape(shared.id)}"]`)?.classList.add("quick-match-shared");
    }
    list.querySelectorAll(".quick-match").forEach((btn) => {
      btn.addEventListener("click", () => {
        dom.registerForm?.scrollIntoView({ behavior: "smooth", block: "start" });
        dom.registerName?.focus({ preventScroll: true });
      });
    });
  } catch (error) {
    console.warn("No se pudieron cargar los partidos publicos:", error);
    list.innerHTML = '<p class="quick-matches-empty">Creá tu cuenta para ver los partidos con lugar.</p>';
  }
};
let availableMatchesFilters = {
  fecha: "all",
  modalidad: "all",
  cancha: "all",
  cupos: "all"
};

const filterSingleMatch = (match, filters) => {
  if (!match) return false;

  // 1. Fecha
  if (filters.fecha && filters.fecha !== "all") {
    if (!match.dateTime) return false;
    const d = new Date(match.dateTime);
    if (Number.isNaN(d.getTime())) return false;
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const matchDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const tomorrowStart = todayStart + 86400000;
    const afterTomorrowStart = todayStart + (86400000 * 2);

    if (filters.fecha === "today" && matchDay !== todayStart) return false;
    if (filters.fecha === "tomorrow" && matchDay !== tomorrowStart) return false;
    if (filters.fecha === "upcoming" && matchDay < afterTomorrowStart) return false;
  }

  // 2. Modalidad
  if (filters.modalidad && filters.modalidad !== "all") {
    if (match.modality !== filters.modalidad) return false;
  }

  // 3. Cancha
  if (filters.cancha && filters.cancha !== "all") {
    const locName = match.location?.name || "";
    if (locName !== filters.cancha) return false;
  }

  // 4. Cupos
  if (filters.cupos && filters.cupos !== "all") {
    const status = buildMatchStatus(match);
    if (filters.cupos === "team") {
      if (Boolean(match.teamB)) return false;
    } else if (filters.cupos === "individual") {
      if (status.isFull || (status.missing !== null && status.missing <= 0)) return false;
    }
  }

  return true;
};

const updateCanchaFilterOptions = (matches) => {
  if (!dom.filterCancha) return;
  const currentVal = dom.filterCancha.value;
  const uniqueCanchas = new Set();
  matches.forEach(m => {
    if (m.location?.name) uniqueCanchas.add(m.location.name);
  });
  const verifiedPitches = ["Mendoza Fútbol", "La Cantera", "Marista Camp"];
  verifiedPitches.forEach(p => uniqueCanchas.add(p));

  const sorted = Array.from(uniqueCanchas).sort();
  let html = '<option value="all">Todas las canchas</option>';
  sorted.forEach(cancha => {
    html += `<option value="${escapeHtml(cancha)}">${escapeHtml(cancha)}</option>`;
  });
  dom.filterCancha.innerHTML = html;
  if (currentVal && Array.from(dom.filterCancha.options).some(o => o.value === currentVal)) {
    dom.filterCancha.value = currentVal;
  } else {
    dom.filterCancha.value = "all";
    availableMatchesFilters.cancha = "all";
  }
};

const resetAllFilters = () => {
  availableMatchesFilters = {
    fecha: "all",
    modalidad: "all",
    cancha: "all",
    cupos: "all"
  };
  if (dom.filterFecha) dom.filterFecha.value = "all";
  if (dom.filterModalidad) dom.filterModalidad.value = "all";
  if (dom.filterCancha) dom.filterCancha.value = "all";
  if (dom.filterCupos) dom.filterCupos.value = "all";
  renderAvailableMatchesList();
};

const setupPartidosViewSwitch = () => {
  const btnDisp = dom.tabBtnDisponibles;
  const btnMis = dom.tabBtnMisPartidos;
  const panelDisp = dom.panelDisponibles;
  const panelMis = dom.panelMisPartidos;

  if (!btnDisp || !btnMis || !panelDisp || !panelMis) return;

  const switchTo = (view) => {
    const isDisp = view === "disponibles";
    btnDisp.classList.toggle("active", isDisp);
    btnDisp.setAttribute("aria-selected", isDisp ? "true" : "false");
    btnMis.classList.toggle("active", !isDisp);
    btnMis.setAttribute("aria-selected", !isDisp ? "true" : "false");

    panelDisp.classList.toggle("active-view", isDisp);
    panelMis.classList.toggle("active-view", !isDisp);
  };

  btnDisp.addEventListener("click", () => switchTo("disponibles"));
  btnMis.addEventListener("click", () => switchTo("mis-partidos"));

  const hash = window.location.hash;
  if (hash === "#partidos-mis-partidos" || hash === "#mis-partidos") {
    switchTo("mis-partidos");
  }
};

const setupPartidosFilters = () => {
  const updateFilter = () => {
    availableMatchesFilters = {
      fecha: dom.filterFecha?.value || "all",
      modalidad: dom.filterModalidad?.value || "all",
      cancha: dom.filterCancha?.value || "all",
      cupos: dom.filterCupos?.value || "all"
    };
    renderAvailableMatchesList();
  };

  [dom.filterFecha, dom.filterModalidad, dom.filterCancha, dom.filterCupos].forEach((sel) => {
    sel?.addEventListener("change", updateFilter);
  });

  dom.btnClearFilters?.addEventListener("click", resetAllFilters);
};

const renderAvailableMatchesList = async () => {
  const list = dom.availableMatches;
  if (!list) return;

  if (!cachedAvailableMatches.length) {
    list.innerHTML = `
      <div class="empty-state-card">
        <div class="empty-icon">⚽</div>
        <h4>No hay partidos abiertos en este momento</h4>
        <p>Sé el primero en organizar un encuentro en Mendoza e invitar a otros equipos y jugadores.</p>
        <a href="#crear" data-nav="crear" class="btn btn-primary">Organizar un partido</a>
      </div>`;
    return;
  }

  const filtered = cachedAvailableMatches.filter(m => filterSingleMatch(m, availableMatchesFilters));

  if (!filtered.length) {
    list.innerHTML = `
      <div class="empty-state-card">
        <div class="empty-icon">🔎</div>
        <h4>Ningún partido coincide con los filtros aplicados</h4>
        <p>Probá cambiando la fecha, modalidad o cancha seleccionada para ver más opciones disponibles.</p>
        <button type="button" class="btn btn-secondary btn-clear-filters-action">Restablecer filtros</button>
      </div>`;
    const clearBtn = list.querySelector(".btn-clear-filters-action");
    if (clearBtn) {
      clearBtn.addEventListener("click", resetAllFilters);
    }
    return;
  }

  await ensureUserTeams();
  let eligible = userTeamsCache.filter((team) => doesTeamIncludeUser(team));
  if (!eligible.length) {
    eligible = userTeamsCache;
  }
  const hasTeams = eligible.length > 0;
  const options = eligible.map((team) => `<option value="${team.id}">${escapeHtml(team.name)}</option>`).join("");

  list.innerHTML = filtered.map((match) => {
    const status = buildMatchStatus(match);
    const dateInfo = formatMatchDateTimeDisplay(match.dateTime);
    const isOpenMatch = match.matchType === "open";
    const canJoinAsTeam = !match.teamB && !isOpenMatch;
    const missingCount = status.missing !== null ? Math.max(status.missing, 0) : 0;
    const capacityVal = status.capacity || (match.modality === "Futbol 7" ? 14 : 10);
    const percentFilled = Math.min(100, Math.round(((status.confirmedPlayers || 0) / capacityVal) * 100));
    const canJoinAsIndividual = !status.isFull && missingCount > 0;

    // 1. Modality & Status Tag
    const modalityLabel = match.modality || "Fútbol";
    let statusPill = "";
    if (isOpenMatch && canJoinAsIndividual) {
      statusPill = `<span class="match-badge badge-libres">🙋 Faltan ${missingCount}</span>`;
    } else if (canJoinAsTeam) {
      statusPill = '<span class="match-badge badge-seeking">⚡ Busca rival</span>';
    } else if (canJoinAsIndividual) {
      statusPill = `<span class="match-badge badge-libres">👥 Faltan ${missingCount} libres</span>`;
    } else {
      statusPill = '<span class="match-badge badge-full">🔒 Cupo completo</span>';
    }

    // 2. Date & Time
    const relativeBadge = dateInfo.isToday 
      ? '<span class="badge-relative badge-today">Hoy</span>' 
      : (dateInfo.isTomorrow ? '<span class="badge-relative badge-tomorrow">Mañana</span>' : "");

    // 3. Pitch / Location
    const pitchName = match.location?.name;
    const locationHtml = pitchName
      ? `<div class="match-meta-item"><span class="meta-icon">📍</span><span class="meta-text"><strong>${escapeHtml(pitchName)}</strong></span></div>`
      : `<div class="match-meta-item meta-pending"><span class="meta-icon">📍</span><span class="meta-text">Cancha a coordinar</span></div>`;

    // 4. Price (strictly if present and reliable)
    let priceHtml = "";
    const rawPrice = match.perPlayerCost || match.location?.price || match.price;
    if (rawPrice && !Number.isNaN(Number(rawPrice)) && Number(rawPrice) > 0) {
      priceHtml = `
        <div class="match-price-badge" title="Lo que paga cada jugador">
          <span class="price-icon">💵</span>
          <span class="price-amount">${formatPesos(rawPrice)}</span>
          <span class="price-note">por jugador</span>
        </div>`;
    }

    // 5. Teams Versus Box
    const teamAName = match.teamA?.name || "Equipo A";
    const teamACaptain = match.teamA?.captainName || "Capitán";
    const teamBHtml = match.teamB
      ? `
        <div class="versus-team team-b confirmed">
          <span class="team-sub">Rival confirmado</span>
          <strong class="team-title">${escapeHtml(match.teamB.name || "Equipo B")}</strong>
          <span class="team-captain">Cap: ${escapeHtml(match.teamB.captainName || "-")}</span>
        </div>`
      : `
        <div class="versus-team team-b seeking">
          <span class="team-sub">Vacante abierta</span>
          <strong class="team-title seeking-title">Buscando rival</strong>
          <span class="team-hint">¡Inscribí a tu equipo!</span>
        </div>`;

    // 6. Capacity
    const capacityText = `Cupos: ${status.confirmedPlayers}/${capacityVal}${missingCount > 0 ? ` (faltan ${missingCount})` : " (completo)"}`;

    // 7. Join Actions: Team vs Individual
    const teamControls = canJoinAsTeam
      ? `
        <div class="join-box join-team-box">
          <div class="join-box-header">
            <span class="box-icon">⚔️</span>
            <div>
              <strong>Inscribir a mi equipo como rival</strong>
              <p>Ocupá la vacante de Equipo B con tu escuadra</p>
            </div>
          </div>
          ${hasTeams ? `
            <div class="join-team-action-row">
              <select class="join-team-select" aria-label="Elegir equipo para inscribir">
                <option value="">Elegí uno de tus equipos</option>
                ${options}
              </select>
              <button type="button" class="btn btn-primary btn-unirse">Sumar mi equipo</button>
            </div>
          ` : ""}
        </div>`
      : "";
    // Sin equipo no tiene sentido mostrar el bloque entero: una linea alcanza.
    const teamHint = canJoinAsTeam && !hasTeams
      ? '<p class="join-team-hint">¿Tenés equipo? <a href="#equipos">Armalo</a> y desafialos como rival.</p>'
      : "";

    const ageHint = typeof currentUserAge === "number" ? `Tu edad registrada: ${currentUserAge} años` : "";
    const individualControls = canJoinAsIndividual
      ? `
      <div class="join-box join-solo-box">
        <div class="join-box-header">
          <span class="box-icon">🏃</span>
          <div>
            <strong>Jugar como jugador libre</strong>
            <p>Te sumás solo, sin equipo</p>
          </div>
        </div>
        <div class="individual-join-row">
          <input type="text" class="individual-note" maxlength="140" placeholder="Mensaje opcional (ej: juego de arquero)" aria-label="Mensaje para el capitán (opcional)" />
          <button type="button" class="btn btn-primary btn-individual">Quiero jugar</button>
        </div>
        <div class="individual-join-footer">
          ${ageHint ? `<span class="user-age-hint">${ageHint}</span>` : ""}
          <p class="pending-disclaimer">El capitán confirma tu lugar y te avisamos.</p>
        </div>
      </div>`
      : (canJoinAsTeam ? "" : `
      <div class="join-box join-solo-box join-box-full">
        <div class="join-box-header">
          <span class="box-icon">🔒</span>
          <div>
            <strong>Cupos individuales completos</strong>
            <p>Este partido ya completó todas sus vacantes de jugadores libres.</p>
          </div>
        </div>
      </div>`);

    return `
      <div class="match-card" data-match-id="${match.id}">
        <div class="match-card-top">
          <div class="match-modality-badge">
            <span class="modality-icon">⚽</span>
            <span class="modality-title">${escapeHtml(modalityLabel)}</span>
          </div>
          ${statusPill}
        </div>

        <div class="match-card-meta">
          <div class="match-date-row">
            <span class="date-icon">📅</span>
            <span class="date-text">${dateInfo.formatted}</span>
            ${relativeBadge}
          </div>
          ${locationHtml}
          ${priceHtml}
        </div>

        ${isOpenMatch ? `
        <div class="match-open-organizer">
          <span class="team-sub">Partido abierto</span>
          <strong>Organiza ${escapeHtml(teamACaptain)}</strong>
          <span class="team-hint">Se arman los equipos en la cancha</span>
        </div>` : `
        <div class="match-teams-versus">
          <div class="versus-team team-a">
            <span class="team-sub">Organizador</span>
            <strong class="team-title">${escapeHtml(teamAName)}</strong>
            <span class="team-captain">Cap: ${escapeHtml(teamACaptain)}</span>
          </div>
          <div class="versus-pill">VS</div>
          ${teamBHtml}
        </div>`}

        <div class="match-capacity-bar">
          <div class="capacity-labels">
            <span class="capacity-label-text">${capacityText}</span>
            <span class="capacity-percent">${percentFilled}%</span>
          </div>
          <div class="capacity-track">
            <div class="capacity-fill" style="width: ${percentFilled}%;"></div>
          </div>
        </div>

        <div class="match-join-options">
          ${hasTeams ? teamControls + individualControls : individualControls + teamHint}
        </div>
        ${renderShareButton(match)}
      </div>`;
  }).join("");

  list.querySelectorAll(".match-card").forEach((card) => {
    const button = card.querySelector(".btn-unirse");
    const matchId = card.getAttribute("data-match-id");
    if (button) {
      button.addEventListener("click", async () => {
        const select = card.querySelector(".join-team-select");
        const teamId = select?.value;
        button.disabled = true;
        try {
          await handleJoinMatch(matchId, teamId);
        } finally {
          button.disabled = false;
        }
      });
    }
    const individualButton = card.querySelector(".btn-individual");
    if (individualButton) {
      individualButton.addEventListener("click", async () => {
        const noteInput = card.querySelector(".individual-note");
        const note = noteInput?.value || "";
        individualButton.disabled = true;
        try {
          await handleIndividualJoinRequest(matchId, note);
          if (noteInput) noteInput.value = "";
        } finally {
          individualButton.disabled = false;
        }
      });
    }
  });
};

const subscribeAvailableMatches = () => {
  const list = dom.availableMatches;
  if (!list || !db || !currentUserId) return;
  list.innerHTML = `
    <div class="match-loading-state">
      <div class="loading-spinner"></div>
      <p>Buscando partidos disponibles en Mendoza...</p>
    </div>`;
  if (unsubscribeAvailableMatches) {
    try {
      unsubscribeAvailableMatches();
    } catch {}
    realtimeUnsubs.delete(unsubscribeAvailableMatches);
    unsubscribeAvailableMatches = null;
  }
  unsubscribeAvailableMatches = onSnapshot(
    query(
      collection(db, "matches"),
      where("status", "==", "open"),
      where("dateTime", ">=", localDateTimeString())
    ),
    async (snapshot) => {
      const matches = [];
      snapshot.forEach((docSnap) => {
        const match = { id: docSnap.id, ...docSnap.data() };
        if (isMatchExpired(match)) return;
        const status = buildMatchStatus(match);
        if (status.isUnavailable) return;
        if (isUserAlreadyInMatch(match)) return;
        matches.push(match);
      });
      matches.sort((a, b) => {
        const da = a.dateTime ? new Date(a.dateTime).getTime() : Number.MAX_SAFE_INTEGER;
        const dbv = b.dateTime ? new Date(b.dateTime).getTime() : Number.MAX_SAFE_INTEGER;
        return da - dbv;
      });

      // 1. Guardar en memoria para que los filtros funcionen
      cachedAvailableMatches = matches;
      renderQuickMatches();

      // 2. Actualizar badge numérico en la pestaña
      if (dom.badgeDisponiblesCount) {
        dom.badgeDisponiblesCount.textContent = matches.length;
        dom.badgeDisponiblesCount.classList.toggle("hidden", matches.length === 0);
      }

      if (isAdminUser) {
        list.innerHTML = '<p class="info-message">Modo admin: vista de union deshabilitada (solo lectura).</p>';
        return;
      }

      // 3. Poblar canchas dinámicamente y renderizar tarjetas modernas
      updateCanchaFilterOptions(matches);
      await renderAvailableMatchesList();
      openSharedMatchIfAny();
    },
    (error) => {
      console.error("Error al obtener partidos disponibles:", error);
      list.innerHTML = `
        <div class="empty-state-card error-state">
          <div class="empty-icon">⚠️</div>
          <h4>No se pudieron cargar los partidos</h4>
          <p>Ocurrió un error al consultar los encuentros en tiempo real.</p>
          <button type="button" class="btn btn-secondary btn-retry-matches">Reintentar</button>
        </div>`;
      const retryBtn = list.querySelector(".btn-retry-matches");
      if (retryBtn) {
        retryBtn.addEventListener("click", subscribeAvailableMatches);
      }
    }
  );
  realtimeUnsubs.add(unsubscribeAvailableMatches);
};
const subscribeUserMatches = () => {
  const list = dom.userMatches;
  const adminContainer = dom.adminMatches;
  if (!list || !db || !currentUserId) return;
  list.innerHTML = "<p>Cargando tus partidos...</p>";
  if (adminContainer) {
    adminContainer.innerHTML = "<p>Cargando tus partidos organizados...</p>";
  }
  if (unsubscribeUserMatches) {
    try {
      unsubscribeUserMatches();
    } catch {}
    realtimeUnsubs.delete(unsubscribeUserMatches);
    unsubscribeUserMatches = null;
  }
  if (unsubscribeUserPendingRequests) {
    try {
      unsubscribeUserPendingRequests();
    } catch {}
    realtimeUnsubs.delete(unsubscribeUserPendingRequests);
    unsubscribeUserPendingRequests = null;
  }

  let confirmedMatches = [];
  let pendingRequests = [];

  const renderStatusBlock = (status) => {
    if (!status) return "";
    const parts = [];
    if (typeof status.confirmedPlayers === "number") {
      const missingText = typeof status.missing === "number" && status.missing > 0 ? ` (faltan ${status.missing})` : "";
      parts.push(
        `<p class="form-hint">Cupos confirmados: ${status.confirmedPlayers}/${status.capacity ?? "-"}${missingText}</p>`
      );
    }
    if (status.isCancelled) {
      parts.push('<p class="status-pending">Partido cancelado.</p>');
    } else if (status.isCompleted) {
      parts.push('<p class="status-confirmed">Partido finalizado.</p>');
    } else if (status.isFull) {
      parts.push('<p class="status-confirmed">Cupos completos.</p>');
    }
    return parts.join("");
  };

  const renderIndividuals = (match, includePhones = false) => {
    const players = Array.isArray(match.individualPlayers) ? match.individualPlayers : [];
    if (!players.length) return "";
    const items = players
      .map((p) => {
        const ageLabel = typeof p.age === "number" ? ` (${p.age} años)` : "";
        const phone = includePhones ? extractPhoneFromRecord(p) : "";
        const phoneLabel = includePhones ? ` - ${phone ? formatPhoneLink(phone) : "Sin teléfono"}` : "";
        return `${playerLink(p.userId, p.name || "Jugador")}${ageLabel}${phoneLabel}`;
      })
      .join(", ");
    return `<p>Individuales confirmados: ${items}</p>`;
  };

  const renderUserCard = (match) => {
    if (match.isPendingRequest) {
      const dateInfo = formatMatchDateTimeDisplay(match.dateTime);
      const loc = match.location?.name
        ? `<div class="match-meta-item"><span class="meta-icon">📍</span><span class="meta-text"><strong>${escapeHtml(match.location.name)}</strong></span></div>`
        : "";
      return `
        <div class="match-card user-match" data-match-id="${match.id}">
          <div class="match-card-top">
            <div class="match-modality-badge">
              <span class="modality-icon">⚽</span>
              <span class="modality-title">${escapeHtml(match.modality || "Fútbol")}</span>
            </div>
            <span class="match-badge badge-seeking">⏳ Postulación pendiente</span>
          </div>
          <div class="match-card-meta">
            <div class="match-date-row">
              <span class="date-icon">📅</span>
              <span class="date-text">${dateInfo.formatted}</span>
            </div>
            ${loc}
          </div>
          <p>Equipo anfitrión: <strong>${escapeHtml(match.teamA?.name || "Equipo A")}</strong></p>
          ${match.requestMessage ? `<p class="form-hint">Tu mensaje enviado: "${escapeHtml(match.requestMessage)}"</p>` : ""}
          <div class="join-notice-box">
            <p>ℹ️ Tu solicitud está en revisión por el capitán del partido. No estás confirmado hasta que sea aprobada.</p>
            <button type="button" class="btn-danger btn-danger-outline btn-leave-match" data-match-id="${escapeHtml(match.id)}" data-kind="request">Cancelar solicitud</button>
          </div>
        </div>`;
    }

    const status = buildMatchStatus(match);
    const dateInfo = formatMatchDateTimeDisplay(match.dateTime);
    const dateLabel = dateInfo.formatted;
    const teamB = match.teamB
      ? `<span class="status-confirmed">${escapeHtml(match.teamB.name || "Equipo B")} (Capitán: ${escapeHtml(match.teamB.captainName || "-")})</span>`
      : '<span class="status-pending">Buscando Equipo B...</span>';

    let roleTag = "";
    if (match.isCaptainA) {
      roleTag = '<span class="user-role-badge role-captain">👑 Organizador</span>';
    } else if (match.isCaptainB) {
      roleTag = '<span class="user-role-badge role-captain">⚔️ Capitán Rival</span>';
    } else if (match.isTeamA) {
      roleTag = `<span class="user-role-badge">⚽ Jugador de ${escapeHtml(match.teamA?.name || "Equipo A")}</span>`;
    } else if (match.isTeamB) {
      roleTag = `<span class="user-role-badge">⚽ Jugador de ${escapeHtml(match.teamB?.name || "Equipo B")}</span>`;
    } else if (match.isIndividualPlayer) {
      roleTag = '<span class="user-role-badge">🏃 Jugador libre confirmado</span>';
    }

    const loc = match.location?.name
      ? `<p>Cancha: <strong>${escapeHtml(match.location.name)}</strong></p>`
      : "";

    return `
      <div class="match-card user-match" data-match-id="${match.id}">
        <div class="match-card-top">
          <div class="match-modality-badge">
            <span class="modality-icon">⚽</span>
            <span class="modality-title">${escapeHtml(match.modality || "Sin modalidad")}</span>
          </div>
          ${roleTag}
        </div>
        <p>Fecha: <strong>${dateLabel}</strong></p>
        ${loc}
        <p>Equipo A: ${escapeHtml(match.teamA?.name || "Equipo A")} (Capitán: ${escapeHtml(match.teamA?.captainName || "-")})</p>
        <p>Equipo B: ${teamB}</p>
        ${renderIndividuals(match)}
        ${renderStatusBlock(status)}
        ${(() => {
          // Lugar para "Pagar mi lugar": lo completa hydratePayButtons si el cobro online está activo.
          const counts = match.isIndividualPlayer || match.isCaptainA || match.isCaptainB
            || [match.teamA, match.teamB].some((t) => Array.isArray(t?.confirmedIds) && t.confirmedIds.includes(currentUserId));
          return counts && !status.isCancelled && Number(match.perPlayerCost) > 0
            ? `<div class="pay-slot" data-match-id="${escapeHtml(match.id)}" data-amount="${Number(match.perPlayerCost)}"></div>`
            : "";
        })()}
        ${
          !status.isCancelled && !status.isCompleted && !status.isFull ? renderShareButton(match) : ""
        }
        ${
          match.isCaptainA && !status.isCancelled && !status.isCompleted
            ? `<button type="button" class="btn-danger btn-danger-outline btn-cancel-match" data-match-id="${escapeHtml(match.id)}">Cancelar partido</button>`
            : ""
        }
        ${(() => {
          if (match.isCaptainA || status.isCancelled || status.isCompleted) return "";
          const confirmedTeammate = [match.teamA, match.teamB].some(
            (t) => Array.isArray(t?.confirmedIds) && t.confirmedIds.includes(currentUserId)
          );
          if (match.isCaptainB) {
            return `<button type="button" class="btn-danger btn-danger-outline btn-leave-match" data-match-id="${escapeHtml(match.id)}" data-kind="team">Bajar a mi equipo</button>`;
          }
          if (match.isIndividualPlayer || confirmedTeammate) {
            return `<button type="button" class="btn-danger btn-danger-outline btn-leave-match" data-match-id="${escapeHtml(match.id)}" data-kind="player">Bajarme del partido</button>`;
          }
          return "";
        })()}
      </div>`;
  };

  const renderAdminCard = (match) => {
    const status = buildMatchStatus(match);
    const dateLabel = status.hasValidDate ? status.date.toLocaleString() : "Fecha a confirmar";
    const teamAPhone = extractPhoneFromRecord(match.teamA);
    const teamBPhone = extractPhoneFromRecord(match.teamB);
    const teamBLabel = match.teamB
      ? `${escapeHtml(match.teamB.name)} (Capitan: ${escapeHtml(match.teamB.captainName || "-")})`
      : "Buscando Equipo B...";
    const teamBPhoneText = match.teamB ? ` | Tel: ${formatPhoneLink(teamBPhone)}` : "";
    return `
      <div class="match-card user-match">
        <h4>Organizas: ${escapeHtml(match.teamA?.name || "Tu partido")}</h4>
        <p>Fecha: <strong>${dateLabel}</strong></p>
        <p>Equipo A: ${escapeHtml(match.teamA?.name || "Equipo A")} (Capitan: ${escapeHtml(match.teamA?.captainName || "-")}) | Tel: ${formatPhoneLink(teamAPhone)}</p>
        <p>Equipo B: ${match.teamB ? `<span class="status-confirmed">${teamBLabel}</span>` : '<span class="status-pending">Buscando Equipo B...</span>'}${teamBPhoneText}</p>
        ${renderIndividuals(match, true)}
        ${renderStatusBlock(status)}
      </div>`;
  };

  const updateView = () => {
    const myTeamIds = new Set((userTeamsCache || []).map((t) => t.id));
    const confirmedMap = new Map();

    confirmedMatches.forEach((match) => {
      if (isMatchExpired(match)) return;
      const isCaptainA = Boolean(match.teamA && match.teamA.captainId === currentUserId);
      const isCaptainB = Boolean(match.teamB && match.teamB.captainId === currentUserId);
      const isTeamA = Boolean(
        match.teamA && (
          myTeamIds.has(match.teamA.id) ||
          (Array.isArray(match.teamA.memberIds) && match.teamA.memberIds.includes(currentUserId)) ||
          (Array.isArray(match.teamA.members) && match.teamA.members.includes(currentUserId))
        )
      );
      const isTeamB = Boolean(
        match.teamB && (
          myTeamIds.has(match.teamB.id) ||
          (Array.isArray(match.teamB.memberIds) && match.teamB.memberIds.includes(currentUserId)) ||
          (Array.isArray(match.teamB.members) && match.teamB.members.includes(currentUserId))
        )
      );
      const isIndividualPlayer = Array.isArray(match.individualPlayers) &&
        match.individualPlayers.some(
          (p) => p?.userId === currentUserId || p?.uid === currentUserId || p?.id === currentUserId
        );
      const isAlreadyIn = isUserAlreadyInMatch(match);

      if (isCaptainA || isCaptainB || isTeamA || isTeamB || isIndividualPlayer || isAlreadyIn) {
        confirmedMap.set(match.id, {
          ...match,
          isCaptainA,
          isCaptainB,
          isTeamA,
          isTeamB,
          isIndividualPlayer,
          isPendingRequest: false
        });
      }
    });

    const pendingItems = [];
    pendingRequests.forEach((req) => {
      if (req.status !== "pending") return;
      if (req.requesterId && req.requesterId !== currentUserId) return;
      if (req.matchId && confirmedMap.has(req.matchId)) return;
      pendingItems.push({
        id: `pending_${req.id}`,
        isPendingRequest: true,
        requestId: req.id,
        matchId: req.matchId,
        modality: req.modality || "Fútbol",
        dateTime: req.matchDateTime || null,
        location: req.locationName ? { name: req.locationName } : null,
        teamA: { name: req.teamAName || "Equipo A", captainName: req.captainName || "-" },
        teamB: null,
        status: "pending_approval",
        requestMessage: req.message || ""
      });
    });

    const allItems = [...confirmedMap.values(), ...pendingItems];
    allItems.sort((a, b) => {
      const da = a.dateTime ? new Date(a.dateTime).getTime() : Number.MAX_SAFE_INTEGER;
      const dbv = b.dateTime ? new Date(b.dateTime).getTime() : Number.MAX_SAFE_INTEGER;
      return da - dbv;
    });

    if (dom.badgeMisCount) {
      dom.badgeMisCount.textContent = allItems.length;
      dom.badgeMisCount.classList.toggle("hidden", allItems.length === 0);
    }

    if (!allItems.length) {
      list.innerHTML = `
        <div class="empty-state-card">
          <div class="empty-icon">📋</div>
          <h4>Aún no participás en ningún partido</h4>
          <p>Cuando organices un encuentro con tu equipo o te sumes a una vacante, vas a poder seguir las confirmaciones acá.</p>
          <button type="button" class="btn btn-secondary btn-switch-to-available">Explorar partidos disponibles</button>
        </div>`;
      const switchBtn = list.querySelector(".btn-switch-to-available");
      if (switchBtn && dom.tabBtnDisponibles) {
        switchBtn.addEventListener("click", () => dom.tabBtnDisponibles.click());
      }
      if (adminContainer) {
        adminContainer.innerHTML = isAdminUser
          ? '<p class="info-message">No tienes partidos organizados.</p>'
          : '<p class="info-message">Accede con el correo autorizado para ver el panel de administrador.</p>';
      }
      return;
    }

    list.innerHTML = allItems.map((item) => renderUserCard(item)).join("");
    hydratePayButtons(list);

    if (adminContainer) {
      if (!isAdminUser) {
        adminContainer.innerHTML =
          '<p class="info-message">Accede con el correo autorizado para ver el panel de administrador.</p>';
      } else {
        const organized = Array.from(confirmedMap.values()).filter((m) => m.isCaptainA);
        adminContainer.innerHTML = organized.length
          ? organized.map((m) => renderAdminCard(m)).join("")
          : '<p class="info-message">No tienes partidos organizados.</p>';
      }
    }
  };

  ensureUserTeams().then(() => {
    updateView();
  });

  unsubscribeUserMatches = onSnapshot(
    query(
      collection(db, "matches"),
      where("status", "in", ["open", "full", "cancelled"]),
      where("dateTime", ">=", `${localDateTimeString().slice(0, 10)}T00:00`)
    ),
    (snapshot) => {
      confirmedMatches = [];
      snapshot.forEach((docSnap) => {
        confirmedMatches.push({ id: docSnap.id, ...docSnap.data() });
      });
      updateView();
    },
    (error) => {
      console.error("Error al cargar mis partidos:", error);
      list.innerHTML = '<p class="error-message">No se pudieron cargar tus partidos.</p>';
      if (adminContainer) {
        adminContainer.innerHTML =
          '<p class="error-message">No se pudieron cargar tus partidos organizados.</p>';
      }
    }
  );
  realtimeUnsubs.add(unsubscribeUserMatches);

  try {
    const pendingQuery = query(
      collection(db, "individualRequests"),
      where("requesterId", "==", currentUserId),
      where("status", "==", "pending")
    );
    unsubscribeUserPendingRequests = onSnapshot(
      pendingQuery,
      (snapshot) => {
        pendingRequests = [];
        snapshot.forEach((docSnap) => {
          pendingRequests.push({ id: docSnap.id, ...docSnap.data() });
        });
        updateView();
      },
      (error) => {
        console.warn("No se pudieron cargar solicitudes individuales pendientes del usuario:", error);
      }
    );
    realtimeUnsubs.add(unsubscribeUserPendingRequests);
  } catch (err) {
    console.warn("Error al inicializar suscripcion a solicitudes pendientes:", err);
  }
};

const subscribeAdminMatches = () => {
  const container = dom.adminMatches;
  if (!container || !db || !isAdminUser) return;
  container.innerHTML = "<p>Cargando partidos (vista admin)...</p>";
  if (unsubscribeAdminMatches) {
    try {
      unsubscribeAdminMatches();
    } catch {}
    realtimeUnsubs.delete(unsubscribeAdminMatches);
    unsubscribeAdminMatches = null;
  }
  unsubscribeAdminMatches = onSnapshot(
    collection(db, "matches"),
    async (snapshot) => {
      const matches = [];
      snapshot.forEach((docSnap) => {
        const data = docSnap.data();
        if (!isMatchExpired(data)) matches.push({ id: docSnap.id, ...data });
      });
      if (!matches.length) {
        container.innerHTML = '<p class="info-message">No hay partidos creados.</p>';
        return;
      }
      const teamIds = [];
      matches.forEach((match) => {
        const idA = getTeamId(match.teamA);
        const idB = getTeamId(match.teamB);
        if (idA) teamIds.push(idA);
        if (idB) teamIds.push(idB);
      });
      await ensureTeamDetails(teamIds);
      const buildPlayersList = (label, players) => {
        if (!Array.isArray(players) || !players.length) return "";
        const items = players
          .map((p) => {
            const phone = extractPhoneFromRecord(p);
            const age = typeof p.age === "number" ? ` (${p.age} a\u00f1os)` : "";
            const name = p.name || (p.id ? `Jugador ${p.id}` : "Jugador");
            return `<li>${name}${age} - ${phone ? formatPhoneLink(phone) : "Sin tel"}</li>`;
          })
          .join("");
        return `<p>${label} (${players.length}):</p><ul class="jugadores-list">${items}</ul>`;
      };
      container.innerHTML = matches
        .map((match) => {
          const status = buildMatchStatus(match);
          const dateLabel = status.hasValidDate ? status.date.toLocaleString() : "Fecha a confirmar";
          const teamAId = getTeamId(match.teamA);
          const teamBId = getTeamId(match.teamB);
          const teamADetails = teamAId ? teamDetailsCache.get(teamAId) || {} : {};
          const teamBDetails = teamBId ? teamDetailsCache.get(teamBId) || {} : {};
          const teamAPlayers = extractPlayersFromTeam(match.teamA, teamADetails);
          const teamBPlayers = extractPlayersFromTeam(match.teamB, teamBDetails);
          const teamACount = computeTeamSize(
            match.teamA,
            teamADetails,
            teamAPlayers.length || (teamADetails.memberNames?.length || 0)
          );
          const teamBCount = computeTeamSize(
            match.teamB,
            teamBDetails,
            teamBPlayers.length || (teamBDetails.memberNames?.length || 0)
          );
          const teamAPhoneRaw =
            extractPhoneFromRecord(match.teamA) ||
            teamADetails.captainPhone ||
            (teamADetails.memberPhones?.[0] || "");
          const teamBPhoneRaw =
            (match.teamB && extractPhoneFromRecord(match.teamB)) ||
            teamBDetails.captainPhone ||
            (teamBDetails.memberPhones?.[0] || "");
          const teamAPhone = formatPhoneLink(teamAPhoneRaw);
          const teamBPhone = teamBPhoneRaw ? formatPhoneLink(teamBPhoneRaw) : "";
          const teamBLabel = match.teamB
            ? `${escapeHtml(match.teamB.name)} (Capitan: ${escapeHtml(match.teamB.captainName || "-")})`
            : "Buscando Equipo B...";
          const individuals = buildPlayersList("Individuales", match.individualPlayers);
          const teamAList = buildPlayersList("Equipo A", teamAPlayers.length ? teamAPlayers : (teamADetails.memberNames || []).map((name, idx) => ({ name, phone: (teamADetails.memberPhones || [])[idx] || "" })));
          const teamBList = buildPlayersList("Equipo B", teamBPlayers.length ? teamBPlayers : (teamBDetails.memberNames || []).map((name, idx) => ({ name, phone: (teamBDetails.memberPhones || [])[idx] || "" })));
          const statusBlock = `
            <p class="form-hint">Cupos confirmados: ${status.confirmedPlayers}/${status.capacity ?? "-"} ${typeof status.missing === "number" && status.missing > 0 ? `(faltan ${status.missing})` : "(completo)"}</p>
            ${
              status.isCancelled
                ? '<p class="status-pending">Partido cancelado.</p>'
                : ""
            }
            ${
              status.isCompleted
                ? '<p class="status-confirmed">Partido finalizado.</p>'
                : status.isFull
                ? '<p class="status-confirmed">Cupos completos.</p>'
                : ""
            }
          `;
          return `
            <div class="match-card user-match admin-view">
              <h4>Partido: ${match.modality || "Sin modalidad"}</h4>
              <p>Fecha: <strong>${dateLabel}</strong></p>
              <p>Equipo A: ${escapeHtml(match.teamA?.name || teamADetails.name || "Equipo A")} (Capitan: ${escapeHtml(match.teamA?.captainName || "-")}) | Tel: ${teamAPhone}</p>
              <p>Equipo B: ${match.teamB ? `<span class="status-confirmed">${teamBLabel}</span>` : '<span class="status-pending">Buscando Equipo B...</span>'} ${teamBPhone ? `| Tel: ${teamBPhone}` : ""}</p>
              <p class="form-hint">Equipo A: ${teamACount} jugadores | Equipo B: ${teamBCount} jugadores</p>
              ${teamAList || `<p class="form-hint">Equipo A sin lista de jugadores (detectados ${teamACount}).</p>`}
              ${teamBList || `<p class="form-hint">Equipo B sin lista de jugadores (detectados ${teamBCount}).</p>`}
              ${individuals}
              ${statusBlock}
            </div>`;
        })
        .join("");
    },
    (error) => {
      console.error("Error en vista admin de partidos:", error);
      container.innerHTML = '<p class="error-message">No se pudieron cargar los partidos.</p>';
    }
  );
  realtimeUnsubs.add(unsubscribeAdminMatches);
};
const subscribeInvitations = () => {
  const list = dom.invitationsList;
  const badge = dom.notificationCount;
  if (!list || !badge || !currentUserId || !db) return;
  list.innerHTML = "<p>Cargando invitaciones...</p>";
  if (unsubscribeInvitations) {
    try {
      unsubscribeInvitations();
    } catch {}
    realtimeUnsubs.delete(unsubscribeInvitations);
    unsubscribeInvitations = null;
  }
  const invitesQuery = query(
    collection(db, "invitations"),
    where("toUserId", "==", currentUserId),
    where("status", "==", "pending")
  );
  unsubscribeInvitations = onSnapshot(
    invitesQuery,
    (snapshot) => {
      const invites = [];
      snapshot.forEach((docSnap) => invites.push({ id: docSnap.id, ...docSnap.data() }));
      badge.textContent = invites.length;
      badge.classList.toggle("hidden", invites.length === 0);
      if (!invites.length) {
        list.innerHTML = '<p class="info-message">No tienes invitaciones pendientes.</p>';
        return;
      }
      list.innerHTML = invites
        .map(
          (invite) => `
            <div class="invite-card">
              <h4>Te invitaron a ${escapeHtml(invite.teamName)}</h4>
              <p class="form-hint">Te invitó ${escapeHtml(invite.inviterName || "el capitán")}</p>
              <div class="invite-actions">
                <button class="btn-primary" data-invite="${invite.id}" data-response="accepted">Aceptar</button>
                <button class="btn-secundario" data-invite="${invite.id}" data-response="rejected">Rechazar</button>
              </div>
            </div>`
        )
        .join("");
      list.querySelectorAll(".invite-actions button").forEach((button) => {
        button.addEventListener("click", async (event) => {
          const { invite, response } = event.currentTarget.dataset;
          await respondInvitation(invite, response);
        });
      });
    },
    (error) => {
      console.error("Error al obtener invitaciones:", error);
      list.innerHTML = '<p class="error-message">No se pudieron cargar las invitaciones.</p>';
    }
  );
  realtimeUnsubs.add(unsubscribeInvitations);
};

const respondInvitation = async (inviteId, response) => {
  try {
    if (isAdminUser) {
      showGlobalMessage("Modo administrador: no puedes gestionar invitaciones como jugador.", "info");
      return;
    }
    const result = await callApiWithRetry("/equipos/invite/respond", {
      method: "POST",
      body: { inviteId, response }
    });
    showGlobalMessage(result?.mensaje || "Invitacion actualizada.", "exito");
    if (!isAdminUser) {
      await ensureUserTeams(true);
      await Promise.all([
        loadTeamsForCreation(true),
        loadUserTeamsForProfile(true)
      ]);
      subscribeAvailableMatches();
    }
  } catch (error) {
    console.error("Error al responder invitacion:", error);
    const msg = error?.data?.mensaje || error.message;
    showGlobalMessage(`Error al responder: ${msg}`, "error");
  }
};

// ==========================================================================
// SECCIÓN EQUIPOS — CONTROLADORES, MODALES Y EVENTOS (FASE 5)
// ==========================================================================

let teamsDirectoryCache = [];
let teamsFilterQuery = "";
let teamsFilterVacantes = false;
let activeTeamsTab = "explorar";
let isCreatingTeam = false;
let activeModalTeamJoin = null;
let activeModalTeamInvite = null;
let playerSearchDebounceTimer = null;
let isJoiningTeamInFlight = false;
let isInvitingPlayerInFlight = false;

const switchTeamsTab = (tabName) => {
  if (!tabName) return;
  activeTeamsTab = tabName;
  const tabs = [
    { name: "explorar", tab: dom.tabExplorarEquipos, panel: dom.panelExplorarEquipos },
    { name: "mis-equipos", tab: dom.tabMisEquipos, panel: dom.panelMisEquipos },
    { name: "solicitudes", tab: dom.tabSolicitudesEquipos, panel: dom.panelSolicitudesEquipos },
    { name: "crear", tab: dom.tabCrearEquipo, panel: dom.panelCrearEquipo }
  ];
  tabs.forEach(({ name, tab, panel }) => {
    const isActive = name === tabName;
    if (tab) {
      tab.classList.toggle("active", isActive);
      tab.setAttribute("aria-selected", isActive ? "true" : "false");
      if (isActive && typeof tab.scrollIntoView === "function") {
        try {
          tab.scrollIntoView({ behavior: "smooth", inline: "nearest", block: "nearest" });
        } catch {}
      }
    }
    if (panel) {
      panel.classList.toggle("hidden", !isActive);
    }
  });
  if (tabName === "mis-equipos" && auth?.currentUser) {
    loadUserTeamsForProfile();
  }
};

const setupTeamsViewSwitch = () => {
  [dom.tabExplorarEquipos, dom.tabMisEquipos, dom.tabSolicitudesEquipos, dom.tabCrearEquipo].forEach((btn) => {
    btn?.addEventListener("click", () => {
      const tab = btn.dataset.tab;
      if (tab) switchTeamsTab(tab);
    });
  });

  const gotoCrear = () => {
    navigateTo("equipos");
    switchTeamsTab("crear");
  };
  dom.btnHeaderCrearEquipo?.addEventListener("click", gotoCrear);
  dom.btnShortcutCrearEquipo?.addEventListener("click", gotoCrear);
  dom.btnGotoCrearEquipo?.addEventListener("click", gotoCrear);
};

const filterAndRenderTeamsDirectory = () => {
  const container = dom.teamsDirectory;
  if (!container) return;
  if (!auth?.currentUser) {
    container.innerHTML = '<p class="info-message">Inicia sesión para ver los equipos.</p>';
    return;
  }
  const myTeamIds = new Set(userTeamsCache.map((team) => team.id));

  let list = [...teamsDirectoryCache];
  if (teamsFilterQuery) {
    const q = teamsFilterQuery.toLowerCase();
    list = list.filter((t) => {
      const name = (t.name || "").toLowerCase();
      const owner = (t.ownerName || "").toLowerCase();
      const color = (t.jerseyColorText || "").toLowerCase();
      const desc = (t.description || "").toLowerCase();
      return name.includes(q) || owner.includes(q) || color.includes(q) || desc.includes(q);
    });
  }
  if (teamsFilterVacantes) {
    list = list.filter((t) => {
      const count = t.membersCount ?? (Array.isArray(t.members) ? t.members.length : 0);
      return count < 14;
    });
  }

  if (dom.badgeExplorarEquipos) {
    dom.badgeExplorarEquipos.textContent = teamsDirectoryCache.length;
  }

  if (!list.length) {
    container.innerHTML = `
      <div class="empty-state-card" style="grid-column: 1 / -1; text-align: center; padding: 2.5rem 1rem;">
        <p style="font-size: 1.1rem; color: var(--text-primary); margin-bottom: 0.5rem; font-weight: 600;">No se encontraron equipos</p>
        <p style="color: var(--text-secondary); font-size: 0.9rem;">Probá ajustando los filtros de búsqueda o creá tu propio equipo.</p>
      </div>`;
    return;
  }

  container.innerHTML = list
    .map((team) =>
      renderTeamDirectoryCard(team, {
        isOwner: team.ownerId === currentUserId,
        isMember: myTeamIds.has(team.id),
        canRequestJoin: !myTeamIds.has(team.id) && team.ownerId !== currentUserId
      })
    )
    .join("");

  container.querySelectorAll(".btn-join-team").forEach((button) => {
    button.addEventListener("click", () => {
      const { teamId, teamName } = button.dataset;
      openTeamJoinModal(teamId, teamName, button);
    });
  });
};

const setupTeamsFilters = () => {
  if (dom.teamsSearchInput) {
    dom.teamsSearchInput.addEventListener("input", () => {
      teamsFilterQuery = dom.teamsSearchInput.value.trim();
      if (dom.teamsSearchClear) {
        dom.teamsSearchClear.classList.toggle("hidden", !teamsFilterQuery);
      }
      filterAndRenderTeamsDirectory();
    });
  }

  if (dom.teamsSearchClear) {
    dom.teamsSearchClear.addEventListener("click", () => {
      if (dom.teamsSearchInput) dom.teamsSearchInput.value = "";
      teamsFilterQuery = "";
      dom.teamsSearchClear.classList.add("hidden");
      dom.teamsSearchInput?.focus();
      filterAndRenderTeamsDirectory();
    });
  }

  document.querySelectorAll(".team-chip-filter").forEach((chip) => {
    chip.addEventListener("click", () => {
      document.querySelectorAll(".team-chip-filter").forEach((c) => c.classList.remove("active"));
      chip.classList.add("active");
      const filter = chip.dataset.filter;
      teamsFilterVacantes = filter === "vacantes";
      filterAndRenderTeamsDirectory();
    });
  });
};

const renderTeamDirectoryCard = (team, options = {}) => {
  const accent = formatTeamColor(team?.jerseyColor) || "#10b981";
  const accentSoft = `${accent}33`;
  const accentMuted = `${accent}18`;
  // Todo lo que viene de usuarios se escapa antes de ir a innerHTML (evita XSS guardado).
  const shieldUrl = escapeHtml(getTeamShieldUrl(team));
  const membersCount = Number(team?.membersCount ?? (Array.isArray(team?.members) ? team.members.length : 0)) || 0;
  const description = escapeHtml(team?.description || "Sin descripción disponible.");
  const colorLabel = escapeHtml(team?.jerseyColorText || "Color no indicado");
  const owner = escapeHtml(team?.ownerName || "Capitán anónimo");
  const name = escapeHtml(team?.name || "Equipo");
  const memberNames =
    Array.isArray(team?.memberNames) && team.memberNames.length
      ? `<div class="team-member-names"><strong>Plantel:</strong> ${team.memberNames.map((n, i) => playerLink(team.members?.[i], n)).join(", ")}</div>`
      : "";
  const { canRequestJoin = false, isOwner = false, isMember = false } = options;

  let rolePill = "";
  let actionBlock = "";

  if (isOwner) {
    rolePill = '<span class="team-role-pill role-captain">👑 Sos Capitán</span>';
    actionBlock = '<p class="team-card-note">Sos el capitán de este equipo.</p>';
  } else if (isMember) {
    rolePill = '<span class="team-role-pill role-member">👤 Miembro</span>';
    actionBlock = '<p class="team-card-note">Ya formás parte de este equipo.</p>';
  } else if (canRequestJoin) {
    actionBlock = `
      <div class="team-card-actions">
        <button type="button" class="btn-primary btn-join-team" data-team-id="${team.id}" data-team-name="${name}">Pedir unirme</button>
        <p class="team-card-note">El capitán evaluará tu solicitud.</p>
      </div>`;
  }

  const shieldMarkup = shieldUrl
    ? `<img src="${shieldUrl}" alt="Escudo de ${name}" loading="lazy" />`
    : `<span class="shield-fallback" aria-hidden="true">🛡️</span>`;

  return `
    <article class="team-card" style="--team-accent: ${accent}; --team-accent-soft: ${accentSoft}; --team-accent-muted: ${accentMuted};">
      <div class="team-card-banner">
        <div class="team-card-shield-avatar">
          ${shieldMarkup}
        </div>
      </div>
      <div class="team-card-body">
        <div class="team-card-title-row">
          <h4>${name}</h4>
          ${rolePill}
        </div>
        <p>${description}</p>
        <div class="team-card-meta">
          <span class="meta-tag meta-players">👥 ${membersCount} jugadores</span>
          <span class="meta-tag meta-color">
            <span class="color-dot" style="background-color: ${accent};"></span>
            ${colorLabel}
          </span>
        </div>
        <div class="team-owner-line">
          <span>Capitán:</span> <strong>${owner}</strong>
        </div>
        ${memberNames}
        ${actionBlock}
      </div>
    </article>`;
};

const loadTeamsDirectory = async (force = false) => {
  const container = dom.teamsDirectory;
  if (!container) return;
  if (!auth?.currentUser) {
    container.innerHTML = '<p class="info-message">Inicia sesión para ver los equipos.</p>';
    return;
  }
  if (!force && teamsDirectoryCache.length) {
    filterAndRenderTeamsDirectory();
    return;
  }
  container.innerHTML = "<p class='info-message'>Cargando equipos...</p>";
  try {
    await ensureUserTeams(force);
    const response = await callApiWithRetry("/equipos?limit=60");
    teamsDirectoryCache = Array.isArray(response?.equipos) ? response.equipos : [];
    filterAndRenderTeamsDirectory();
  } catch (error) {
    console.error("Error al listar equipos:", error);
    container.innerHTML = '<p class="error-message">No se pudieron cargar los equipos.</p>';
  }
};

const loadUserTeamsForProfile = async (force = false) => {
  const profileList = dom.userTeamsList;
  const equiposList = dom.equiposMyTeamsList;
  if (!currentUserId) return;

  if (profileList) profileList.innerHTML = "<p>Cargando tus equipos...</p>";
  if (equiposList) equiposList.innerHTML = "<p class='info-message'>Cargando tus equipos...</p>";

  const teams = await ensureUserTeams(force);

  if (dom.badgeMisEquipos) {
    dom.badgeMisEquipos.textContent = teams.length;
  }

  if (!teams.length) {
    const emptyMsg = '<p class="info-message">No sos miembro de ningún equipo aún.</p>';
    if (profileList) profileList.innerHTML = emptyMsg;
    if (equiposList) {
      equiposList.innerHTML = `
        <div class="empty-state-card" style="grid-column: 1 / -1; text-align: center; padding: 2.5rem 1rem;">
          <p style="font-size: 1.1rem; color: var(--text-primary); margin-bottom: 0.5rem; font-weight: 600;">Todavía no tenés equipos</p>
          <p style="color: var(--text-secondary); font-size: 0.9rem; margin-bottom: 1.25rem;">Podés fundar tu propio equipo con escudo y colores o postularte a uno en el directorio.</p>
          <button type="button" class="btn-primary" id="btn-empty-crear-equipo">+ Crear mi primer equipo</button>
        </div>`;
      byId("btn-empty-crear-equipo")?.addEventListener("click", () => {
        switchTeamsTab("crear");
      });
    }
    return;
  }

  // Render for profile section (account)
  if (profileList) {
    profileList.innerHTML = teams
      .map((team) => {
        // shortcut: members y memberNames se agregan/quitan juntos, así que el índice coincide; si un nombre se repitiera podría correrse.
        const members = (team.memberNames || []).map((name, idx) => `<li>${playerLink(team.members?.[idx], name)}</li>`).join("");
        const shieldUrl = escapeHtml(getTeamShieldUrl(team));
        const teamName = escapeHtml(team.name || "Equipo");
        const colorLabel =
          typeof team.jerseyColorText === "string" && team.jerseyColorText.trim()
            ? `<span class="team-chip">${escapeHtml(team.jerseyColorText)}</span>`
            : "";
        return `
          <div class="equipo-card">
            <div class="equipo-card-head">
              <div class="team-avatar" style="border-color: ${formatTeamColor(team.jerseyColor)}33;">
                <img src="${shieldUrl}" alt="Escudo de ${teamName}" loading="lazy" />
              </div>
              <div>
                <h4>${teamName}</h4>
                ${colorLabel}
              </div>
            </div>
            <p class="team-members">Miembros (${team.memberNames?.length || 0}):</p>
            <ul class="jugadores-list">${members}</ul>
            <button class="btn-invitar" data-team-id="${escapeHtml(team.id)}" data-team-name="${teamName}">Invitar jugador</button>
          </div>`;
      })
      .join("");

    profileList.querySelectorAll(".btn-invitar").forEach((button) => {
      button.addEventListener("click", () => {
        openTeamInviteModal(button.dataset.teamId, button.dataset.teamName);
      });
    });
  }

  // Render for Equipos section (Mis equipos)
  if (equiposList) {
    equiposList.innerHTML = teams
      .map((team) => {
        const isOwner = team.ownerId === currentUserId;
        const accent = formatTeamColor(team.jerseyColor) || "#10b981";
        const shieldUrl = escapeHtml(getTeamShieldUrl(team));
        const teamName = escapeHtml(team.name || "Equipo");
        // shortcut: members y memberNames se agregan/quitan juntos, así que el índice coincide; si un nombre se repitiera podría correrse.
        const members = (team.memberNames || []).map((name, idx) => `<li>${playerLink(team.members?.[idx], name)}</li>`).join("");
        const roleBadge = isOwner
          ? '<span class="team-role-pill role-captain">👑 Sos Capitán</span>'
          : '<span class="team-role-pill role-member">👤 Miembro</span>';
        const captainTools = isOwner
          ? `<div class="captain-tools-bar">
               <button type="button" class="btn-invite-player" data-team-id="${escapeHtml(team.id)}" data-team-name="${teamName}">
                 + Invitar jugador
               </button>
               <button type="button" class="btn-secondary btn-edit-team" data-team-id="${escapeHtml(team.id)}">
                 🎨 Personalizar equipo
               </button>
             </div>`
          : "";

        const avatarMarkup = shieldUrl
          ? `<img src="${shieldUrl}" alt="Escudo de ${teamName}" loading="lazy" />`
          : `<span class="shield-fallback">🛡️</span>`;

        return `
          <article class="my-team-card" style="--team-accent: ${accent};">
            <div class="my-team-head">
              <div class="my-team-avatar">
                ${avatarMarkup}
              </div>
              <div class="my-team-info">
                <h4>${teamName}</h4>
                ${roleBadge}
              </div>
            </div>
            <div class="team-card-meta">
              <span class="meta-tag">
                <span class="color-dot" style="background-color: ${accent};"></span>
                ${escapeHtml(team.jerseyColorText || "Color oficial")}
              </span>
              <span class="meta-tag">👥 ${team.memberNames?.length || 1} jugadores</span>
            </div>
            <div class="my-team-roster">
              <div class="roster-label">Plantel registrado:</div>
              <ul>${members || "<li>Sin jugadores cargados</li>"}</ul>
            </div>
            ${captainTools}
            <button type="button" class="btn-danger btn-danger-outline btn-leave-team" data-team-id="${escapeHtml(team.id)}" data-team-name="${teamName}" data-owner="${isOwner ? "1" : ""}" data-members="${team.memberNames?.length || 1}">
              Salir del equipo
            </button>
          </article>`;
      })
      .join("");

    equiposList.querySelectorAll(".btn-invite-player").forEach((button) => {
      button.addEventListener("click", () => {
        openTeamInviteModal(button.dataset.teamId, button.dataset.teamName);
      });
    });
  }
};

// ==========================================================================
// MODAL: SOLICITAR UNIRSE A UN EQUIPO
// ==========================================================================
const openTeamJoinModal = (teamId, teamName, button) => {
  if (isAdminUser) {
    showGlobalMessage("Modo administrador: no puedes unirte a equipos.", "info");
    return;
  }
  if (!auth?.currentUser) {
    showGlobalMessage("Inicia sesión para unirte a un equipo.", "info");
    return;
  }
  if (!teamId) return;

  activeModalTeamJoin = { teamId, teamName, button };

  if (dom.modalTeamJoinName) dom.modalTeamJoinName.textContent = teamName || "el equipo";
  if (dom.teamJoinMessage) {
    dom.teamJoinMessage.value = "";
  }
  if (dom.teamJoinCharCount) dom.teamJoinCharCount.textContent = "0";
  if (dom.teamJoinModalFeedback) {
    dom.teamJoinModalFeedback.textContent = "";
    dom.teamJoinModalFeedback.classList.add("hidden");
  }
  if (dom.btnSubmitTeamJoin) {
    dom.btnSubmitTeamJoin.disabled = false;
    dom.btnSubmitTeamJoin.textContent = "Enviar solicitud";
  }

  dom.modalTeamJoin?.classList.remove("hidden");
  dom.teamJoinMessage?.focus();
};

const closeTeamJoinModal = () => {
  dom.modalTeamJoin?.classList.add("hidden");
  activeModalTeamJoin = null;
};

const submitTeamJoinModal = async () => {
  if (!activeModalTeamJoin || isJoiningTeamInFlight) return;
  const { teamId, teamName, button } = activeModalTeamJoin;
  const message = dom.teamJoinMessage?.value?.trim() || "";

  isJoiningTeamInFlight = true;
  if (dom.btnSubmitTeamJoin) {
    dom.btnSubmitTeamJoin.disabled = true;
    dom.btnSubmitTeamJoin.textContent = "Enviando...";
  }

  try {
    const result = await callApiWithRetry("/equipos/join-request", {
      method: "POST",
      body: { teamId, message }
    });

    if (dom.teamJoinModalFeedback) {
      dom.teamJoinModalFeedback.textContent = result?.mensaje || "Solicitud enviada al capitán con éxito.";
      dom.teamJoinModalFeedback.className = "mensaje exito";
      dom.teamJoinModalFeedback.classList.remove("hidden");
    }

    if (button) {
      button.textContent = "Solicitud enviada";
      button.classList.add("sent-request");
      button.disabled = true;
    }

    showGlobalMessage("Solicitud enviada al capitán.", "exito");
    setTimeout(() => {
      closeTeamJoinModal();
    }, 1200);
  } catch (error) {
    console.error("Error al enviar solicitud:", error);
    const msg = error?.data?.mensaje || error.message || "Error al enviar la solicitud.";
    if (dom.teamJoinModalFeedback) {
      dom.teamJoinModalFeedback.textContent = msg;
      dom.teamJoinModalFeedback.className = "mensaje error";
      dom.teamJoinModalFeedback.classList.remove("hidden");
    }
  } finally {
    isJoiningTeamInFlight = false;
    if (dom.btnSubmitTeamJoin && !activeModalTeamJoin) {
      dom.btnSubmitTeamJoin.disabled = false;
      dom.btnSubmitTeamJoin.textContent = "Enviar solicitud";
    }
  }
};

// ==========================================================================
// MODAL: INVITAR JUGADOR AL EQUIPO
// ==========================================================================
const openTeamInviteModal = (teamId, teamName) => {
  if (isAdminUser) {
    showGlobalMessage("Modo administrador: no puedes invitar jugadores.", "info");
    return;
  }
  if (!auth?.currentUser) {
    showGlobalMessage("Inicia sesión para invitar jugadores.", "info");
    return;
  }
  if (!teamId) return;

  activeModalTeamInvite = { teamId, teamName, selectedUser: null };

  if (dom.modalTeamInviteName) dom.modalTeamInviteName.textContent = teamName || "Mi Equipo";
  if (dom.teamInviteSearchInput) dom.teamInviteSearchInput.value = "";
  if (dom.teamInviteEmailInput) dom.teamInviteEmailInput.value = "";
  if (dom.teamInviteSearchResults) {
    dom.teamInviteSearchResults.innerHTML = "";
    dom.teamInviteSearchResults.classList.add("hidden");
  }
  if (dom.teamInviteSelectedPlayer) dom.teamInviteSelectedPlayer.classList.add("hidden");
  if (dom.teamInviteModalFeedback) {
    dom.teamInviteModalFeedback.textContent = "";
    dom.teamInviteModalFeedback.classList.add("hidden");
  }
  if (dom.btnSubmitTeamInvite) {
    dom.btnSubmitTeamInvite.disabled = false;
    dom.btnSubmitTeamInvite.textContent = "Enviar invitación";
  }

  dom.modalTeamInvite?.classList.remove("hidden");
  dom.teamInviteSearchInput?.focus();
};

const closeTeamInviteModal = () => {
  dom.modalTeamInvite?.classList.add("hidden");
  activeModalTeamInvite = null;
  if (playerSearchDebounceTimer) {
    clearTimeout(playerSearchDebounceTimer);
    playerSearchDebounceTimer = null;
  }
};

const handlePlayerSearchInput = (queryText) => {
  if (playerSearchDebounceTimer) clearTimeout(playerSearchDebounceTimer);
  const q = String(queryText || "").trim();
  if (q.length < 2) {
    if (dom.teamInviteSearchResults) {
      dom.teamInviteSearchResults.innerHTML = "";
      dom.teamInviteSearchResults.classList.add("hidden");
    }
    dom.teamInviteSearchSpinner?.classList.add("hidden");
    return;
  }

  dom.teamInviteSearchSpinner?.classList.remove("hidden");
  playerSearchDebounceTimer = setTimeout(async () => {
    // Si el usuario siguió escribiendo, ignorar respuestas de búsquedas anteriores.
    const searchId = (handlePlayerSearchInput.lastId = (handlePlayerSearchInput.lastId || 0) + 1);
    try {
      const results = await callApiWithRetry(`/equipos/players/search?query=${encodeURIComponent(q)}`);
      if (searchId !== handlePlayerSearchInput.lastId) return;
      dom.teamInviteSearchSpinner?.classList.add("hidden");
      const players = Array.isArray(results) ? results : [];
      if (!dom.teamInviteSearchResults) return;

      if (!players.length) {
        dom.teamInviteSearchResults.innerHTML = '<div class="player-search-item" style="cursor: default; color: var(--text-muted);"><small>No se encontraron jugadores con ese nombre.</small></div>';
        dom.teamInviteSearchResults.classList.remove("hidden");
        return;
      }

      dom.teamInviteSearchResults.innerHTML = players
        .map(
          (p) => `
            <div class="player-search-item" data-uid="${escapeHtml(p.uid)}" data-name="${escapeHtml(p.nombre)}">
              <div>
                <div class="player-item-name">${escapeHtml(p.nombre)}</div>
              </div>
              <button type="button" class="btn-secundario btn-sm" style="min-height: 30px; padding: 0.2rem 0.6rem; font-size: 0.75rem;">Elegir</button>
            </div>`
        )
        .join("");
      dom.teamInviteSearchResults.classList.remove("hidden");

      dom.teamInviteSearchResults.querySelectorAll(".player-search-item").forEach((item) => {
        item.addEventListener("click", () => {
          const { uid, name, email } = item.dataset;
          if (activeModalTeamInvite) {
            activeModalTeamInvite.selectedUser = { uid, nombre: name, email };
          }
          if (dom.selectedPlayerName) dom.selectedPlayerName.textContent = name;
          if (dom.selectedPlayerEmail) dom.selectedPlayerEmail.textContent = "";
          dom.teamInviteSelectedPlayer?.classList.remove("hidden");
          dom.teamInviteSearchResults?.classList.add("hidden");
          if (dom.teamInviteSearchInput) dom.teamInviteSearchInput.value = "";
          if (dom.teamInviteEmailInput) dom.teamInviteEmailInput.value = email || "";
        });
      });
    } catch (error) {
      console.warn("Error al buscar jugadores:", error);
      dom.teamInviteSearchSpinner?.classList.add("hidden");
      if (dom.teamInviteSearchResults) {
        dom.teamInviteSearchResults.innerHTML = '<div class="player-search-item" style="cursor: default; color: var(--status-danger);"><small>Error al buscar jugadores.</small></div>';
        dom.teamInviteSearchResults.classList.remove("hidden");
      }
    }
  }, 300);
};

const submitTeamInviteModal = async () => {
  if (!activeModalTeamInvite || isInvitingPlayerInFlight) return;
  const { teamId, teamName, selectedUser } = activeModalTeamInvite;
  const directEmail = dom.teamInviteEmailInput?.value?.trim() || "";

  const payload = { teamId, teamName };
  if (selectedUser?.uid) {
    payload.invitadoUid = selectedUser.uid;
    if (selectedUser.email || directEmail) {
      payload.playerEmail = selectedUser.email || directEmail;
    }
  } else if (directEmail) {
    payload.playerEmail = directEmail;
  } else {
    if (dom.teamInviteModalFeedback) {
      dom.teamInviteModalFeedback.textContent = "Ingresá un email o seleccioná un jugador para invitar.";
      dom.teamInviteModalFeedback.className = "mensaje error";
      dom.teamInviteModalFeedback.classList.remove("hidden");
    }
    return;
  }

  isInvitingPlayerInFlight = true;
  if (dom.btnSubmitTeamInvite) {
    dom.btnSubmitTeamInvite.disabled = true;
    dom.btnSubmitTeamInvite.textContent = "Enviando invitación...";
  }

  try {
    const result = await callApiWithRetry("/equipos/invite", {
      method: "POST",
      body: payload
    });

    if (dom.teamInviteModalFeedback) {
      dom.teamInviteModalFeedback.textContent = result?.mensaje || "Invitación enviada con éxito.";
      dom.teamInviteModalFeedback.className = "mensaje exito";
      dom.teamInviteModalFeedback.classList.remove("hidden");
    }

    showGlobalMessage(result?.mensaje || "Invitación enviada.", "exito");
    setTimeout(() => {
      closeTeamInviteModal();
    }, 1200);
  } catch (error) {
    console.error("Error al enviar invitacion:", error);
    const msg = error?.data?.mensaje || error.message || "Error al enviar la invitación.";
    if (dom.teamInviteModalFeedback) {
      dom.teamInviteModalFeedback.textContent = msg;
      dom.teamInviteModalFeedback.className = "mensaje error";
      dom.teamInviteModalFeedback.classList.remove("hidden");
    }
  } finally {
    isInvitingPlayerInFlight = false;
    if (dom.btnSubmitTeamInvite && !activeModalTeamInvite) {
      dom.btnSubmitTeamInvite.disabled = false;
      dom.btnSubmitTeamInvite.textContent = "Enviar invitación";
    }
  }
};

const setupTeamModals = () => {
  // Join Modal events
  dom.btnCloseTeamJoin?.addEventListener("click", closeTeamJoinModal);
  dom.btnCancelTeamJoin?.addEventListener("click", closeTeamJoinModal);
  dom.modalTeamJoinBackdrop?.addEventListener("click", closeTeamJoinModal);
  dom.btnSubmitTeamJoin?.addEventListener("click", submitTeamJoinModal);

  dom.teamJoinMessage?.addEventListener("input", () => {
    if (dom.teamJoinCharCount) {
      dom.teamJoinCharCount.textContent = dom.teamJoinMessage.value.length;
    }
  });

  // Invite Modal events
  dom.btnCloseTeamInvite?.addEventListener("click", closeTeamInviteModal);
  dom.btnCancelTeamInvite?.addEventListener("click", closeTeamInviteModal);
  dom.modalTeamInviteBackdrop?.addEventListener("click", closeTeamInviteModal);
  dom.btnSubmitTeamInvite?.addEventListener("click", submitTeamInviteModal);

  dom.teamInviteSearchInput?.addEventListener("input", (e) => {
    handlePlayerSearchInput(e.target.value);
  });

  dom.btnClearSelectedPlayer?.addEventListener("click", () => {
    if (activeModalTeamInvite) activeModalTeamInvite.selectedUser = null;
    dom.teamInviteSelectedPlayer?.classList.add("hidden");
    if (dom.teamInviteEmailInput) dom.teamInviteEmailInput.value = "";
    dom.teamInviteSearchInput?.focus();
  });

  // Close modals on Escape key
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (dom.modalTeamJoin && !dom.modalTeamJoin.classList.contains("hidden")) {
        closeTeamJoinModal();
      }
      if (dom.modalTeamInvite && !dom.modalTeamInvite.classList.contains("hidden")) {
        closeTeamInviteModal();
      }
    }
  });
};

// Compatibility wrapper for previous direct invite calls
const handleInvitePlayer = (teamId, teamName) => {
  openTeamInviteModal(teamId, teamName);
};

const handleTeamJoinRequest = (teamId, teamName, button) => {
  openTeamJoinModal(teamId, teamName, button);
};

const subscribeJoinRequests = () => {
  const notifList = dom.joinRequestsList;
  const equiposList = dom.equiposJoinRequestsList;
  if (!db || !currentUserId) return;

  if (notifList) notifList.innerHTML = "<p>Cargando solicitudes...</p>";
  if (equiposList) equiposList.innerHTML = "<p class='info-message'>Cargando solicitudes...</p>";

  if (unsubscribeJoinRequests) {
    try {
      unsubscribeJoinRequests();
    } catch {}
    realtimeUnsubs.delete(unsubscribeJoinRequests);
    unsubscribeJoinRequests = null;
  }

  const requestsQuery = query(
    collection(db, "teamJoinRequests"),
    where("teamOwnerId", "==", currentUserId),
    where("status", "==", "pending")
  );

  unsubscribeJoinRequests = onSnapshot(
    requestsQuery,
    (snapshot) => {
      const requests = [];
      snapshot.forEach((docSnap) => requests.push({ id: docSnap.id, ...docSnap.data() }));

      if (dom.badgeSolicitudesEquipos) {
        dom.badgeSolicitudesEquipos.textContent = requests.length;
        dom.badgeSolicitudesEquipos.classList.toggle("has-pending", requests.length > 0);
      }

      if (!requests.length) {
        const noReqMsg = '<p class="info-message">No tenés solicitudes de ingreso pendientes.</p>';
        if (notifList) notifList.innerHTML = noReqMsg;
        if (equiposList) {
          equiposList.innerHTML = `
            <div class="empty-state-card" style="text-align: center; padding: 2.5rem 1rem;">
              <p style="font-size: 1.1rem; color: var(--text-primary); margin-bottom: 0.5rem; font-weight: 600;">Sin solicitudes pendientes</p>
              <p style="color: var(--text-secondary); font-size: 0.9rem;">Cuando otros jugadores quieran sumarse a tus equipos, aparecerán aquí para que los aceptes.</p>
            </div>`;
        }
        return;
      }

      const buildRequestItemHtml = (request) => `
        <div class="join-request-card">
          <div class="join-request-main">
            <h4>${playerLink(request.userId, request.userName || "Jugador")} quiere unirse a ${escapeHtml(request.teamName)}</h4>
            <div class="join-request-message">"${escapeHtml(request.message || "Sin mensaje adjunto")}"</div>
          </div>
          <div class="join-request-actions">
            <button class="btn-primary" data-request="${request.id}" data-action="accepted">Aceptar</button>
            <button class="btn-secundario" data-request="${request.id}" data-action="rejected">Rechazar</button>
          </div>
        </div>`;

      const markup = requests.map(buildRequestItemHtml).join("");
      if (notifList) notifList.innerHTML = markup;
      if (equiposList) equiposList.innerHTML = markup;

      [notifList, equiposList].filter(Boolean).forEach((container) => {
        container.querySelectorAll(".join-request-actions button").forEach((button) => {
          button.addEventListener("click", async (event) => {
            const { request, action } = event.currentTarget.dataset;
            button.disabled = true;
            try {
              const result = await callApiWithRetry("/equipos/join-request/respond", {
                method: "POST",
                body: { requestId: request, action }
              });
              showGlobalMessage(result?.mensaje || "Solicitud actualizada.", "exito");
              await ensureUserTeams(true);
              await Promise.all([
                loadTeamsForCreation(true),
                loadUserTeamsForProfile(true),
                loadTeamsDirectory(true)
              ]);
            } catch (error) {
              console.error("Error al responder solicitud:", error);
              const msg = error?.data?.mensaje || error.message;
              showGlobalMessage(`Error al responder: ${msg}`, "error");
              button.disabled = false;
            }
          });
        });
      });
    },
    (error) => {
      console.error("Error al obtener solicitudes:", error);
      const errMsg = '<p class="error-message">No se pudieron cargar las solicitudes.</p>';
      if (notifList) notifList.innerHTML = errMsg;
      if (equiposList) equiposList.innerHTML = errMsg;
    }
  );
  realtimeUnsubs.add(unsubscribeJoinRequests);
};

const subscribeIndividualRequests = () => {
  const lists = [dom.individualRequestsList, dom.individualRequestsInline].filter(Boolean);
  if (!lists.length || !db || !currentUserId) return;
  lists.forEach((container) => {
    container.innerHTML = "<p>Cargando solicitudes...</p>";
  });
  if (unsubscribeIndividualRequests) {
    try {
      unsubscribeIndividualRequests();
    } catch {}
    realtimeUnsubs.delete(unsubscribeIndividualRequests);
    unsubscribeIndividualRequests = null;
  }
  const requestsQuery = query(
    collection(db, "individualRequests"),
    where("captainId", "==", currentUserId),
    where("status", "==", "pending")
  );
  unsubscribeIndividualRequests = onSnapshot(
    requestsQuery,
    (snapshot) => {
      const requests = [];
      snapshot.forEach((docSnap) => requests.push({ id: docSnap.id, ...docSnap.data() }));
      if (!requests.length) {
        lists.forEach((container) => {
          container.innerHTML = '<p>No tienes solicitudes individuales pendientes.</p>';
        });
        return;
      }
      const html = requests
        .map((request) => {
          const dateLabel = request.matchDateTime
            ? new Date(request.matchDateTime).toLocaleString()
            : "";
          const location = request.locationName ? ` | ${escapeHtml(request.locationName)}` : "";
          const ageLabel =
            typeof request.requesterAge === "number" ? `<p class="form-hint">Edad: ${request.requesterAge} a\u00f1os</p>` : "";
          const message = request.message
            ? `<p class="form-hint">Mensaje: ${escapeHtml(request.message)}</p>`
            : "";
          return `
            <div class="join-request-card">
              <h4>${playerLink(request.requesterId, request.requesterName || "Jugador")} quiere sumarse a tu partido${request.requesterPhoneVerified ? ' <span class="verified-badge" title="Teléfono verificado">✓ verificado</span>' : ""}</h4>
              ${[request.requesterPosition, request.requesterLevel, typeof request.requesterAge === "number" ? `${request.requesterAge} años` : ""].filter(Boolean).length
                ? `<p class="request-player-tags">${[request.requesterPosition, request.requesterLevel, typeof request.requesterAge === "number" ? `${request.requesterAge} años` : ""].filter(Boolean).map((t) => `<span class="pf-tag">${escapeHtml(t)}</span>`).join("")}</p>`
                : ""}
              <p>${escapeHtml(request.teamAName || "Tu partido")}${dateLabel ? ` - ${dateLabel}` : ""}${location}</p>
              ${ageLabel}
              ${message}
              <div class="join-request-actions">
                <button class="btn-primary" data-request="${request.id}" data-match="${request.matchId || ""}" data-action="accepted">Aceptar</button>
                <button class="btn-secundario" data-request="${request.id}" data-match="${request.matchId || ""}" data-action="rejected">Rechazar</button>
              </div>
            </div>`;
        })
        .join("");
      lists.forEach((container) => {
        container.innerHTML = html;
        container.querySelectorAll(".join-request-actions button").forEach((button) => {
          button.addEventListener("click", async (event) => {
            const { request, action, match } = event.currentTarget.dataset;
            if (!request || !action) {
              showGlobalMessage("Solicitud inválida. Refresca la página.", "info");
              return;
            }
            if (!match) {
              showGlobalMessage("Esta solicitud no tiene partido asociado. No se puede responder.", "info");
              return;
            }
            try {
              const result = await callApiWithRetry("/partidos/individual/respond", {
                method: "POST",
                body: { requestId: request, action, matchId: match || undefined }
              });
              showGlobalMessage(result?.mensaje || "Solicitud actualizada.", "exito");
            } catch (error) {
              console.error("Error al responder solicitud individual:", error);
              const msg = error?.data?.mensaje || error.message;
              showGlobalMessage(`Error al responder: ${msg}`, "error");
            }
          });
        });
      });
    },
    (error) => {
      console.error("Error al obtener solicitudes individuales:", error);
      lists.forEach((container) => {
        container.innerHTML = '<p class="error-message">No se pudieron cargar las solicitudes.</p>';
      });
    }
  );
  realtimeUnsubs.add(unsubscribeIndividualRequests);
};

const loadAllData = async (force = false) => {
  if (!auth?.currentUser || !db) return;
  if (!force && hasLoadedInitialData) return;
  await ensureUserTeams(force);
  await Promise.all([
    loadTeamsForCreation(force),
    loadUserTeamsForProfile(force),
    loadTeamsDirectory(force)
  ]);
  subscribeAvailableMatches();
  subscribeUserMatches();
  subscribeInvitations();
  subscribeCallUps();
  subscribeJoinRequests();
  subscribeIndividualRequests();
  if (isAdminUser) {
    subscribeAdminMatches();
  }
  hasLoadedInitialData = true;
};

const refreshProfile = async () => {
  if (!auth?.currentUser) return;
  try {
    const profile = await callApiWithRetry("/auth/profile");
    currentUserName = profile?.nombre || currentUserName;
    currentUserPendingPhone = profile?.pendingPhoneNumber || null;
    currentUserAvatar = profile?.avatar || null;
    const isAdmin = isAdminUser;
    currentUserPhone = isAdmin
      ? ADMIN_AUTO_PHONE
      : profile?.phoneNumber || auth.currentUser.phoneNumber || null;
    currentUserAge = isAdmin
      ? ADMIN_AUTO_AGE
      : normalizeAgeValue(profile?.edad ?? profile?.age ?? currentUserAge);
    const updatedPhoto =
      profile?.photoUrl || auth.currentUser?.photoURL || currentUserPhotoUrl || null;
    currentUserPhotoUrl = updatedPhoto;
    updateProfileCard({
      nombre: profile?.nombre,
      edad: currentUserAge,
      posicion: profile?.posicion,
      descripcion: profile?.descripcion,
      piernaHabil: profile?.piernaHabil || null,
      nivel: profile?.nivel || null,
      zona: profile?.zona || null,
      photoUrl: currentUserPhotoUrl
    });
    syncProfileChips(profile || {});
    updatePhoneDisplay();
    setPhoneGateState(Boolean(currentUserPhone) || isAdmin);
    if (!isAdmin) {
      if (dom.profileAge) dom.profileAge.value = currentUserAge ?? "";
      if (dom.profilePosition) dom.profilePosition.value = profile?.posicion || "";
      if (dom.profileDescription) dom.profileDescription.value = profile?.descripcion || "";
    }
  } catch (error) {
    console.warn("No se pudo cargar el perfil:", error);
  }
};

// Botones de posición / pierna / nivel: reflejan lo guardado y escriben en el select oculto.
const syncProfileChips = (profile) => {
  const mark = (name, value) => {
    document.querySelectorAll(`input[name="${name}"]`).forEach((input) => {
      input.checked = Boolean(value) && input.value === value;
    });
  };
  mark("pf-position", profile.posicion);
  mark("pf-foot", profile.piernaHabil);
  mark("pf-level", profile.nivel);
  mark("pf-avatar", profile.avatar);
  const zone = byId("profile-zone");
  if (zone) zone.value = profile.zona || "";
  updateDescriptionCounter();
};

const updateDescriptionCounter = () => {
  const counter = byId("profile-description-counter");
  if (counter && dom.profileDescription) counter.textContent = `${dom.profileDescription.value.length}/240`;
};

const setupProfileChips = () => {
  document.querySelectorAll('input[name="pf-position"]').forEach((input) => {
    input.addEventListener("change", () => {
      if (dom.profilePosition) dom.profilePosition.value = input.value;
    });
  });
  dom.profileDescription?.addEventListener("input", updateDescriptionCounter);
};

const saveProfileExtras = async (event) => {
  event.preventDefault();
  if (isAdminUser) {
    showGlobalMessage("Modo administrador de solo lectura. Perfil bloqueado.", "info");
    return;
  }
  if (!auth?.currentUser || !db) {
    showGlobalMessage("Debes iniciar sesion para actualizar tu perfil.", "info");
    return;
  }
  const position = dom.profilePosition?.value || "";
  const description = dom.profileDescription?.value?.trim() || "";
  const ageInput = dom.profileAge?.value;
  const age =
    ageInput === undefined || ageInput === null || ageInput === ""
      ? null
      : normalizeAgeValue(ageInput);
  if (ageInput && age === null) {
    showGlobalMessage("Ingresa una edad valida (10 a 90).", "info");
    return;
  }
  if (age !== null && typeof currentUserAge === "number" && (age < 18) !== (currentUserAge < 18)) {
    showGlobalMessage("Para pasar de menor a mayor de 18 (o al revés) escribinos por WhatsApp.", "info");
    return;
  }
  try {
    const checked = (name) => document.querySelector(`input[name="${name}"]:checked`)?.value || null;
    const updates = {
      posicion: position || null,
      descripcion: description || null,
      piernaHabil: checked("pf-foot"),
      nivel: checked("pf-level"),
      zona: byId("profile-zone")?.value || null,
      avatar: checked("pf-avatar"),
      updatedAt: Date.now()
    };
    // Vaciar el campo deja la edad que ya estaba (las reglas no dejan borrarla).
    if (age !== null) Object.assign(updates, { edad: age, age });
    // Elegir un avatar nuevo reemplaza la foto subida.
    if (updates.avatar && updates.avatar !== currentUserAvatar) updates.photoUrl = null;
    await Promise.all([
      setDoc(doc(db, "usuarios", currentUserId), updates, { merge: true }),
      setDoc(doc(db, "users", currentUserId), updates, { merge: true })
    ]);
    currentUserAvatar = updates.avatar;
    if (updates.photoUrl === null) currentUserPhotoUrl = null;
    if (age !== null) currentUserAge = age;
    updateProfileCard({
      posicion: position,
      descripcion: description,
      piernaHabil: updates.piernaHabil,
      nivel: updates.nivel,
      zona: updates.zona,
      photoUrl: currentUserPhotoUrl,
      nombre: currentUserName,
      edad: currentUserAge
    });
    if (dom.profileFeedback) {
      dom.profileFeedback.textContent = "Perfil actualizado.";
      dom.profileFeedback.className = "mensaje mensaje-exito";
      dom.profileFeedback.classList.remove("hidden");
    }
  } catch (error) {
    console.error("Error al guardar perfil:", error);
    if (dom.profileFeedback) {
      dom.profileFeedback.textContent = error?.message || "No se pudo guardar el perfil.";
      dom.profileFeedback.className = "mensaje mensaje-error";
      dom.profileFeedback.classList.remove("hidden");
    }
  }
};

const handleProfilePhotoSelected = async () => {
  if (!auth?.currentUser || !currentUserId || !db) {
    showGlobalMessage("Debes iniciar sesion para actualizar tu foto.", "info");
    if (dom.profilePhotoInput) dom.profilePhotoInput.value = "";
    return;
  }
  const file = dom.profilePhotoInput?.files?.[0];
  if (!file) return;
  const validationError = validateImageFile(file);
  if (validationError) {
    showGlobalMessage(validationError, "info");
    dom.profilePhotoInput.value = "";
    return;
  }
  const safeName = sanitizeFileName(file.name);
  const storagePath = `users/${currentUserId}/profilePhotos/${Date.now()}-${safeName}`;
  try {
    dom.profilePhotoInput.disabled = true;
    showGlobalMessage("Subiendo foto...", "info");
    const downloadUrl = await uploadImageFile(file, storagePath);
    currentUserPhotoUrl = downloadUrl;
    updateProfilePhotoPreview(downloadUrl);
    const updates = {
      photoUrl: downloadUrl,
      updatedAt: Date.now()
    };
    await Promise.all([
      setDoc(doc(db, "usuarios", currentUserId), updates, { merge: true }),
      setDoc(doc(db, "users", currentUserId), updates, { merge: true })
    ]);
    showGlobalMessage("Foto de perfil actualizada.", "exito");
  } catch (error) {
    console.error("Error al actualizar la foto de perfil:", error);
    showGlobalMessage("No se pudo actualizar la foto.", "error");
  } finally {
    if (dom.profilePhotoInput) {
      dom.profilePhotoInput.disabled = false;
      dom.profilePhotoInput.value = "";
    }
  }
};

// Personalizar equipo: el mismo formulario de "Crear equipo" en modo edición.
let editingTeamId = null;
let startTeamEdit = () => {};

const setupCreateTeamForm = () => {
  if (!dom.createTeamForm) return;

  const updateLivePreview = () => {
    const teamName = dom.createTeamName?.value?.trim() || "Nombre de tu equipo";
    const desc = dom.createTeamDescription?.value?.trim() || "La descripción de tu escuadra aparecerá aquí mientras escribís.";
    const colorName = dom.createTeamColorName?.value?.trim() || "Color principal";
    const hexColor = dom.createTeamColor?.value?.trim() || "#12643a";

    if (dom.previewTeamName) dom.previewTeamName.textContent = teamName;
    if (dom.previewTeamDescription) dom.previewTeamDescription.textContent = desc;
    if (dom.previewTeamColorText) dom.previewTeamColorText.textContent = colorName;
    if (dom.previewColorDot) dom.previewColorDot.style.backgroundColor = hexColor;
    if (dom.createTeamColorPreview) dom.createTeamColorPreview.textContent = hexColor;

    if (dom.teamLivePreviewCard) {
      dom.teamLivePreviewCard.style.setProperty("--team-accent", hexColor);
      dom.teamLivePreviewCard.style.setProperty("--team-accent-soft", `${hexColor}33`);
      dom.teamLivePreviewCard.style.setProperty("--team-accent-muted", `${hexColor}18`);
    }

    if (dom.previewTeamCaptainName) {
      const capName = currentUserName || auth?.currentUser?.displayName || "Vos (Capitán)";
      dom.previewTeamCaptainName.textContent = `${capName} (Capitán)`;
    }
  };

  const submitLabel = () => (editingTeamId ? "Guardar cambios del equipo" : "Crear y registrar equipo");
  const setShieldPreview = (url) => {
    if (dom.previewTeamShieldImg) {
      dom.previewTeamShieldImg.src = url || "";
      dom.previewTeamShieldImg.classList.toggle("hidden", !url);
    }
    dom.previewTeamShieldFallback?.classList.toggle("hidden", Boolean(url));
  };
  const exitTeamEdit = () => {
    editingTeamId = null;
    dom.createTeamForm.reset();
    if (dom.createTeamShield) dom.createTeamShield.value = "";
    setShieldPreview(null);
    byId("btn-cancel-team-edit")?.classList.add("hidden");
    const submit = byId("btn-submit-create-team");
    if (submit) submit.textContent = submitLabel();
    updateLivePreview();
  };
  startTeamEdit = (team) => {
    if (!team) return;
    editingTeamId = team.id;
    if (dom.createTeamName) dom.createTeamName.value = team.name || "";
    if (dom.createTeamDescription) dom.createTeamDescription.value = team.description || "";
    if (dom.createTeamColorName) dom.createTeamColorName.value = team.jerseyColorText || "";
    if (dom.createTeamColor) dom.createTeamColor.value = formatTeamColor(team.jerseyColor) || "#12643a";
    if (dom.createTeamShield) dom.createTeamShield.value = "";
    setShieldPreview(team.shieldUrl || null);
    byId("btn-cancel-team-edit")?.classList.remove("hidden");
    const submit = byId("btn-submit-create-team");
    if (submit) submit.textContent = submitLabel();
    updateLivePreview();
    switchTeamsTab("crear");
    dom.createTeamName?.focus();
    showGlobalMessage(`Editando ${team.name}. Cambiá lo que quieras y guardá.`, "info");
  };
  byId("btn-cancel-team-edit")?.addEventListener("click", () => {
    exitTeamEdit();
    switchTeamsTab("mis-equipos");
  });

  dom.createTeamName?.addEventListener("input", () => {
    if (dom.errorTeamName) dom.errorTeamName.textContent = "";
    updateLivePreview();
  });

  dom.createTeamDescription?.addEventListener("input", () => {
    if (dom.errorTeamDesc) dom.errorTeamDesc.textContent = "";
    updateLivePreview();
  });

  dom.createTeamColorName?.addEventListener("input", () => {
    if (dom.errorTeamColorName) dom.errorTeamColorName.textContent = "";
    updateLivePreview();
  });

  dom.createTeamColor?.addEventListener("input", () => {
    updateLivePreview();
  });

  dom.createTeamShield?.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (file) {
      const error = validateImageFile(file);
      if (error) {
        showGlobalMessage(error, "info");
        dom.createTeamShield.value = "";
        return;
      }
      const reader = new FileReader();
      reader.onload = (loadEvent) => {
        if (dom.previewTeamShieldImg) {
          dom.previewTeamShieldImg.src = loadEvent.target.result;
          dom.previewTeamShieldImg.classList.remove("hidden");
        }
        dom.previewTeamShieldFallback?.classList.add("hidden");
      };
      reader.readAsDataURL(file);
    } else {
      if (dom.previewTeamShieldImg) {
        dom.previewTeamShieldImg.src = "";
        dom.previewTeamShieldImg.classList.add("hidden");
      }
      dom.previewTeamShieldFallback?.classList.remove("hidden");
    }
  });

  dom.createTeamForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (isAdminUser) {
      showGlobalMessage("Modo administrador de solo lectura. No puedes crear equipos.", "info");
      return;
    }
    if (!auth?.currentUser) {
      showGlobalMessage("Debes iniciar sesión para crear un equipo.", "info");
      return;
    }
    if (isCreatingTeam) return;

    const teamName = dom.createTeamName?.value?.trim();
    const description = dom.createTeamDescription?.value?.trim();
    const colorName = dom.createTeamColorName?.value?.trim();
    const jerseyColor = dom.createTeamColor?.value?.trim();

    let hasError = false;
    if (!teamName) {
      if (dom.errorTeamName) dom.errorTeamName.textContent = "Ingresá el nombre del equipo.";
      hasError = true;
    }
    if (!description) {
      if (dom.errorTeamDesc) dom.errorTeamDesc.textContent = "Ingresá una descripción breve.";
      hasError = true;
    }
    if (!colorName) {
      if (dom.errorTeamColorName) dom.errorTeamColorName.textContent = "Ingresá el nombre del color.";
      hasError = true;
    }
    if (hasError) return;

    const submitBtn = byId("btn-submit-create-team");
    isCreatingTeam = true;
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = editingTeamId ? "Guardando..." : "Creando equipo...";
    }

    try {
      let shieldUrl = null;
      const shieldFile = dom.createTeamShield?.files?.[0];
      if (shieldFile) {
        const validationError = validateImageFile(shieldFile);
        if (validationError) {
          showGlobalMessage(validationError, "info");
          if (dom.createTeamShield) dom.createTeamShield.value = "";
          return;
        }
        const safeName = sanitizeFileName(shieldFile.name);
        const storagePath = `teams/${currentUserId}/teamShields/${Date.now()}-${safeName}`;
        showGlobalMessage("Subiendo escudo del equipo...", "info");
        shieldUrl = await uploadImageFile(shieldFile, storagePath);
      }

      const body = {
        teamName,
        description,
        jerseyColorText: colorName,
        jerseyColor
      };
      if (shieldUrl) {
        body.shieldUrl = shieldUrl;
      }

      const wasEditing = Boolean(editingTeamId);
      const result = await callApiWithRetry(wasEditing ? `/equipos/${encodeURIComponent(editingTeamId)}` : "/equipos", {
        method: wasEditing ? "PATCH" : "POST",
        body
      });

      showGlobalMessage(result?.mensaje || (wasEditing ? "Equipo actualizado." : "¡Equipo creado exitosamente!"), "exito");
      editingTeamId = null;
      byId("btn-cancel-team-edit")?.classList.add("hidden");
      dom.createTeamForm.reset();
      if (dom.createTeamColorPreview) dom.createTeamColorPreview.textContent = "#12643a";
      if (dom.createTeamShield) dom.createTeamShield.value = "";
      if (dom.previewTeamShieldImg) {
        dom.previewTeamShieldImg.src = "";
        dom.previewTeamShieldImg.classList.add("hidden");
      }
      dom.previewTeamShieldFallback?.classList.remove("hidden");
      updateLivePreview();

      await ensureUserTeams(true);
      await Promise.all([
        loadTeamsForCreation(true),
        loadUserTeamsForProfile(true),
        loadTeamsDirectory(true)
      ]);

      // Switch smoothly to Mis Equipos tab
      switchTeamsTab("mis-equipos");
    } catch (error) {
      console.error("Error al crear equipo:", error);
      const msg = error?.data?.mensaje || error.message;
      showGlobalMessage(`Error al crear equipo: ${msg}`, "error");
      if (dom.createTeamFeedback) {
        dom.createTeamFeedback.textContent = msg;
        dom.createTeamFeedback.className = "mensaje error";
        dom.createTeamFeedback.classList.remove("hidden");
      }
    } finally {
      isCreatingTeam = false;
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = submitLabel();
      }
    }
  });

  updateLivePreview();
};
const setupAuthForms = () => {
  const refreshAdminRegisterState = () => {
    const wantsAdmin = Boolean(dom.registerAdminFlag?.checked);
    const emailValue = normalizeEmail(dom.registerEmail?.value || "");
    const allowed = wantsAdmin && isAllowedAdminEmail(emailValue);
    const toggleField = (field, hide, required) => {
      if (!field) return;
      field.classList.toggle("hidden", hide);
      if (hide) {
        field.removeAttribute("required");
      } else if (required) {
        field.setAttribute("required", "required");
      }
    };
    const defaults = allowed ? deriveAdminDefaults(emailValue) : null;
    toggleField(dom.registerName, allowed, true);
    toggleField(dom.registerPhone, allowed, true);
    toggleField(dom.registerAge, allowed, true);
    if (allowed && defaults) {
      if (dom.registerName) dom.registerName.value = defaults.name;
      if (dom.registerPhone) dom.registerPhone.value = defaults.phone;
      if (dom.registerAge) dom.registerAge.value = defaults.age;
    }
  };

  dom.registerAdminFlag?.addEventListener("change", refreshAdminRegisterState);
  dom.registerEmail?.addEventListener("input", refreshAdminRegisterState);
  refreshAdminRegisterState();

  dom.registerForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const nombre = dom.registerName?.value?.trim();
    const email = dom.registerEmail?.value?.trim();
    const password = dom.registerPassword?.value || "";
    const phoneRaw = dom.registerPhone?.value || "";
    const wantsAdmin = Boolean(dom.registerAdminFlag?.checked);
    const normalizedEmail = normalizeEmail(email);
    const isAdminAllowed = wantsAdmin && isAllowedAdminEmail(normalizedEmail);
    const adminDefaults = isAdminAllowed ? deriveAdminDefaults(normalizedEmail) : null;
    const phoneNumber = adminDefaults?.phone || normalizePhoneInput(phoneRaw);
    const age = adminDefaults?.age ?? normalizeAgeValue(dom.registerAge?.value);
    const finalName = adminDefaults?.name || nombre;
    if (!email || !password) {
      showGlobalMessage("Ingresa email y contrasena.", "info");
      return;
    }
    if (!isAdminAllowed && (!finalName || !phoneNumber || age === null)) {
      showGlobalMessage("Completa todos los campos del registro.", "info");
      return;
    }
    if (wantsAdmin && !isAdminAllowed) {
      showGlobalMessage("Ese correo no está habilitado para administradores.", "info");
      return;
    }
    const isMinor = typeof age === "number" && age < 18;
    const guardianConsent = Boolean(byId("reg-guardian-consent")?.checked);
    if (isMinor && !guardianConsent) {
      showGlobalMessage("Si tenés menos de 18, marcá que tu madre, padre o tutor te autorizó.", "info");
      byId("reg-guardian-consent")?.focus();
      return;
    }
    try {
      if (wantsAdmin && isAllowedAdminEmail(normalizedEmail)) {
        showGlobalMessage("Registro de administrador: usaremos este correo autorizado.", "info");
      }
      await callApiWithRetry("/auth/register", {
        method: "POST",
        body: { nombre: finalName || "Administrador", email, password, phoneNumber, edad: age, guardianConsent: isMinor ? guardianConsent : undefined },
        authRequired: false
      });
      await signInWithEmailAndPassword(auth, email, password);
      showGlobalMessage("¡Listo! Te mandamos un mail para confirmar tu email.", "exito");
      sendVerificationEmail({ silent: true });
    } catch (error) {
      console.error("Error al registrar:", error);
      const msg = error?.data?.mensaje || error.message;
      showGlobalMessage(`No se pudo registrar: ${msg}`, "error");
    }
  });

  dom.loginForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const email = dom.loginEmail?.value?.trim();
    const password = dom.loginPassword?.value || "";
    if (!email || !password) {
      showGlobalMessage("Ingresa tu email y contrasena.", "info");
      return;
    }
    try {
      await signInWithEmailAndPassword(auth, email, password);
      showGlobalMessage("Sesion iniciada.", "exito");
    } catch (error) {
      console.error("Error al iniciar sesion:", error);
      showGlobalMessage("Credenciales invalidas.", "error");
    }
  });

  // Menores de 18: aparece la casilla de autorización de madre, padre o tutor.
  dom.registerAge?.addEventListener("input", () => {
    const ageValue = Number(dom.registerAge.value);
    const isMinor = Number.isFinite(ageValue) && ageValue > 0 && ageValue < 18;
    const wrap = byId("guardian-consent-wrap");
    wrap?.classList.toggle("hidden", !isMinor);
    const box = byId("reg-guardian-consent");
    if (box) box.required = isMinor;
  });

  dom.forgotPasswordLink?.addEventListener("click", async (event) => {
    event.preventDefault();
    const email = dom.loginEmail?.value?.trim();
    if (!email) {
      showGlobalMessage("Escribí tu email arriba y volvé a tocar \"¿Olvidaste tu contraseña?\".", "info");
      dom.loginEmail?.focus();
      return;
    }
    try {
      auth.languageCode = "es";
      await sendPasswordResetEmail(auth, email);
    } catch (error) {
      if (error?.code === "auth/invalid-email") {
        showGlobalMessage("Ese email no es válido.", "error");
        return;
      }
      if (error?.code !== "auth/user-not-found") console.warn("Reset de contraseña:", error);
    }
    // Mismo mensaje exista o no la cuenta, para no revelar qué emails están registrados.
    showGlobalMessage("Si hay una cuenta con ese email, te mandamos un link para cambiar la contraseña. Revisá spam.", "exito");
  });

  dom.showLoginLink?.addEventListener("click", (event) => {
    event.preventDefault();
    toggleHidden(dom.registerForm, true);
    toggleHidden(dom.loginForm, false);
  });

  dom.showRegisterLink?.addEventListener("click", (event) => {
    event.preventDefault();
    toggleHidden(dom.registerForm, false);
    toggleHidden(dom.loginForm, true);
  });

  dom.googleButton?.addEventListener("click", async () => {
    if (!auth) return;
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    try {
      await signInWithPopup(auth, provider);
      showGlobalMessage("Sesion iniciada con Google.", "exito");
    } catch (error) {
      console.error("Error en Google Sign-In:", error);
      showGlobalMessage("No se pudo iniciar con Google.", "error");
    }
  });

  const doLogout = async () => {
    try {
      await signOut(auth);
    } catch (error) {
      console.error("Error al cerrar sesion:", error);
    }
  };
  byId("btn-logout-profile")?.addEventListener("click", doLogout);
  dom.logoutButton?.addEventListener("click", async () => {
    try {
      await signOut(auth);
    } catch (error) {
      console.error("Error al cerrar sesion:", error);
    }
  });
};

const formatSectionId = (value) => {
  if (!value) return null;
  let sectionId = value.replace(/^#/, "");
  if (!sectionId.endsWith(SECTION_SUFFIX)) sectionId = `${sectionId}${SECTION_SUFFIX}`;
  return sectionId;
};

const navigateTo = (target, options = {}) => {
  const sectionId = formatSectionId(target);
  if (!sectionId) return;
  const section = byId(sectionId);
  if (!section) {
    console.warn("Seccion no encontrada:", sectionId);
    return;
  }
  dom.sections.forEach((el) => {
    const isActive = el.id === sectionId;
    el.classList.toggle("hidden", !isActive);
    el.classList.toggle("active-section", isActive);
  });
  const normalized = sectionId.replace(SECTION_SUFFIX, "");
  dom.navLinks.forEach((link) => {
    const href = (link.getAttribute("href") || "").replace(/^#/, "");
    const isActive = href === normalized;
    link.classList.toggle("active", isActive);
    link.setAttribute("aria-current", isActive ? "page" : "false");
  });
  document.querySelectorAll(".bottom-nav-link").forEach((link) => {
    const isActive = link.dataset.section === normalized;
    link.classList.toggle("active", isActive);
    if (isActive) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  if (!options.skipHashUpdate) {
    const nextHash = `#${normalized}`;
    if (window.location.hash !== nextHash) {
      window.location.hash = nextHash;
    }
  }
  if (normalized === "equipos") {
    loadTeamsDirectory();
    if (options.tab) {
      switchTeamsTab(options.tab);
    }
  }
  if (normalized === "crear") {
    handleCreateButtonState();
  }
  if (!options.keepMenuOpen && typeof closeMobileMenu === "function") {
    closeMobileMenu();
  }
  // Al cambiar de seccion empezar arriba (antes quedaba el scroll de la seccion anterior).
  window.scrollTo({ top: 0 });
};

window.navigateTo = navigateTo;

const setupNavigation = () => {
  const desktopQuery = typeof window.matchMedia === "function" ? window.matchMedia("(min-width: 769px)") : null;
  const isDesktopViewport = () => {
    if (desktopQuery) return desktopQuery.matches;
    return window.innerWidth >= 769;
  };
  const hideCreationForAdmin = () => {};
  const setMenuState = (open) => {
    const isDesktop = isDesktopViewport();
    if (!isDesktop && open) {
      const targetTop = Math.max((dom.layout?.offsetTop ?? 0) - 24, 0);
      if (typeof window !== "undefined" && typeof window.scrollTo === "function") {
        try {
          window.scrollTo({ top: targetTop, behavior: "smooth" });
        } catch (error) {
          window.scrollTo(0, targetTop);
        }
      }
    }
    dom.body?.classList.toggle("mobile-menu-open", open);
    dom.sidebar?.classList.toggle("is-open", open);
    dom.mobileMenuToggle?.setAttribute("aria-expanded", open ? "true" : "false");
    hideCreationForAdmin(open);
    if (dom.mobileSidebarBackdrop) {
      dom.mobileSidebarBackdrop.classList.toggle("hidden", !open);
      dom.mobileSidebarBackdrop.setAttribute("aria-hidden", open ? "false" : "true");
    }
    if (dom.sidebar) {
      if (!isDesktop) {
        if (open) {
          dom.sidebar.removeAttribute("inert");
        } else {
          dom.sidebar.setAttribute("inert", "true");
          // Mover el foco al botón de menú para evitar focos dentro de elementos ocultos
          if (dom.mobileMenuToggle && typeof dom.mobileMenuToggle.focus === "function") {
            dom.mobileMenuToggle.focus();
          }
        }
      } else {
        dom.sidebar.removeAttribute("inert");
      }
      dom.sidebar.setAttribute("aria-hidden", "false");
    }
    if (!isDesktop && open) {
      if (dom.sidebar) dom.sidebar.scrollTop = 0;
      if (typeof window !== "undefined" && typeof window.scrollTo === "function") {
        const target = Math.max((window.scrollY || window.pageYOffset || 0) - 120, 0);
        try {
          window.scrollTo({ top: target, behavior: "smooth" });
        } catch (error) {
          window.scrollTo(0, target);
        }
      }
    }
  };
  closeMobileMenu = () => setMenuState(false);
  // Solo "click": los celulares actuales lo disparan al tocar, y Enter/Espacio en un <button>
  // también. Manejar pointerup/keydown aparte hacía que el menú se abriera y cerrara en el mismo toque.
  const bindToggle = (element, handler) => {
    if (!element || typeof handler !== "function") return;
    element.addEventListener("click", (event) => {
      event.preventDefault();
      handler(event);
    });
  };
  bindToggle(dom.mobileMenuToggle, () => {
    const open = !dom.body?.classList.contains("mobile-menu-open");
    setMenuState(open);
  });
  bindToggle(dom.mobileMenuClose, () => setMenuState(false));
  bindToggle(dom.mobileSidebarBackdrop, () => setMenuState(false));
  const isOutsideSidebar = (target) => {
    if (!target || !dom.sidebar) return false;
    if (dom.sidebar.contains(target)) return false;
    if (dom.mobileMenuToggle?.contains(target)) return false;
    if (dom.mobileMenuClose?.contains(target)) return false;
    return true;
  };
  const bindOutsideClose = (eventName) => {
    document.addEventListener(eventName, (event) => {
      if (!dom.body?.classList.contains("mobile-menu-open")) return;
      if (!isDesktopViewport()) return;
      const target = event.target;
      if (isOutsideSidebar(target)) {
        setMenuState(false);
      }
    });
  };
  bindOutsideClose("click");
  bindOutsideClose("touchstart");
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      setMenuState(false);
      closePhoneModal();
    }
  });
  if (desktopQuery?.addEventListener) {
    desktopQuery.addEventListener("change", (event) => {
      if (event.matches) setMenuState(false);
    });
  } else if (desktopQuery?.addListener) {
    desktopQuery.addListener((event) => {
      if (event.matches) setMenuState(false);
    });
  }
  dom.navLinks.forEach((link) => {
    link.addEventListener("click", (event) => {
      const href = link.getAttribute("href") || "";
      if (!href.startsWith("#")) return;
      event.preventDefault();
      setMenuState(false);
      // Sin sesión las secciones están ocultas: llevar al registro en vez de no hacer nada.
      if (!auth?.currentUser) {
        showGlobalMessage("Creá tu cuenta o iniciá sesión para entrar.", "info");
        dom.registerForm?.scrollIntoView({ behavior: "smooth", block: "start" });
        return;
      }
      navigateTo(href.slice(1));
    });
  });
  setMenuState(false);
  window.addEventListener("hashchange", () => {
    const hash = window.location.hash.replace(/^#/, "");
    if (hash) navigateTo(hash, { skipHashUpdate: true });
  });
};

const showPhoneModalMessage = (text, type = "info") => {
  if (!dom.phoneModalMessage) return;
  dom.phoneModalMessage.textContent = text;
  dom.phoneModalMessage.className = "mensaje";
  dom.phoneModalMessage.classList.add(`mensaje-${type}`);
  dom.phoneModalMessage.classList.remove("hidden");
};

const openPhoneModal = () => {
  // Ya nos dio el teléfono al registrarse: no hacerlo escribir de nuevo.
  if (dom.phoneModalNumber && !dom.phoneModalNumber.value && currentUserPendingPhone) {
    dom.phoneModalNumber.value = currentUserPendingPhone.replace(/^\+549/, "");
  }
  dom.phoneModal?.classList.remove("hidden");
  dom.phoneModalMessage?.classList.add("hidden");
};

const closePhoneModal = () => {
  dom.phoneModal?.classList.add("hidden");
  dom.phoneModalMessage?.classList.add("hidden");
  dom.phoneModalCodeSection?.classList.add("hidden");
  if (dom.phoneModalCode) dom.phoneModalCode.value = "";
};

const checkPhoneAvailability = async (phoneNumber, excludeUid) => {
  const response = await callApiWithRetry("/auth/phone/check", {
    method: "POST",
    body: { phoneNumber, excludeUid },
    authRequired: false
  });
  return response?.available !== false && response?.disponible !== false;
};

const ensurePhoneRecaptcha = () => {
  if (phoneRecaptchaVerifier) return phoneRecaptchaVerifier;
  if (!auth) throw new Error("Auth no inicializado.");
  phoneRecaptchaVerifier = new RecaptchaVerifier(auth, "recaptcha-container", { size: "invisible" });
  return phoneRecaptchaVerifier;
};

const getMatchById = async (matchId) => {
  if (!matchId || !db) return null;
  const snap = await getDoc(doc(db, "matches", matchId));
  if (!snap.exists()) return null;
  return { id: snap.id, ...snap.data() };
};

const getTeamId = (team) => {
  if (!team || typeof team !== "object") return null;
  return team.id || team.teamId || null;
};

const ensureTeamDetails = async (teamIds = []) => {
  const missingIds = teamIds.filter((id) => id && !teamDetailsCache.has(id));
  if (!missingIds.length || !db) return;
  const snapshots = await Promise.all(missingIds.map((id) => getDoc(doc(db, "teams", id))));
  snapshots.forEach((snap) => {
    if (snap.exists()) {
      const data = snap.data();
      const memberPhones = Array.isArray(data.memberPhones) ? data.memberPhones.map((phone) => normalizeAnyPhone(phone)) : [];
      teamDetailsCache.set(snap.id, {
        memberNames: data.memberNames || [],
        memberPhones,
        captainPhone: normalizeAnyPhone(
          data.captainPhone ||
            data.captainPhoneNumber ||
            data.contactPhone ||
            (data.captain && (data.captain.phone || data.captain.phoneNumber))
        ),
        jerseyColor: data.jerseyColor,
        name: data.name
      });
    }
  });
};

const isUserAlreadyInMatch = (match) => {
  if (!match || !currentUserId) return false;
  if (match.teamA?.captainId === currentUserId || match.teamB?.captainId === currentUserId) return true;
  if ([match.teamA, match.teamB].some((t) => Array.isArray(t?.confirmedIds) && t.confirmedIds.includes(currentUserId))) return true;
  if ((userTeamsCache || []).some((t) => t.id && (t.id === match.teamA?.id || t.id === match.teamB?.id))) return true;
  const matchTeams = [match.teamA, match.teamB];
  const checkTeam = (team) => {
    if (!team) return false;
    const members = [
      team.memberIds,
      team.members,
      team.players?.map((p) => p?.uid || p?.userId || p?.id),
      team.roster?.map((p) => p?.uid || p?.userId || p?.id)
    ]
      .filter(Boolean)
      .flat();
    return members.some((id) => id === currentUserId);
  };
  if (matchTeams.some(checkTeam)) return true;
  if (Array.isArray(match.individualPlayers)) {
    return match.individualPlayers.some(
      (p) =>
        p?.uid === currentUserId ||
        p?.userId === currentUserId ||
        p?.id === currentUserId ||
        (p?.email && p.email === currentUserEmail)
    );
  }
  return false;
};

const setupPhoneVerification = () => {
  const bindOpen = (button) => button?.addEventListener("click", () => openPhoneModal());
  bindOpen(dom.phoneModalOpen);
  bindOpen(dom.phoneBlockerOpen);
  dom.phoneModalCancel?.addEventListener("click", () => closePhoneModal());

  dom.phoneModalSend?.addEventListener("click", async () => {
    if (!auth?.currentUser) {
      showPhoneModalMessage("Inicia sesion para continuar.", "error");
      return;
    }
    const normalizedPhone = normalizePhoneInput(dom.phoneModalNumber?.value || "");
    if (!normalizedPhone) {
      showPhoneModalMessage("Ingresa un numero valido.", "error");
      return;
    }
    const activeUid = currentUserId || auth.currentUser.uid;
    let available = false;
    try {
      available = await checkPhoneAvailability(normalizedPhone, activeUid);
    } catch (error) {
      console.error("No se pudo validar el telefono:", error);
      showPhoneModalMessage(error?.message || "No se pudo validar el telefono.", "error");
      return;
    }
    if (!available) {
      showPhoneModalMessage("Ese numero ya esta asociado a otra cuenta.", "error");
      return;
    }
    try {
      dom.phoneModalSend.disabled = true;
      showPhoneModalMessage("Preparando verificacion...", "info");
      await callApiWithRetry("/auth/phone/pending", {
        method: "POST",
        body: { phoneNumber: normalizedPhone }
      });
      currentUserPhone = normalizedPhone;
      updatePhoneDisplay();
      dom.phoneModalCodeSection?.classList.add("hidden");
      if (dom.phoneModalCode) dom.phoneModalCode.value = "";
      pendingPhoneNumber = normalizedPhone;
      showPhoneModalMessage("Enviando SMS de verificacion...", "info");
      const verifier = ensurePhoneRecaptcha();
      phoneConfirmationResult = await linkWithPhoneNumber(auth.currentUser, normalizedPhone, verifier);
      dom.phoneModalCodeSection?.classList.remove("hidden");
      showPhoneModalMessage("Codigo enviado. Revisa tus mensajes.", "info");
    } catch (error) {
      console.error("Error al enviar SMS:", error);
      pendingPhoneNumber = "";
      phoneConfirmationResult = null;
      let message = error?.message || "No pudimos enviar el codigo.";
      if (error?.code === "auth/credential-already-in-use") {
        message = "Ese numero ya esta verificado por otra cuenta.";
      } else if (error?.code === "auth/provider-already-linked") {
        message = "Tu cuenta ya tiene un numero verificado.";
      }
      showPhoneModalMessage(message, "error");
    } finally {
      dom.phoneModalSend.disabled = false;
    }
  });

  dom.phoneModalConfirm?.addEventListener("click", async () => {
    if (!auth?.currentUser) {
      showPhoneModalMessage("Inicia sesion para continuar.", "error");
      return;
    }
    if (!phoneConfirmationResult || !pendingPhoneNumber) {
      showPhoneModalMessage("Primero solicita un codigo.", "error");
      return;
    }
    const code = dom.phoneModalCode?.value?.trim() || "";
    if (code.length < 6) {
      showPhoneModalMessage("Ingresa el codigo completo.", "error");
      return;
    }
    dom.phoneModalConfirm.disabled = true;
    try {
      await phoneConfirmationResult.confirm(code);
      await auth.currentUser.reload().catch(() => {});
      await auth.currentUser.getIdToken(true);
      try {
        await callApiWithRetry("/auth/phone", {
          method: "POST",
          body: { phoneNumber: pendingPhoneNumber }
        });
      } catch (apiError) {
        console.error("Error al sincronizar telefono:", apiError);
      }
      currentUserPhone = auth.currentUser.phoneNumber || pendingPhoneNumber;
      pendingPhoneNumber = "";
      phoneConfirmationResult = null;
      updatePhoneDisplay();
      setPhoneGateState(true);
      hasLoadedInitialData = false;
      loadAllData(true).catch((err) => console.error("Error al recargar datos tras verificar telefono:", err));
      showPhoneModalMessage("Telefono verificado.", "exito");
      setTimeout(() => closePhoneModal(), 800);
      showGlobalMessage("Teléfono verificado.", "exito");
    } catch (error) {
      console.error("Error al confirmar SMS:", error);
      let message = error?.message || "El codigo no es valido.";
      if (error?.code === "auth/invalid-verification-code") {
        message = "El codigo ingresado no es correcto.";
      }
      showPhoneModalMessage(message, "error");
    } finally {
      dom.phoneModalConfirm.disabled = false;
    }
  });
};
const handleCreateButtonState = () => {
  const btn = dom.btnCrear;
  if (!btn) return;
  const teamId = dom.crearTeamSelect?.value;
  const dateTime = dom.crearFecha?.value;
  const tipoFutbol = dom.crearTipo?.value;
  const requiresPitch = tipoFutbol === "Futbol 7";
  const hasPitch = !requiresPitch || Boolean(dom.pitchSelect?.value);
  let leadTimeOk = true;
  let hasValidDate = false;

  if (dateTime) {
    const parsed = new Date(dateTime);
    if (!Number.isNaN(parsed.getTime())) {
      hasValidDate = true;
      leadTimeOk = parsed.getTime() - Date.now() >= 24 * 60 * 60 * 1000;
      if (!leadTimeOk) {
        showFieldError(dom.errorFecha, dom.crearFecha, "Anticipación mínima: al menos 24 horas antes.");
      } else {
        clearFieldError(dom.errorFecha, dom.crearFecha);
      }
    } else {
      showFieldError(dom.errorFecha, dom.crearFecha, "Formato de fecha inválido.");
    }
  } else {
    clearFieldError(dom.errorFecha, dom.crearFecha);
  }

  if (teamId) {
    clearFieldError(dom.errorCrearEquipo, dom.crearTeamSelect);
  }
  if (tipoFutbol) {
    clearFieldError(dom.errorTipoFutbol, dom.crearTipo);
  }
  if (hasPitch && requiresPitch) {
    clearFieldError(dom.errorLugarPartido, dom.pitchSelect);
  }

  updateMatchPreview();

  const canSubmit = Boolean(teamId && hasValidDate && tipoFutbol && hasPitch && leadTimeOk);
  btn.disabled = !canSubmit;
  if (!leadTimeOk) {
    btn.title = "Debes crear el partido con al menos 24 horas de anticipación";
  } else {
    btn.removeAttribute("title");
  }
};

// Al elegir cancha + horario, avisar si el turno está libre (lo gestionan las canchas en /turnos.html).
let slotCheckTimer = null;
const checkPitchSlot = () => {
  clearTimeout(slotCheckTimer);
  const pitchId = dom.pitchSelect?.value;
  const dateTime = dom.crearFecha?.value;
  const detail = byId("slot-status");
  if (!detail) return;
  if (!pitchId || !dateTime) {
    detail.classList.add("hidden");
    return;
  }
  slotCheckTimer = setTimeout(async () => {
    try {
      const r = await callApiWithRetry(`/partidos/pitches/${encodeURIComponent(pitchId)}/disponible?dateTime=${encodeURIComponent(dateTime)}`);
      detail.textContent = r?.disponible ? "✓ Turno libre en esa cancha." : `✗ ${r?.motivo || "Ese turno no está disponible."}`;
      detail.classList.toggle("slot-busy", !r?.disponible);
      detail.classList.toggle("slot-free", Boolean(r?.disponible));
      detail.classList.remove("hidden");
    } catch {
      detail.classList.add("hidden");
    }
  }, 350);
};

// Turnos por hora: el día y la hora se eligen por separado y se combinan en #fecha ("YYYY-MM-DDTHH:00").
const syncSlotValue = () => {
  const day = byId("fecha-dia")?.value;
  const hour = byId("fecha-hora")?.value;
  if (!dom.crearFecha) return;
  dom.crearFecha.value = day && hour ? `${day}T${hour}` : "";
  dom.crearFecha.dispatchEvent(new Event("input", { bubbles: true }));
  dom.crearFecha.dispatchEvent(new Event("change", { bubbles: true }));
};

// Horas para elegir: con cancha aliada, solo las que abre (y las ocupadas deshabilitadas); sin cancha, de 8 a 23.
const refreshHourOptions = async () => {
  const select = byId("fecha-hora");
  const day = byId("fecha-dia")?.value;
  if (!select) return;
  const previous = select.value;
  const pitchId = dom.pitchSelect?.value;
  let hours = [];
  if (pitchId && day) {
    try {
      const r = await callApiWithRetry(`/partidos/pitches/${encodeURIComponent(pitchId)}/dia?date=${day}`);
      hours = (r?.horas || []).map((h) => ({ value: h.hora, free: h.libres > 0 }));
    } catch {
      hours = [];
    }
  }
  if (!hours.length) {
    for (let h = 8; h <= 23; h += 1) hours.push({ value: `${String(h).padStart(2, "0")}:00`, free: true });
  }
  select.innerHTML = '<option value="">Hora</option>' + hours
    .map((h) => `<option value="${h.value}" ${h.free ? "" : "disabled"}>${h.value}${h.free ? "" : " · ocupado"}</option>`)
    .join("");
  select.value = hours.some((h) => h.value === previous && h.free) ? previous : "";
  syncSlotValue();
};

const setupCreateMatchForm = () => {
  const dayInput = byId("fecha-dia");
  if (dayInput) {
    const pad = (num) => String(num).padStart(2, "0");
    const minDate = new Date(Date.now() + 24 * 60 * 60 * 1000);
    dayInput.min = `${minDate.getFullYear()}-${pad(minDate.getMonth() + 1)}-${pad(minDate.getDate())}`;
    dayInput.addEventListener("change", refreshHourOptions);
    byId("fecha-hora")?.addEventListener("change", syncSlotValue);
    refreshHourOptions();
  }
  if (dom.crearPartidoForm) {
    dom.crearPartidoForm.addEventListener("submit", (event) => {
      event.preventDefault();
      handleCreateMatch();
    });
  } else {
    dom.btnCrear?.addEventListener("click", handleCreateMatch);
  }
  ["crearPartidoConEquipo", "fecha", "tipoFutbol"].forEach((id) => {
    const el = byId(id);
    el?.addEventListener("change", handleCreateButtonState);
    el?.addEventListener("input", handleCreateButtonState);
  });
  dom.crearTipo?.addEventListener("change", () => {
    syncPitchSection();
    handleCreateButtonState();
  });
  dom.pitchSelect?.addEventListener("change", () => {
    refreshHourOptions();
    checkPitchSlot();
  });
  dom.crearFecha?.addEventListener("change", checkPitchSlot);
  dom.pitchSelect?.addEventListener("change", () => {
    updatePitchDetail();
    handleCreateButtonState();
  });
  syncPitchSection();
  handleCreateButtonState();
  prefetchPitchOptions();
};

const deleteMyAccount = async () => {
  if (!auth?.currentUser) return;
  const typed = window.prompt("Esto borra tu cuenta de Mi Potrero para siempre.\nEscribí ELIMINAR para confirmar:");
  if (typed === null) return;
  if (typed.trim().toUpperCase() !== "ELIMINAR") {
    showGlobalMessage("No escribiste ELIMINAR. Tu cuenta sigue activa.", "info");
    return;
  }
  dom.deleteAccountButton.disabled = true;
  try {
    await callApiWithRetry("/auth/account", { method: "DELETE", body: { confirm: "ELIMINAR" } });
    await signOut(auth).catch(() => {});
    showGlobalMessage("Tu cuenta fue eliminada. ¡Gracias por jugar con Mi Potrero!", "exito");
  } catch (error) {
    console.error("Error al eliminar cuenta:", error);
    showGlobalMessage(error?.data?.mensaje || "No se pudo eliminar la cuenta.", "error");
  } finally {
    dom.deleteAccountButton.disabled = false;
  }
};

// Acciones de tarjetas (se delegan porque las tarjetas se re-renderizan seguido).
const setupCardActions = () => {
  document.addEventListener("click", async (event) => {
    const leaveBtn = event.target.closest(".btn-leave-team");
    const cancelBtn = event.target.closest(".btn-cancel-match");
    const leaveMatchBtn = event.target.closest(".btn-leave-match");
    const editTeamBtn = event.target.closest(".btn-edit-team");
    if (!leaveBtn && !cancelBtn && !leaveMatchBtn && !editTeamBtn) return;

    if (editTeamBtn) {
      const team = (userTeamsCache || []).find((t) => t.id === editTeamBtn.dataset.teamId);
      startTeamEdit(team);
      return;
    }

    if (leaveMatchBtn) {
      const kind = leaveMatchBtn.dataset.kind;
      const question = kind === "request"
        ? "¿Cancelar tu solicitud para este partido?"
        : kind === "team"
        ? "¿Bajar a tu equipo del partido? El partido vuelve a buscar rival y avisamos al organizador.\nSi pagaron online: con 24 h o más de anticipación se les devuelve; con menos, no."
        : "¿Bajarte del partido? Se libera tu lugar y avisamos al organizador.\nSi pagaste online: con 24 h o más de anticipación te lo devolvemos; con menos, no.";
      if (!window.confirm(question)) return;
      leaveMatchBtn.disabled = true;
      try {
        const result = await callApiWithRetry("/partidos/leave", { method: "POST", body: { matchId: leaveMatchBtn.dataset.matchId } });
        showGlobalMessage(result?.mensaje || "Listo.", "exito");
      } catch (error) {
        showGlobalMessage(error?.data?.mensaje || "No se pudo completar.", "error");
        leaveMatchBtn.disabled = false;
      }
      return;
    }

    if (leaveBtn) {
      const { teamId, teamName, owner, members } = leaveBtn.dataset;
      const alone = Number(members) <= 1;
      const warning = alone
        ? "Sos el único integrante: el equipo se va a eliminar."
        : owner
        ? "Sos el capitán: la capitanía pasa a otro integrante."
        : "Vas a dejar de ser parte del plantel.";
      if (!window.confirm(`¿Salir de ${teamName}?\n${warning}`)) return;
      leaveBtn.disabled = true;
      try {
        const result = await callApiWithRetry("/equipos/leave", { method: "POST", body: { teamId } });
        showGlobalMessage(result?.mensaje || "Saliste del equipo.", "exito");
        await loadUserTeamsForProfile(true);
        loadTeamsDirectory(true);
      } catch (error) {
        showGlobalMessage(error?.data?.mensaje || "No se pudo salir del equipo.", "error");
        leaveBtn.disabled = false;
      }
      return;
    }

    if (!window.confirm("¿Cancelar este partido? Vamos a avisar al rival y a los jugadores anotados.\nA quienes pagaron online se les devuelve el pago completo.")) return;
    cancelBtn.disabled = true;
    try {
      const result = await callApiWithRetry("/partidos/cancel", { method: "POST", body: { matchId: cancelBtn.dataset.matchId } });
      showGlobalMessage(result?.mensaje || "Partido cancelado.", "exito");
    } catch (error) {
      showGlobalMessage(error?.data?.mensaje || "No se pudo cancelar el partido.", "error");
      cancelBtn.disabled = false;
    }
  });
};

const setupProfileForm = () => {
  dom.profileForm?.addEventListener("submit", saveProfileExtras);
  dom.deleteAccountButton?.addEventListener("click", deleteMyAccount);
  dom.profilePhotoInput?.addEventListener("change", handleProfilePhotoSelected);
};

const postFirebaseConfigToServiceWorker = async (registration) => {
  if (!registration || !firebaseConfig) return null;
  const target = registration.active || registration.waiting || registration.installing;
  if (!target) return null;
  try {
    target.postMessage({ type: "FIREBASE_CONFIG", payload: firebaseConfig });
  } catch (error) {
    console.warn("No se pudo enviar la config de Firebase al service worker:", error);
  }
  return registration;
};

const registerMessagingServiceWorker = async () => {
  if (!('serviceWorker' in navigator)) return null;
  try {
    const registration = await navigator.serviceWorker.register('./service-worker.js', {
      updateViaCache: 'none'
    });
    await postFirebaseConfigToServiceWorker(registration);
    return registration;
  } catch (error) {
    console.warn('No se pudo registrar el SW de messaging:', error);
    return null;
  }
};

const resolveMessagingRegistration = async () => {
  if (!('serviceWorker' in navigator)) return null;
  if (messagingSwRegistration) {
    await postFirebaseConfigToServiceWorker(messagingSwRegistration);
    return messagingSwRegistration;
  }
  let registration = await navigator.serviceWorker.getRegistration();
  if (!registration && navigator.serviceWorker?.ready) {
    try {
      registration = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise((resolve) => setTimeout(() => resolve(null), 3000))
      ]);
    } catch {
      registration = null;
    }
  }
  if (!registration) {
    registration = await registerMessagingServiceWorker();
  }
  if (registration) {
    messagingSwRegistration = registration;
    await postFirebaseConfigToServiceWorker(registration);
  }
  return messagingSwRegistration;
};

const getNotificationPermission = () => {
  if (typeof Notification === "undefined") return "unsupported";
  return Notification.permission || "default";
};

const updateNotificationPermissionLabel = () => {
  if (!dom.notificationPermissionLabel) return;
  const status = getNotificationPermission();
  let text = "Sin activar";
  if (status === "granted") text = "Activadas";
  else if (status === "denied") text = "Bloqueadas";
  else if (status === "unsupported") text = "No soportadas";
  dom.notificationPermissionLabel.textContent = text;
};

const requestNotificationPermission = async () => {
  if (typeof Notification === "undefined") {
    showGlobalMessage("Tu navegador no soporta notificaciones push.", "info");
    return null;
  }
  if (typeof window !== "undefined" && !window.isSecureContext) {
    showGlobalMessage("Activa notificaciones solo desde HTTPS o la PWA instalada.", "info");
    return null;
  }
  if (!messaging || !messaging.vapidKey) {
    showGlobalMessage("Configura la clave VAPID para habilitar notificaciones.", "info");
    return null;
  }
  try {
    const result = await Notification.requestPermission();
    if (result !== "granted") {
      updateNotificationPermissionLabel();
      showGlobalMessage("No se activaron las notificaciones.", "info");
      return null;
    }
    const registration = await resolveMessagingRegistration();
    if (!registration) {
      showGlobalMessage("No se pudo preparar el service worker de notificaciones.", "info");
      return null;
    }
    const token = await getToken(messaging, {
      vapidKey: messaging.vapidKey,
      serviceWorkerRegistration: registration || undefined
    });
    if (token) {
      messagingToken = token;
      localStorage.setItem(NOTIFICATION_PREF_KEY, "granted");
      await callApiWithRetry("/auth/push-token", {
        method: "POST",
        body: { token }
      });
      showGlobalMessage("Notificaciones activadas. Recibirás avisos en tu dispositivo.", "exito");
    }
    return token;
  } catch (error) {
    console.error("No se pudo solicitar permiso de notificaciones:", error);
    showGlobalMessage("No se pudo activar notificaciones.", "error");
    return null;
  } finally {
    updateNotificationPermissionLabel();
  }
};


const setupNotificationPreference = () => {
  updateNotificationPermissionLabel();
  const canUse =
    typeof Notification !== "undefined" &&
    (typeof window === "undefined" || window.isSecureContext) &&
    messaging &&
    messaging.vapidKey;
  if (dom.enableNotificationsButton) {
    dom.enableNotificationsButton.disabled = !canUse;
    dom.enableNotificationsButton.addEventListener("click", () => {
      requestNotificationPermission();
    });
  }
  if (getNotificationPermission() === "granted" && !messagingToken) {
    requestNotificationPermission().catch((error) =>
      console.warn("No se pudo reactivar token de notificaciones:", error)
    );
  }
  if (messaging) {
    onMessage(messaging, (payload) => {
      if (payload?.notification?.title) {
        showGlobalMessage(payload.notification.title, "info");
      }
    });
  }
};

// Verificación de email: se manda al registrarse y se puede reenviar. No bloquea nada.
const sendVerificationEmail = async ({ silent = false } = {}) => {
  const user = auth?.currentUser;
  if (!user || user.emailVerified) return;
  try {
    auth.languageCode = "es";
    await sendEmailVerification(user);
    if (!silent) showGlobalMessage("Te reenviamos el mail. Revisá también spam.", "exito");
  } catch (error) {
    console.warn("No se pudo enviar el mail de verificación:", error);
    if (!silent) {
      const msg = error?.code === "auth/too-many-requests"
        ? "Ya te mandamos varios mails. Esperá unos minutos."
        : "No pudimos enviar el mail. Probá más tarde.";
      showGlobalMessage(msg, "error");
    }
  }
};

const updateEmailVerifyNotice = async () => {
  const notice = byId("email-verify-notice");
  const user = auth?.currentUser;
  if (!notice) return;
  const usesPassword = Boolean(user?.providerData?.some((p) => p.providerId === "password"));
  if (user && usesPassword && !user.emailVerified) {
    // Si ya tocó el link del mail, reload() trae el estado nuevo.
    try { await user.reload(); } catch {}
  }
  const pending = Boolean(user && usesPassword && !auth.currentUser.emailVerified);
  notice.classList.toggle("hidden", !pending);
};

// Mientras escribe el nombre, avisar si ya está usado (evita llegar al final y que falle).
const setupUsernameCheck = () => {
  const input = dom.registerName;
  const hint = byId("reg-nombre-hint");
  if (!input || !hint) return;
  let timer = null;
  let lastAsked = "";
  input.addEventListener("input", () => {
    clearTimeout(timer);
    const value = input.value.trim();
    hint.className = "name-hint";
    if (value.length < 3) {
      hint.textContent = "";
      return;
    }
    hint.textContent = "Revisando...";
    timer = setTimeout(async () => {
      lastAsked = value;
      try {
        const result = await callApiWithRetry("/auth/name/check", { method: "POST", body: { nombre: value }, authRequired: false });
        if (lastAsked !== input.value.trim()) return;
        hint.textContent = result?.disponible ? "✓ Disponible" : result?.motivo || "No disponible";
        hint.className = `name-hint ${result?.disponible ? "is-ok" : "is-error"}`;
      } catch {
        hint.textContent = "";
      }
    }, 450);
  });
};

const setupPrivacyBanner = () => {
  const readConsent = () => {
    try { return localStorage.getItem(PRIVACY_CONSENT_KEY); } catch { return null; }
  };
  const saveConsent = (value) => {
    try { localStorage.setItem(PRIVACY_CONSENT_KEY, value); } catch { /* modo privado: solo esta visita */ }
  };
  // body.privacy-open deja espacio abajo para que el banner no tape botones en celular.
  const setOpen = (open) => {
    dom.privacyBanner?.classList.toggle("hidden", !open);
    document.body.classList.toggle("privacy-open", open);
  };
  setOpen(readConsent() !== "accepted");
  dom.acceptPrivacy?.addEventListener("click", () => {
    saveConsent("accepted");
    setOpen(false);
    showGlobalMessage("Preferencias de privacidad guardadas.", "info");
  });
  dom.rejectPrivacy?.addEventListener("click", () => {
    saveConsent("later");
    setOpen(false);
  });
};

const setupAuthObserver = () => {
  onAuthStateChanged(auth, async (user) => {
    cleanupRealtime();
    if (user) {
      currentUserId = user.uid;
      currentUserEmail = user.email || null;
      currentUserName = user.displayName || user.email || "Jugador";
      currentUserPhone = user.phoneNumber || null;
      currentUserPhotoUrl = user.photoURL || null;
      await setAdminFromUser(user);
      updateProfileCard({ nombre: currentUserName, photoUrl: currentUserPhotoUrl });
      updatePhoneDisplay();
      toggleAppView(true);
      await refreshProfile();
      updateEmailVerifyNotice();
      callApiWithRetry("/turnos/mis-canchas")
        .then((r) => byId("link-turnos")?.classList.toggle("hidden", !(r?.canchas?.length)))
        .catch(() => byId("link-turnos")?.classList.add("hidden"));
      hasLoadedInitialData = false;
      await loadAllData(true);
    } else {
      currentUserId = null;
      currentUserEmail = null;
      currentUserName = null;
      currentUserPhone = null;
      currentUserAge = null;
      currentUserPhotoUrl = null;
      userTeamsCache = [];
      hasLoadedInitialData = false;
      await setAdminFromUser(null);
      toggleAppView(false);
      loadPublicMatches();
      navigateTo("explorar-section", { skipHashUpdate: true });
      if (dom.teamsDirectory) {
        dom.teamsDirectory.innerHTML = '<p>Inicia sesion para ver los equipos.</p>';
      }
      updateProfilePhotoPreview(null);
      if (dom.profileAge) dom.profileAge.value = "";
      if (dom.explorarUserName) dom.explorarUserName.textContent = "Jugador";
    }
  });
};

const initApp = () => {
  initFirebase();
  cacheDom();
  setupNavigation();
  setupAuthForms();
  setupCreateTeamForm();
  setupTeamsViewSwitch();
  setupTeamsFilters();
  setupTeamModals();
  setupProfileForm();
  setupCardActions();
  setupPlayerProfiles();
  setupProfileChips();
  setupNotifPanel();
  setupUsernameCheck();
  byId("btn-resend-verification")?.addEventListener("click", () => sendVerificationEmail());
  setupPhoneVerification();
  setupCreateMatchForm();
  setupNotificationPreference();
  setupPrivacyBanner();
  setupAuthObserver();
  setupPartidosViewSwitch();
  setupPartidosFilters();
  const initialRoute = window.location.hash ? window.location.hash.slice(1) : "explorar";
  navigateTo(initialRoute, { skipHashUpdate: true });
};

document.addEventListener("DOMContentLoaded", () => {
  try {
    initApp();
  } catch (error) {
    console.error("No se pudo inicializar la app:", error);
    showGlobalMessage(error.message || "No se pudo inicializar la aplicacion.", "error");
  }
});





