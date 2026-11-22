/**
 * Denná otázka – webový klient (Firebase Auth Google + Firestore).
 * Používa Firebase compat cez klasické <script> z CDN (funguje aj pri otvorení súboru z disku, kde ES moduly zlyhávajú).
 */
/* global firebase */

/** Rovnaký Firebase projekt ako Android appka (google-services.json → quizbrothers-cbc89). Rezervácia na webe ostáva na projekte quizbrothers-rezervacia. */
const firebaseConfig = {
  apiKey: 'AIzaSyAwSLlzVdjhHB1FQxmizBrkmBk5-Y_z318',
  authDomain: 'quizbrothers-cbc89.firebaseapp.com',
  databaseURL: 'https://quizbrothers-cbc89-default-rtdb.europe-west1.firebasedatabase.app',
  projectId: 'quizbrothers-cbc89',
  storageBucket: 'quizbrothers-cbc89.firebasestorage.app',
  messagingSenderId: '969134044728',
  appId: '1:969134044728:web:d8f1281b09c42024ecd8cd',
  measurementId: 'G-8M8C5XR0DD'
};

if (typeof firebase === 'undefined') {
  const el = document.getElementById('daily-status');
  if (el) {
    el.textContent =
      'Firebase sa nenačítal. Skús obnoviť stránku alebo ju otvoriť cez internet (nie file:// z disku bez skriptov).';
  }
  throw new Error('Firebase SDK missing');
}

if (!firebase.apps.length) {
  firebase.initializeApp(firebaseConfig);
}

/**
 * Firebase App Check (reCAPTCHA) – musí byť pred prvým Firestore/Auth požiadavkom.
 * Skript: vendor/firebase/firebase-app-check-compat.js (10.14.1).
 * Override: window.QB_APPCHECK_SITE_KEY, vypnutie window.QB_APPCHECK_OFF === true
 * reCAPTCHA v3 (predvolene): window.QB_APPCHECK_USE_ENTERPRISE = false alebo nenastavené
 * reCAPTCHA Enterprise: window.QB_APPCHECK_USE_ENTERPRISE = true
 */
(function initWebAppCheck() {
  if (typeof window !== 'undefined' && window.QB_APPCHECK_OFF === true) return;
  if (typeof firebase.appCheck !== 'function') {
    console.warn('[QuizBrothers] App Check: chýba firebase-app-check-compat.js');
    return;
  }
  const siteKey =
    (typeof window.QB_APPCHECK_SITE_KEY === 'string' && window.QB_APPCHECK_SITE_KEY.trim()) ||
    '6Lci_cAsAAAAAL9VrBYxUUlUCVYw9gEyUPqy6Q8T';
  const useEnterprise =
    typeof window.QB_APPCHECK_USE_ENTERPRISE === 'boolean'
      ? window.QB_APPCHECK_USE_ENTERPRISE
      : false;
  try {
    if (useEnterprise && firebase.appCheck.ReCaptchaEnterpriseProvider) {
      firebase
        .appCheck()
        .activate(new firebase.appCheck.ReCaptchaEnterpriseProvider(siteKey), true);
    } else {
      firebase.appCheck().activate(siteKey, true);
    }
  } catch (e) {
    console.warn('[QuizBrothers] App Check activate zlyhal:', e);
  }
})();

const auth = firebase.auth();
auth.setPersistence(firebase.auth.Auth.Persistence.LOCAL).catch(() => {});
const db = firebase.firestore();
try {
  const mode = window.QB_FIRESTORE_LONG_POLL;
  if (mode !== 'off' && mode !== 'none') {
    if (mode === 'force') {
      db.settings({ experimentalForceLongPolling: true, merge: true });
    } else {
      /* Predvolene auto: forced long polling na prvom spojení často čaká desiatky sekúnd (vyzerá ako „zaseknuté“ prihlásenie). */
      db.settings({ experimentalAutoDetectLongPolling: true, merge: true });
    }
  }
} catch (e) {
  /* merge alebo settings nie je v danej verzii / už boli požiadavky */
}
db.enableNetwork().catch(() => {});
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    db.enableNetwork().catch(() => {});
  });
}
const FieldValue = firebase.firestore.FieldValue;
const googleProvider = new firebase.auth.GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

const TZ = 'Europe/Bratislava';
/** Cloud Functions región projektu (Callable getLeaderboardRealtime) – zhodné s settings.json / deploy. */
const FUNCTIONS_REGION_DEFAULT = 'us-central1';
/** Musí sedieť s MIN_WEB_DAILY_VERSION v Cloud Function registerDailyClient. */
const DAILY_CLIENT_WEB_VERSION = '2026-05-31';
const DAILY_CLIENT_SCHEMA_VERSION = 2;
const LEADERBOARD_MAX = 50;
/** Poradie záložiek rebríčkov – musí sedieť s data-lb v HTML (swipe vľavo = ďalšia) */
const PROFILE_WORLD = '__world__';
// Release switch; deliberately off. Not Remote Config.
const LOCATION_LEADERBOARDS_ENABLED = false;
function leaderboardScopes(profileLocation, enabled = LOCATION_LEADERBOARDS_ENABLED) {
  const location = String(profileLocation || '').trim() || PROFILE_WORLD;
  return enabled && location !== PROFILE_WORLD ? [location, PROFILE_WORLD] : [PROFILE_WORLD];
}
const locationLeaderboardCache = new Map();
let locationLeaderboardOwner = '';
const locationScopeError = () => getDailyQuestionContentLanguage() === 'sk'
  ? 'Nepodarilo sa načítať rebríček lokácie. Skús to znova.'
  : 'Could not load this location’s leaderboard. Please try again.';

async function loadLocationLeaderboard(location) {
  const uid = state.user?.uid || '';
  const key = `${uid}|${todayStringBratislava()}|${location}`;
  if (locationLeaderboardOwner !== uid) { locationLeaderboardCache.clear(); locationLeaderboardOwner = uid; }
  const cached = locationLeaderboardCache.get(key);
  if (cached && Date.now() - cached.at < 120000) return cached.payload;
  const result = await firebase.app().functions((typeof window.QB_FUNCTIONS_REGION === 'string' && window.QB_FUNCTIONS_REGION.trim()) || FUNCTIONS_REGION_DEFAULT).httpsCallable('getLeaderboardRealtime')({ location });
  if (!result.data || result.data.scope !== location) throw new Error('Invalid leaderboard scope');
  if (state.user?.uid === uid) locationLeaderboardCache.set(key, { at: Date.now(), payload: result.data });
  return result.data;
}

function renderLeaderboardScopeControl() {
  const wrap = $('lb-scope');
  if (!wrap) return;
  wrap.replaceChildren();
  const visible = LOCATION_LEADERBOARDS_ENABLED && !['badges', 'myteam'].includes(state.lbTab);
  wrap.classList.toggle('hidden', !visible);
  if (!visible) return;
  for (const scope of leaderboardScopes(state.profile.location)) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn ' + (state.lbScope === scope ? 'btn-primary' : 'btn-secondary');
    button.textContent = assignmentLabel(scope);
    button.setAttribute('aria-pressed', String(state.lbScope === scope));
    button.onclick = async () => {
      state.lbScope = scope;
      state.lbScopeGeneration++;
      renderLeaderboardScopeControl();
      await renderLeaderboardTab(state.lbTab);
    };
    wrap.appendChild(button);
  }
}

const PROFILE_NONE = '__none__';
const hasProfileTeam = (value) => !!String(value || '').trim() && value !== PROFILE_NONE;
const assignmentLabel = (value) => value === PROFILE_WORLD
  ? (getDailyQuestionContentLanguage() === 'sk' ? 'Svet' : 'World')
  : value === PROFILE_NONE
    ? (getDailyQuestionContentLanguage() === 'sk' ? 'Bez tímu' : 'No team') : value;
const noTeamHint = () => getDailyQuestionContentLanguage() === 'sk'
  ? 'Nemáš vybraný tím. Môžeš si ho zvoliť v profile.'
  : 'You have no team selected. You can choose one in your profile.';
let profileEditBase = null;

const LB_TAB_ORDER = ['day', 'week', 'month', 'streak', 'badges', 'myteam'];
const DEFAULT_TIMER_SEC = 15;
/** Rovnaký rozsah ako v Android appke (avatar_0 … avatar_230 v drawable). */
const AVATAR_MAX_INDEX = 230;

/**
 * Denná otázka má zatiaľ slovenský a anglický obsah.
 * Čeština používa slovenský obsah; ostatné jazyky anglický fallback.
 */
function resolveDailyQuestionContentLanguage(languageCode) {
  const baseCode = String(languageCode || 'en')
    .trim()
    .replace(/_/g, '-')
    .split('-', 1)[0]
    .toLowerCase();
  return baseCode === 'sk' || baseCode === 'cs' ? 'sk' : 'en';
}

const DAILY_QUESTION_LANGUAGE_LABELS = { sk: 'Slovenčina', en: 'English' };

function normalizeDailyQuestionLanguage(value) {
  return value === 'sk' || value === 'en' ? value : '';
}

function defaultDailyQuestionLanguage(location) {
  if (String(location || '').trim().toLowerCase() === 'lukias') return 'sk';
  const browserLanguage =
    typeof navigator !== 'undefined' && Array.isArray(navigator.languages) && navigator.languages.length
      ? navigator.languages[0]
      : typeof navigator !== 'undefined'
        ? navigator.language
        : 'en';
  return resolveDailyQuestionContentLanguage(browserLanguage);
}

function getDailyQuestionContentLanguage() {
  return state.profile.daily_question_language || defaultDailyQuestionLanguage(state.profile.location);
}

function updateAutomaticLanguageLabel() {
  const language = defaultDailyQuestionLanguage($('pf-location').value);
  $('pf-daily-language-auto').textContent = `Automaticky (${DAILY_QUESTION_LANGUAGE_LABELS[language]})`;
}

let avatarPickerBuilt = false;

function getAvatarBase() {
  const u = typeof window.QB_AVATAR_BASE === 'string' && window.QB_AVATAR_BASE.trim();
  return u ? u.replace(/\/?$/, '/') : '/drawable/';
}

function bindAvatarImg(img, index) {
  if (!img) return;
  const n = Math.max(0, Math.min(AVATAR_MAX_INDEX, index));
  const base = getAvatarBase();
  const png = `${base}avatar_${n}.png`;
  img.alt = `Avatar ${n}`;
  img.onerror = () => {
    img.onerror = null;
    img.src =
      'data:image/svg+xml,' +
      encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect fill="#e8e9ef" width="64" height="64"/><text x="32" y="38" text-anchor="middle" font-size="14" font-weight="700" fill="#222454">${n}</text></svg>`
      );
  };
  img.src = png;
}

function buildAvatarPicker() {
  const wrap = $('pf-avatar-picker');
  if (!wrap || avatarPickerBuilt) return;
  for (let i = 0; i <= AVATAR_MAX_INDEX; i++) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'daily-avatar-btn';
    btn.dataset.avatarIndex = String(i);
    btn.setAttribute('aria-label', `Avatar ${i}`);
    const img = document.createElement('img');
    img.loading = 'lazy';
    img.decoding = 'async';
    bindAvatarImg(img, i);
    btn.appendChild(img);
    btn.addEventListener('click', () => selectAvatarIndex(i));
    wrap.appendChild(btn);
  }
  avatarPickerBuilt = true;
  syncAvatarPickerSelection();
}

function syncAvatarPickerSelection() {
  if (!avatarPickerBuilt) return;
  const v = Math.max(0, Math.min(AVATAR_MAX_INDEX, parseInt($('pf-avatar-index').value, 10) || 0));
  document.querySelectorAll('.daily-avatar-btn').forEach((btn) => {
    const idx = parseInt(btn.dataset.avatarIndex, 10);
    btn.classList.toggle('daily-avatar-btn--selected', idx === v);
  });
}

function selectAvatarIndex(i) {
  const n = Math.max(0, Math.min(AVATAR_MAX_INDEX, i));
  $('pf-avatar-index').value = String(n);
  state.profile.avatar_index = n;
  syncAvatarPickerSelection();
  bindAvatarImg($('pf-avatar-preview'), n);
}

function updateHubProfileAvatar() {
  bindAvatarImg($('hub-profile-avatar'), state.profile.avatar_index || 0);
}

function $(id) {
  return document.getElementById(id);
}

function todayStringBratislava() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
}

function yearMonthBratislava() {
  return todayStringBratislava().slice(0, 7);
}

function dayOfMonthBratislava() {
  const d = parseInt(todayStringBratislava().slice(8, 10), 10);
  return Number.isFinite(d) ? d : 1;
}

/** Počet dní v mesiaci yyyy-MM (rovnaká logika ako v Android QuizViewModel). */
function daysInMonthForYearMonth(ym) {
  const parts = String(ym).split('-');
  const y = parseInt(parts[0], 10);
  const mo = parseInt(parts[1], 10);
  if (!Number.isFinite(y) || !Number.isFinite(mo) || mo < 1 || mo > 12) return 31;
  return new Date(y, mo, 0).getDate();
}

function isValidDailyOrder(order, dim) {
  if (!Array.isArray(order) || order.length < dim || dim < 1) return false;
  const slice = order.slice(0, dim).map((n) => Number(n));
  if (slice.some((n) => !Number.isFinite(n) || n < 1 || n > dim)) return false;
  return new Set(slice).size === dim;
}

function stripOptionPrefix(text) {
  return String(text).replace(/^[A-D]:\s*/i, '').trim();
}

function buildOptionsList(optionsRaw) {
  if (!Array.isArray(optionsRaw) || optionsRaw.length === 0) return [];
  const list = [];
  const letterAt = () => String.fromCharCode(65 + list.length);
  optionsRaw.forEach((option, index) => {
    if (option && typeof option === 'object' && !Array.isArray(option)) {
      const oa = option.option_a;
      const ob = option.option_b;
      if (oa != null && oa !== '') list.push({ letter: letterAt(), text: stripOptionPrefix(String(oa)) });
      if (ob != null && ob !== '') list.push({ letter: letterAt(), text: stripOptionPrefix(String(ob)) });
    } else if (typeof option === 'string') {
      list.push({ letter: String.fromCharCode(65 + index), text: stripOptionPrefix(option) });
    }
  });
  return list;
}

function parseQuestionData(data) {
  if (!data || typeof data.question !== 'string') return null;
  const options = buildOptionsList(data.options);
  if (options.length === 0) return null;
  const points = data.points != null ? Number(data.points) : 1;
  const correct = Array.isArray(data.correct_answers)
    ? data.correct_answers.map((x) => String(x).toUpperCase())
    : ['A'];
  const timeSec = data.time != null ? Math.max(1, Number(data.time)) : DEFAULT_TIMER_SEC;
  const explanation = data.explanation != null ? String(data.explanation) : '';
  return {
    question: data.question,
    points: Number.isFinite(points) ? points : 1,
    correct_answers: correct,
    time: timeSec,
    explanation,
    optionsFlat: options
  };
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function parseLeaderboardEntries(docSnap) {
  if (!docSnap.exists) return [];
  const entries = docSnap.data().entries;
  if (!Array.isArray(entries)) return [];
  return entries
    .map((item, index) => {
      const map = item && typeof item === 'object' ? item : null;
      if (!map) return null;
      const nickname = String(map.nickname || '').trim();
      if (!nickname) return null;
      const points = map.points != null ? Number(map.points) : 0;
      const timeMs = map.timeMs != null ? Number(map.timeMs) : 0;
      const userId = map.userId ? String(map.userId) : '';
      const rank = map.rank != null ? Number(map.rank) : index + 1;
      return { rank, nickname, points, timeMs, userId };
    })
    .filter(Boolean)
    .slice(0, LEADERBOARD_MAX);
}

function parseStreakEntries(docSnap) {
  if (!docSnap.exists) return [];
  const entries = docSnap.data().entries;
  if (!Array.isArray(entries)) return [];
  return entries
    .map((item, index) => {
      const map = item && typeof item === 'object' ? item : null;
      if (!map) return null;
      const nickname = String(map.nickname || '').trim() || 'Hráč';
      const bestStreakDays = map.bestStreakDays != null ? Number(map.bestStreakDays) : 0;
      const rank = map.rank != null ? Number(map.rank) : index + 1;
      return { rank, nickname, bestStreakDays };
    })
    .filter(Boolean)
    .slice(0, LEADERBOARD_MAX);
}

function parseChampion(docSnap) {
  const list = parseLeaderboardEntries(docSnap);
  return list[0] || null;
}

const emptyProfile = {
  nickname: '', full_name: '', location: PROFILE_WORLD, team: PROFILE_NONE, avatar_index: 0, daily_question_language: ''
};

const state = {
  user: null,
  profile: { ...emptyProfile },
  answeredToday: false,
  /** Na serveri existuje daily_round_locks bez daily_submissions (informatívne; forfeit len pri aktívnom štarte). */
  dailyLockWithoutSubmission: false,
  activePanel: 'auth',
  question: null,
  questionDocId: null,
  shuffled: [],
  selectedLetter: null,
  answerLocked: false,
  submittingAnswer: false,
  startingQuestion: false,
  frozenTimerSec: null,
  timerId: null,
  questionStartMs: 0,
  result: null,
  lbTab: 'day',
  lbScope: PROFILE_WORLD,
  lbScopeGeneration: 0,
  locationsLoaded: false,
  /** @type {{ type: string, streakDays?: number }[]} Rovnaká logika ako Android pendingBadgeCongrats */
  pendingBadgeCongrats: [],
  /** Posledné načítané hodnoty z badges/{uid} (pre uloženie po zatvorení dialógu) */
  lastBadgesSnapshot: null
};

/** Promise prebiehajúceho prepočtu rebríčkov po odoslaní odpovede (getLeaderboardRealtime). */
let pendingLeaderboardRefreshPromise = null;
/** Zlučuje paralelné načítania stavu huby (auth + pageshow). */
let pendingHubPlayStateRefresh = null;
/** Jeden implicitný forfeit naraz – bráni duplicitným submitDailySubmission. */
let pendingImplicitForfeitSubmit = null;
/** Jeden refreshUIForUser naraz – bráni dvojitému auto-forfeitu pri boote. */
let refreshUIForUserPromise = null;

function getFunctionsCompat() {
  if (typeof firebase === 'undefined' || typeof firebase.app !== 'function') return null;
  try {
    const reg =
      typeof window.QB_FUNCTIONS_REGION === 'string' && window.QB_FUNCTIONS_REGION.trim()
        ? window.QB_FUNCTIONS_REGION.trim()
        : FUNCTIONS_REGION_DEFAULT;
    return firebase.app().functions(reg);
  } catch (e) {
    console.warn('[Daily] Firebase Functions', e);
    return null;
  }
}

/**
 * Rovnaký endpoint ako „živé rebríčky“ v appke: prepočíta daily_today, weekly_stats, monthly_stats, streak_stats.
 */
async function refreshLeaderboardsOnServer() {
  const fns = getFunctionsCompat();
  if (!fns) return;
  const callable = fns.httpsCallable('getLeaderboardRealtime');
  await callable({});
}

/**
 * Custom claim dq_v – Firestore rules pre daily_questions / daily_submissions.
 * Anonymný mobilný účet ostáva; web ide cez Google Auth.
 */
async function ensureDailyQuestionClientRegistered() {
  const user = auth.currentUser;
  if (!user) throw new Error('Nie ste prihlásený.');
  const tokenResult = await user.getIdTokenResult(false);
  const dqV = tokenResult.claims && tokenResult.claims.dq_v;
  if (typeof dqV === 'number' && dqV >= DAILY_CLIENT_SCHEMA_VERSION) return;
  const fns = getFunctionsCompat();
  if (!fns) throw new Error('Cloud Functions nie sú dostupné.');
  const callable = fns.httpsCallable('registerDailyClient');
  await callable({ platform: 'web', webVersion: DAILY_CLIENT_WEB_VERSION });
  await user.getIdToken(true);
}

/** @param {'progress' | undefined} tone — progress = tmavomodrá (nie chybová červená) */
function setStatus(msg, tone) {
  const el = $('daily-status');
  if (!el) return;
  el.textContent = msg || '';
  el.classList.toggle('daily-status--progress', tone === 'progress' && !!msg);
}

/** Ľudsky zrozumiteľná správa pri Firestore „offline“ (časté v Android PWA, hoci Wi‑Fi ide). */
function userVisibleFirestoreError(e, emptyFallback) {
  const raw = (e && e.message) || '';
  const code = e && e.code;
  if (code === 'unavailable' || /offline/i.test(raw)) {
    return (
      'Spojenie s databázou zlyhalo (aplikácia je v režime offline). Skús obnoviť stránku. ' +
      'Ak používaš skratku z domovskej obrazovky, otvor stránku aj v Chrome – ak tam funguje, odstráň starú skratku a pridaj stránku znova (PWA má oddelené úložisko).'
    );
  }
  return raw || emptyFallback || 'načítanie';
}

function showPanel(name) {
  if (name === 'question') {
    hideBadgeCongratsOverlay();
  }
  ['panel-auth', 'panel-profile', 'panel-hub', 'panel-question', 'panel-result', 'panel-leaderboards'].forEach((id) => {
    const el = $(id);
    if (el) el.classList.toggle('hidden', id !== `panel-${name}`);
  });
  state.activePanel = name;
}

function profileComplete(p = state.profile) {
  return (
    p.nickname.trim() &&
    p.full_name.trim() &&
    p.location.trim() &&
    p.team.trim()
  );
}

function badgeStorageKey(uid, suffix) {
  return `qb_den_ot_${uid}_${suffix}`;
}

function parseBadgesDoc(data) {
  const d = data && typeof data === 'object' ? data : {};
  const n = (x) => {
    const v = Number(x);
    return Number.isFinite(v) ? v : 0;
  };
  return {
    daily_wins: n(d.daily_wins),
    weekly_wins: n(d.weekly_wins),
    monthly_wins: n(d.monthly_wins),
    current_streak: n(d.current_streak),
    best_streak: n(d.best_streak)
  };
}

/**
 * Rovnaká logika ako QuizViewModel.checkNewBadgeCongrats – prvý beh len inicializuje „posledné“ hodnoty bez gratulácie.
 */
function checkNewBadgeCongrats(badges, uid) {
  const initKey = badgeStorageKey(uid, 'bc_init');
  if (!localStorage.getItem(initKey)) {
    localStorage.setItem(initKey, '1');
    localStorage.setItem(badgeStorageKey(uid, 'bc_last_d'), String(badges.daily_wins));
    localStorage.setItem(badgeStorageKey(uid, 'bc_last_w'), String(badges.weekly_wins));
    localStorage.setItem(badgeStorageKey(uid, 'bc_last_m'), String(badges.monthly_wins));
    localStorage.setItem(badgeStorageKey(uid, 'bc_last_bs'), String(badges.best_streak));
    return;
  }
  const lastD = parseInt(localStorage.getItem(badgeStorageKey(uid, 'bc_last_d')), 10) || 0;
  const lastW = parseInt(localStorage.getItem(badgeStorageKey(uid, 'bc_last_w')), 10) || 0;
  const lastM = parseInt(localStorage.getItem(badgeStorageKey(uid, 'bc_last_m')), 10) || 0;
  const lastBs = parseInt(localStorage.getItem(badgeStorageKey(uid, 'bc_last_bs')), 10) || 0;
  const newOnes = [];
  if (badges.daily_wins > lastD) newOnes.push({ type: 'daily' });
  if (badges.weekly_wins > lastW) newOnes.push({ type: 'weekly' });
  if (badges.monthly_wins > lastM) newOnes.push({ type: 'monthly' });
  if (badges.best_streak > lastBs && badges.best_streak > 0) {
    newOnes.push({ type: 'streak', streakDays: badges.best_streak });
  }
  if (newOnes.length > 0) {
    state.pendingBadgeCongrats = newOnes;
  }
}

function markBadgeCongratsDismissed(type) {
  if (!type) {
    hideBadgeCongratsOverlay();
    return;
  }
  const uid = state.user?.uid;
  const b = state.lastBadgesSnapshot;
  if (!uid || !b) {
    hideBadgeCongratsOverlay();
    return;
  }
  switch (type) {
    case 'daily':
      localStorage.setItem(badgeStorageKey(uid, 'bc_last_d'), String(b.daily_wins));
      break;
    case 'weekly':
      localStorage.setItem(badgeStorageKey(uid, 'bc_last_w'), String(b.weekly_wins));
      break;
    case 'monthly':
      localStorage.setItem(badgeStorageKey(uid, 'bc_last_m'), String(b.monthly_wins));
      break;
    case 'streak':
      localStorage.setItem(badgeStorageKey(uid, 'bc_last_bs'), String(b.best_streak));
      break;
    default:
      break;
  }
  state.pendingBadgeCongrats = state.pendingBadgeCongrats.slice(1);
  hideBadgeCongratsOverlay();
  tryShowBadgeCongratsModal();
}

function getDrawableBase() {
  return getAvatarBase();
}

/** Obrázky ako v appke: drawable/odznaky/day_en … + fallback badge_day … */
function bindBadgeCongratsImg(img, badgeType) {
  if (!img) return;
  const base = getDrawableBase().replace(/\/?$/, '/');
  const odznakName =
    badgeType === 'daily'
      ? 'day_en'
      : badgeType === 'weekly'
        ? 'week_en'
        : badgeType === 'monthly'
          ? 'month_en'
          : badgeType === 'streak'
            ? 'best_strike'
            : 'day_en';
  const fallbackStem =
    badgeType === 'daily'
      ? 'badge_day'
      : badgeType === 'weekly'
        ? 'badge_week'
        : badgeType === 'monthly'
          ? 'badge_month'
          : badgeType === 'streak'
            ? 'badge_best_strike'
            : 'badge_day';
  const oPng = `${base}odznaky/${odznakName}.png`;
  const fPng = `${base}${fallbackStem}.png`;
  img.alt = 'Odznak';
  let step = 0;
  img.onerror = () => {
    step += 1;
    if (step === 1) img.src = fPng;
    else {
      img.onerror = null;
      img.src =
        'data:image/svg+xml,' +
        encodeURIComponent(
          `<svg xmlns="http://www.w3.org/2000/svg" width="140" height="140"><rect fill="#e8e9ef" rx="16" width="140" height="140"/><text x="70" y="78" text-anchor="middle" font-size="13" font-weight="700" fill="#222454">Odznak</text></svg>`
        );
    }
  };
  img.src = oPng;
}

function hideBadgeCongratsOverlay() {
  const el = $('badge-congrats-overlay');
  if (el) {
    el.classList.add('hidden');
    delete el.dataset.currentType;
  }
}

function tryShowBadgeCongratsModal() {
  if (state.activePanel === 'question') return;
  const overlay = $('badge-congrats-overlay');
  if (!overlay || !overlay.classList.contains('hidden')) return;
  const first = state.pendingBadgeCongrats[0];
  if (!first) return;
  overlay.dataset.currentType = first.type;
  bindBadgeCongratsImg($('badge-congrats-img'), first.type);
  overlay.classList.remove('hidden');
  const btn = $('badge-congrats-close');
  if (btn) btn.focus();
}

async function loadBadgesForCongratsAndMaybeShow() {
  const uid = state.user?.uid;
  if (!uid || !profileComplete()) return;
  try {
    const snap = await db.collection('badges').doc(uid).get();
    const d = snap.exists ? snap.data() : {};
    const badges = parseBadgesDoc(d);
    state.lastBadgesSnapshot = badges;
    checkNewBadgeCongrats(badges, uid);
    tryShowBadgeCongratsModal();
  } catch (e) {
    console.warn('[Daily] badges', e);
  }
}

async function loadUserProfileDoc(uid) {
  const snap = await db.collection('users').doc(uid).get();
  if (state.user?.uid !== uid) return;
  if (!snap.exists) {
    state.profile = { ...emptyProfile };
    return;
  }
  const d = snap.data();
  state.profile = {
    nickname: String(d.nickname || '').trim(),
    full_name: String(d.full_name || d.fullName || '').trim(),
    location: String(d.location || PROFILE_WORLD).trim(),
    team: String(d.team ?? d.teamName ?? PROFILE_NONE).trim() || PROFILE_NONE,
    avatar_index: d.avatar_index != null ? Number(d.avatar_index) : 0,
    daily_question_language: normalizeDailyQuestionLanguage(d.daily_question_language)
  };
}

async function saveUserProfileDoc(desired) {
  const uid = state.user?.uid;
  if (!uid) return;
  const base = profileEditBase || desired;
  const ref = db.collection('users').doc(uid);
  const canonical = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const raw = snap.exists ? snap.data() : {};
    const remote = {
      nickname: String(raw.nickname ?? desired.nickname).trim(),
      full_name: String(raw.full_name ?? raw.fullName ?? desired.full_name).trim(),
      location: String(raw.location || PROFILE_WORLD).trim(),
      team: String(raw.team ?? raw.teamName ?? PROFILE_NONE).trim() || PROFILE_NONE,
      avatar_index: Math.max(0, Math.min(AVATAR_MAX_INDEX, Number(raw.avatar_index) || 0)),
      daily_question_language: normalizeDailyQuestionLanguage(raw.daily_question_language)
    };
    const merged = snap.exists ? { ...remote } : { ...desired };
    for (const key of Object.keys(desired)) {
      if (!snap.exists || (desired[key] !== base[key] && remote[key] === base[key])) merged[key] = desired[key];
    }
    if (merged.location === PROFILE_WORLD) merged.team = PROFILE_NONE;
    const patch = Object.fromEntries(Object.entries(merged).filter(([key, value]) => {
      const previous = key === 'daily_question_language' ? remote[key] : raw[key];
      return previous !== value;
    }));
    if ('teamName' in raw && raw.teamName !== merged.team) patch.teamName = merged.team;
    if (Object.keys(patch).length) tx.set(ref, patch, { merge: true });
    return merged;
  });
  if (state.user?.uid !== uid) return;
  state.profile = canonical;
  profileEditBase = { ...canonical };
}

function fillProfileBasics() {
  $('pf-nickname').value = state.profile.nickname;
  $('pf-fullname').value = state.profile.full_name;
  $('pf-location').value = state.profile.location;
  $('pf-daily-language').value = state.profile.daily_question_language;
  updateAutomaticLanguageLabel();
  const idx = Math.max(0, Math.min(AVATAR_MAX_INDEX, Number(state.profile.avatar_index) || 0));
  state.profile.avatar_index = idx;
  $('pf-avatar-index').value = String(idx);
  bindAvatarImg($('pf-avatar-preview'), idx);
  buildAvatarPicker();
  syncAvatarPickerSelection();
}

async function loadLocationsSelect() {
  const sel = $('pf-location');
  const current = state.profile.location || PROFILE_WORLD;
  sel.innerHTML = '';
  const append = (id) => { const o = document.createElement('option'); o.value = id; o.textContent = assignmentLabel(id); sel.appendChild(o); };
  append(PROFILE_WORLD);
  try {
    const snap = await db.collection('locations').get();
    [...new Set(snap.docs.map((d) => d.id).filter((id) => id && id !== PROFILE_WORLD))].sort().forEach(append);
    state.locationsLoaded = true;
  } finally { sel.value = [...sel.options].some((o) => o.value === current) ? current : PROFILE_WORLD; }
}

async function loadTeamsForLocation(locationName) {
  const sel = $('pf-team');
  sel.innerHTML = '';
  const append = (id) => { const o = document.createElement('option'); o.value = id; o.textContent = assignmentLabel(id); sel.appendChild(o); };
  append(PROFILE_NONE);
  if (!locationName || locationName === PROFILE_WORLD) return;
  const snap = await db.collection('locations').doc(locationName).get();
  const teams = snap.exists ? snap.data().teams : [];
  [...new Set((Array.isArray(teams) ? teams : []).map(String).map((t) => t.trim()).filter(hasProfileTeam))].sort().forEach(append);
  sel.value = [...sel.options].some((o) => o.value === state.profile.team) ? state.profile.team : PROFILE_NONE;
}

async function refreshDailyPlayStateFromServer(uid) {
  const today = todayStringBratislava();
  const docId = `${today}_${uid}`;
  const [subSnap, lockSnap] = await Promise.all([
    db.collection('daily_submissions').doc(docId).get(),
    db.collection('daily_round_locks').doc(docId).get()
  ]);
  state.answeredToday = subSnap.exists;
  state.dailyLockWithoutSubmission = !!(lockSnap.exists && !subSnap.exists);
}

/** Zlučí paralelné volania refreshDailyPlayStateFromServer (auth + pageshow + sync hub). */
async function refreshDailyPlayStateFromServerCoalesced(uid) {
  if (pendingHubPlayStateRefresh && pendingHubPlayStateRefresh.uid === uid) {
    return pendingHubPlayStateRefresh.promise;
  }
  const promise = refreshDailyPlayStateFromServer(uid);
  pendingHubPlayStateRefresh = { uid, promise };
  try {
    await promise;
  } finally {
    if (pendingHubPlayStateRefresh && pendingHubPlayStateRefresh.promise === promise) {
      pendingHubPlayStateRefresh = null;
    }
  }
}

function isDailyQuestionAlreadyIssuedError(e) {
  const code = e && e.code;
  const msg = ((e && e.message) || '').toLowerCase();
  return (
    code === 'functions/failed-precondition' &&
    (msg.includes('vydan') || msg.includes('already been issued') || msg.includes('už bola'))
  );
}

/**
 * Forfeit len keď hráč aktívne skúša hrať (Štart), nie pri pasívnom načítaní huby po prihlásení.
 * Samotný daily_round_locks bez session flagu nestačí – inak trestá aj osirelé zámky / nikdy nezobrazenú otázku.
 */
async function resolveIncompleteDailyRoundOnActivePlay(uid) {
  await refreshDailyPlayStateFromServerCoalesced(uid);
  if (state.answeredToday) return 'answered';
  if (hasDailyQuestionDisplayedInSession(uid)) {
    await submitImplicitDailyForfeit(uid);
    return 'forfeited';
  }
  return 'can_play';
}

/** Jednorazový zápis zámku pred načítaním otázky (chráni pred zavretím karty bez odovzdania). */
async function ensureDailyRoundLock(uid) {
  const today = todayStringBratislava();
  const docId = `${today}_${uid}`;
  const ref = db.collection('daily_round_locks').doc(docId);
  /* Web SDK nemá ref.create() (to je Admin SDK); transakcia = zápis len ak dokument ešte neexistuje. */
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists) return;
    tx.set(ref, {
      userId: uid,
      date: today,
      timestamp: FieldValue.serverTimestamp()
    });
  });
}

/** Jedna relácia prehliadača/PWA: otázka sa nesmie znova načítať ten istý deň po prvom zobrazení (ochrana pred Späť + Google). */
function dailyQuestionDisplayedStorageKey(uid) {
  return `qb_daily_q_displayed_${todayStringBratislava()}_${uid}`;
}

function markDailyQuestionDisplayedInSession(uid) {
  if (!uid) return;
  try {
    sessionStorage.setItem(dailyQuestionDisplayedStorageKey(uid), '1');
  } catch (e) {
    console.warn('[Daily] sessionStorage (napr. súkromné okno):', e);
  }
}

function hasDailyQuestionDisplayedInSession(uid) {
  if (!uid) return false;
  try {
    return sessionStorage.getItem(dailyQuestionDisplayedStorageKey(uid)) === '1';
  } catch (e) {
    return false;
  }
}

/** Trvalý prvý payload: refresh, výpadok siete ani ďalší klik nesmú zmeniť odpoveď alebo čas. */
function committedSubmissionStorageKey(uid) {
  return `qb_daily_committed_${todayStringBratislava()}_${uid}`;
}

function loadCommittedDailySubmission(uid) {
  if (!uid) return null;
  try {
    const raw = localStorage.getItem(committedSubmissionStorageKey(uid));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.uid !== uid || parsed.date !== todayStringBratislava() || !parsed.payload) return null;
    return parsed.payload;
  } catch (e) {
    console.warn('[Daily] committed submission localStorage:', e);
    return null;
  }
}

function commitDailySubmissionPayload(uid, payload) {
  const existing = loadCommittedDailySubmission(uid);
  if (existing) return existing;
  try {
    localStorage.setItem(
      committedSubmissionStorageKey(uid),
      JSON.stringify({ uid, date: todayStringBratislava(), payload })
    );
  } catch (e) {
    console.warn('[Daily] committed submission localStorage write:', e);
  }
  return payload;
}

function clearCommittedDailySubmission(uid) {
  if (!uid) return;
  try {
    localStorage.removeItem(committedSubmissionStorageKey(uid));
  } catch (e) {
    console.warn('[Daily] committed submission localStorage remove:', e);
  }
}

function isAlreadySubmittedError(e) {
  const code = e && e.code;
  const msg = ((e && e.message) || '').toLowerCase();
  return code === 'functions/already-exists' || msg.includes('už si odpovedal') || msg.includes('already answered');
}

/** Zápis dennej odpovede cez Cloud Function (profil a meno doplní server). */
async function submitDailySubmissionCallable(payload) {
  await ensureDailyQuestionClientRegistered();
  const fns = getFunctionsCompat();
  if (!fns) throw new Error('Cloud Functions nie sú dostupné.');
  const callable = fns.httpsCallable('submitDailySubmission');
  const res = await callable(payload);
  return res.data;
}

function afterDailySubmissionCommitted() {
  clearCommittedDailySubmission(state.user && state.user.uid);
  state.answeredToday = true;
  state.dailyLockWithoutSubmission = false;
  updateHubStartButton();
  const p = refreshLeaderboardsOnServer().catch((e) => {
    console.warn('[Daily] getLeaderboardRealtime po odpovedi', e);
  });
  pendingLeaderboardRefreshPromise = p.finally(() => {
    if (pendingLeaderboardRefreshPromise === p) pendingLeaderboardRefreshPromise = null;
  });
}

/** Zapíše dokument bez držania textu otázky v pamäti (obnova stránky počas kola). */
async function submitImplicitDailyForfeit(uid) {
  if (pendingImplicitForfeitSubmit) return pendingImplicitForfeitSubmit;
  pendingImplicitForfeitSubmit = (async () => {
    await submitDailySubmissionCallable({
      timeMs: DEFAULT_TIMER_SEC * 1000,
      forcedWrong: true,
      forfeitCause: 'reload',
      questionDocId: state.questionDocId || undefined
    });
    afterDailySubmissionCommitted();
  })().finally(() => {
    pendingImplicitForfeitSubmit = null;
  });
  return pendingImplicitForfeitSubmit;
}

function updateHubStartButton() {
  const btn = $('btn-start');
  if (!btn) return;
  if (state.answeredToday || loadCommittedDailySubmission(state.user && state.user.uid)) {
    btn.disabled = true;
    btn.textContent = state.answeredToday ? 'Dnes už si odpovedal.' : 'Odpoveď čaká na odoslanie.';
  } else if (state.startingQuestion) {
    btn.disabled = true;
    btn.textContent = 'Načítavam otázku…';
  } else {
    btn.disabled = false;
    btn.textContent = 'Odpovedať na dennú otázku';
  }
}

/** Po návrate na hub vždy znova načítať stav odpovede (inak ostane staré tlačidlo po odoslaní otázky). */
async function syncHubAnswerState() {
  const uid = state.user?.uid;
  if (!uid) return;
  await refreshDailyPlayStateFromServerCoalesced(uid);
  updateHubStartButton();
}

/** Predchádzajúci kalendárny mesiac v tvare yyyy-MM (napr. 2026-01 → 2025-12). */
function previousYearMonth(ym) {
  const parts = String(ym).split('-');
  const y = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10);
  if (!Number.isFinite(y) || !Number.isFinite(m)) return ym;
  if (m === 1) return `${y - 1}-12`;
  return `${y}-${String(m - 1).padStart(2, '0')}`;
}

/** Pool doc IDs všetkých otázok za kalendárny rok yearMonth (12 mesiacov × daysInMonth). */
function buildYearPool(ym) {
  const parts = String(ym).split('-');
  const y = parseInt(parts[0], 10);
  if (!Number.isFinite(y)) return [];
  const pool = [];
  for (let m = 1; m <= 12; m++) {
    const ymStr = `${y}-${String(m).padStart(2, '0')}`;
    const days = daysInMonthForYearMonth(ymStr);
    for (let n = 1; n <= days; n++) {
      pool.push(`${ymStr}_${n}`);
    }
  }
  return pool;
}

/** Extrahuje all_used set z predch. order dokumentu (priorita: all_used → question_ids → odvod z order). */
function extractAllUsedFromPrevDoc(prevSnap, prevYm) {
  if (!prevSnap || !prevSnap.exists) return new Set();
  const data = prevSnap.data() || {};
  const allUsed = Array.isArray(data.all_used)
    ? data.all_used.filter((x) => typeof x === 'string' && x.length > 0)
    : null;
  if (allUsed && allUsed.length > 0) return new Set(allUsed);
  const qids = Array.isArray(data.question_ids)
    ? data.question_ids.filter((x) => typeof x === 'string' && x.length > 0)
    : null;
  if (qids && qids.length > 0) return new Set(qids);
  const order = Array.isArray(data.order)
    ? data.order.map((n) => Number(n)).filter((n) => Number.isFinite(n))
    : null;
  if (order && order.length > 0) {
    return new Set(order.map((n) => `${prevYm}_${n}`));
  }
  return new Set();
}

/**
 * Skontroluje daily_question_orders/{uid}_{yearMonth}. Nový formát dokumentu obsahuje:
 *  - order: permutácia 1..daysInMonth (spätná kompatibilita so staršími klientmi)
 *  - question_ids: plné Firestore doc IDs z celoročného poolu (napr. "2026-07_15")
 *  - all_used: kumulatívny zoznam použitých question_ids (zabraňuje opakovaniu medzi mesiacmi)
 *
 * Vracia zoznam doc IDs dĺžky daysInMonth (index D-1 = otázka pre deň D).
 * Pre staré dokumenty bez question_ids sa doc IDs odvodia z order v aktuálnom mesiaci.
 */
async function ensureQuestionOrder(uid, ym) {
  const dim = daysInMonthForYearMonth(ym);
  const docId = `${uid}_${ym}`;
  const ref = db.collection('daily_question_orders').doc(docId);
  const snap = await ref.get();
  if (snap.exists) {
    const data = snap.data() || {};
    const order = Array.isArray(data.order) ? data.order.map((n) => Number(n)) : null;
    if (order && isValidDailyOrder(order, dim)) {
      const qids = Array.isArray(data.question_ids)
        ? data.question_ids.filter((x) => typeof x === 'string' && x.length > 0)
        : null;
      if (qids && qids.length >= dim) {
        return qids.slice(0, dim);
      }
      return order.slice(0, dim).map((n) => `${ym}_${n}`);
    }
  }

  const prevYm = previousYearMonth(ym);
  let allUsed = new Set();
  try {
    const prevSnap = await db.collection('daily_question_orders').doc(`${uid}_${prevYm}`).get();
    allUsed = extractAllUsedFromPrevDoc(prevSnap, prevYm);
  } catch (e) {
    console.warn('[Daily] Nepodarilo sa načítať predch. mesiac, pokračujem bez all_used', e);
  }

  const pool = buildYearPool(ym);
  let available = pool.filter((id) => !allUsed.has(id));
  let baseAllUsed = allUsed;
  if (available.length < dim) {
    available = pool;
    baseAllUsed = new Set();
  }
  const pickedIds = shuffle(available).slice(0, dim);
  const newOrder = shuffle(Array.from({ length: dim }, (_, i) => i + 1));
  const newAllUsed = Array.from(new Set([...baseAllUsed, ...pickedIds]));
  await ref.set({
    order: newOrder,
    question_ids: pickedIds,
    all_used: newAllUsed
  });
  return pickedIds;
}

/**
 * Otázka zo servera (getDailyQuestion) – BEZ správnych odpovedí a vysvetlenia.
 * Tie dorazia až v odpovedi submitDailySubmission, takže ich tu nepoznáme.
 */
function parseServerQuestion(sq) {
  if (!sq || typeof sq.question !== 'string') return null;
  const optionsFlat = buildOptionsList(sq.options);
  if (optionsFlat.length === 0) return null;
  const points = sq.points != null ? Number(sq.points) : 1;
  const timeSec = sq.timeSec != null ? Math.max(1, Number(sq.timeSec)) : DEFAULT_TIMER_SEC;
  return {
    question: sq.question,
    points: Number.isFinite(points) ? points : 1,
    time: Number.isFinite(timeSec) ? timeSec : DEFAULT_TIMER_SEC,
    explanation: '',
    correct_answers: [],
    optionsFlat
  };
}

/** Dnešnú otázku určuje a podáva server (Europe/Bratislava) – nedá sa pozrieť dopredu. */
async function getDailyQuestionFromServer() {
  const fns = getFunctionsCompat();
  if (!fns) throw new Error('Cloud Functions nie sú dostupné.');
  const callable = fns.httpsCallable('getDailyQuestion');
  const res = await callable({ language: getDailyQuestionContentLanguage() });
  return res.data;
}

async function loadDailyQuestionForUser() {
  const data = await getDailyQuestionFromServer();
  if (data && data.alreadyAnswered) {
    return { alreadyAnswered: true };
  }
  if (!data || !data.question) throw new Error('Nepodarilo sa načítať otázku.');
  const q = parseServerQuestion(data.question);
  if (!q) throw new Error('Otázku sa nepodarilo spracovať.');
  return { question: q, docId: data.questionDocId || null };
}

function clearTimer() {
  if (state.timerId) {
    clearInterval(state.timerId);
    state.timerId = null;
  }
}

function getQuestionTimeRemainingSec() {
  if (!state.question) return 0;
  const maxMs = state.question.time * 1000;
  const elapsed = Date.now() - state.questionStartMs;
  return Math.max(0, Math.ceil((maxMs - elapsed) / 1000));
}

function updateTimerDisplay() {
  const el = $('question-timer');
  if (!el) return;
  if (state.submittingAnswer && state.frozenTimerSec != null) {
    el.textContent = String(state.frozenTimerSec);
    return;
  }
  el.textContent = String(getQuestionTimeRemainingSec());
}

function updateQuestionSubmittingUI() {
  const submitBtn = $('btn-q-submit');
  if (submitBtn) {
    submitBtn.disabled = state.answerLocked || state.submittingAnswer || !state.selectedLetter;
    submitBtn.textContent = state.submittingAnswer ? 'Vyhodnocujem…' : 'Odoslať otázku';
    submitBtn.setAttribute('aria-busy', state.submittingAnswer ? 'true' : 'false');
  }
  const timerWrap = document.querySelector('.daily-timer-wrap');
  if (timerWrap) {
    timerWrap.classList.toggle('daily-timer-frozen', !!state.submittingAnswer);
  }
  const opts = $('question-options');
  if (opts) {
    opts.querySelectorAll('button').forEach((btn) => {
      btn.disabled = state.answerLocked || state.submittingAnswer;
    });
  }
  const backBtn = $('btn-q-back');
  if (backBtn) {
    backBtn.disabled = state.submittingAnswer;
  }
}

function startQuestionTimer() {
  clearTimer();
  updateTimerDisplay();
  state.timerId = setInterval(() => {
    if (state.answerLocked || state.submittingAnswer) return;
    updateTimerDisplay();
    if (getQuestionTimeRemainingSec() <= 0) {
      clearTimer();
      if (state.selectedLetter) {
        submitAnswer({});
      } else {
        submitAnswer({ timeout: true });
      }
    }
  }, 250);
}

function renderQuestionUI() {
  const q = state.question;
  if (state.user?.uid) markDailyQuestionDisplayedInSession(state.user.uid);
  $('question-loading').classList.add('hidden');
  $('question-error').classList.add('hidden');
  $('question-body').classList.remove('hidden');
  $('btn-q-back').classList.remove('hidden');
  $('question-text').textContent = q.question;
  const opts = $('question-options');
  opts.innerHTML = '';
  state.shuffled.forEach((opt, index) => {
    const btn = document.createElement('button');
    const displayLetter = String.fromCharCode(65 + index);
    btn.type = 'button';
    btn.textContent = `${displayLetter}: ${opt.text}`;
    if (state.selectedLetter === opt.letter) btn.classList.add('daily-opt-selected');
    btn.disabled = state.answerLocked || state.submittingAnswer;
    btn.onclick = () => {
      if (state.answerLocked || state.submittingAnswer) return;
      state.selectedLetter = opt.letter;
      renderQuestionUI();
    };
    opts.appendChild(btn);
  });
  updateQuestionSubmittingUI();
  if (!state.timerId && !state.answerLocked && !state.submittingAnswer) {
    startQuestionTimer();
  } else {
    updateTimerDisplay();
  }
}

/**
 * @param {{ abandon?: boolean, timeout?: boolean }} opts
 * abandon: Späť počas otázky → 0 bodov, čas 15,5 s (podvod).
 * timeout: vypršal čas bez výberu → 0 bodov, čas otázky (15,0 s).
 */
function submitAnswer(opts) {
  const abandon = opts && opts.abandon === true;
  const timedOut = opts && opts.timeout === true;
  if (state.answerLocked || state.submittingAnswer || !state.question) return;
  state.answerLocked = true;
  state.frozenTimerSec = getQuestionTimeRemainingSec();
  state.submittingAnswer = true;
  clearTimer();
  updateQuestionSubmittingUI();
  updateTimerDisplay();
  const q = state.question;
  const maxMs = q.time * 1000;
  const elapsed = abandon ? maxMs : Math.min(Date.now() - state.questionStartMs, maxMs);
  const letterCommitted = abandon || timedOut ? null : state.selectedLetter;

  const proposedPayload = {
    timeMs: elapsed,
    forcedWrong: abandon || timedOut,
    questionDocId: state.questionDocId || undefined,
    questionText: q.question
  };
  if (timedOut) proposedPayload.forfeitCause = 'timeout';
  else if (abandon) proposedPayload.forfeitCause = 'back';
  if (!abandon && !timedOut && letterCommitted) proposedPayload.selectedAnswer = letterCommitted;
  const payload = commitDailySubmissionPayload(state.user && state.user.uid, proposedPayload);
  // Po prvom odoslaní už otázku vôbec nezobrazujeme — ani počas timeoutu, ani po chybe.
  $('question-body').classList.add('hidden');
  $('question-error').classList.add('hidden');
  $('question-loading').textContent = 'Vyhodnocujem…';
  $('question-loading').classList.remove('hidden');
  submitDailySubmissionCallable(payload)
    .then((data) => {
      state.submittingAnswer = false;
      const correctList = Array.isArray(data && data.correctAnswers)
        ? data.correctAnswers.map((x) => String(x).toUpperCase())
        : [];
      const correct = !!(data && data.correct);
      state.result = {
        correct,
        points: data && data.points != null ? Number(data.points) : 0,
        timeMs: data && data.timeMs != null ? Number(data.timeMs) : Number(payload.timeMs),
        correctLetter: correctList[0] || null,
        selectedLetter: payload.forcedWrong ? null : (payload.selectedAnswer || null),
        explanation: data && data.explanation != null ? String(data.explanation) : ''
      };
      showResultUI();
      afterDailySubmissionCommitted();
    })
    .catch((e) => {
      state.submittingAnswer = false;
      if (isAlreadySubmittedError(e)) {
        afterDailySubmissionCommitted();
        setStatus('Dnes už si odpovedal. Pôvodná odpoveď zostala uložená.');
        showPanel('hub');
        updateHubStartButton();
        return;
      }
      state.answerLocked = true;
      $('question-loading').classList.add('hidden');
      $('question-error').classList.remove('hidden');
      $('question-error').textContent =
        'Odpoveď je uzamknutá a bezpečne uložená v tomto zariadení. Po obnovení pripojenia odošleme presne tú istú odpoveď; zmeniť ju už nie je možné.';
      $('btn-q-back').classList.remove('hidden');
      setStatus('Odpoveď čaká na odoslanie.');
    });
}

async function flushCommittedDailySubmission(uid) {
  const payload = loadCommittedDailySubmission(uid);
  if (!payload || state.answeredToday) return;
  try {
    await submitDailySubmissionCallable(payload);
    afterDailySubmissionCommitted();
    setStatus('Odpoveď bola uložená.');
  } catch (e) {
    if (isAlreadySubmittedError(e)) {
      afterDailySubmissionCommitted();
      setStatus('Dnes už si odpovedal. Pôvodná odpoveď zostala uložená.');
      return;
    }
    setStatus('Odpoveď je uzamknutá a čaká na obnovenie pripojenia.');
  } finally {
    updateHubStartButton();
  }
}

function showResultUI() {
  showPanel('result');
  const r = state.result;
  const q = state.question;
  $('result-title').textContent = r.correct ? 'Správne!' : 'Ďakujeme za účasť';
  const sec = (r.timeMs / 1000).toFixed(1);
  $('result-summary').textContent = r.correct
    ? `+${r.points} bodov • čas ${sec} s`
    : `0 bodov • čas ${sec} s`;
  const wrap = $('result-options');
  wrap.innerHTML = '';
  state.shuffled.forEach((opt, index) => {
    const btn = document.createElement('button');
    const displayLetter = String.fromCharCode(65 + index);
    btn.type = 'button';
    btn.disabled = true;
    btn.textContent = `${displayLetter}: ${opt.text}`;
    if (opt.letter === r.correctLetter) btn.classList.add('daily-opt-correct');
    else if (opt.letter === r.selectedLetter) btn.classList.add('daily-opt-wrong');
    wrap.appendChild(btn);
  });
  $('result-explanation').textContent = r.explanation || '';
}

async function startQuestionFlow() {
  if (state.startingQuestion || state.answeredToday || loadCommittedDailySubmission(state.user && state.user.uid)) return;
  state.startingQuestion = true;
  updateHubStartButton();
  const uid = state.user.uid;

  let playState;
  try {
    playState = await resolveIncompleteDailyRoundOnActivePlay(uid);
  } catch (e) {
    state.startingQuestion = false;
    updateHubStartButton();
    setStatus(userVisibleFirestoreError(e, 'Nepodarilo sa overiť stav dnešnej otázky.'));
    return;
  }
  if (playState === 'answered' || playState === 'forfeited') {
    state.startingQuestion = false;
    setStatus('');
    showPanel('hub');
    updateHubStartButton();
    return;
  }

  setStatus('');
  showPanel('question');
  $('question-loading').classList.remove('hidden');
  $('question-loading').textContent = 'Načítavam otázku…';
  $('question-error').classList.add('hidden');
  $('question-body').classList.add('hidden');
  $('btn-q-back').classList.add('hidden');
  try {
    await ensureDailyQuestionClientRegistered();
    const loaded = await loadDailyQuestionForUser(uid);
    if (loaded.alreadyAnswered) {
      state.answeredToday = true;
      setStatus('');
      showPanel('hub');
      updateHubStartButton();
      return;
    }
    await ensureDailyRoundLock(uid);
    state.question = loaded.question;
    state.questionDocId = loaded.docId;
    state.shuffled = shuffle(loaded.question.optionsFlat);
    state.selectedLetter = null;
    state.answerLocked = false;
    state.submittingAnswer = false;
    state.frozenTimerSec = null;
    state.questionStartMs = Date.now();
    renderQuestionUI();
  } catch (e) {
    if (isDailyQuestionAlreadyIssuedError(e)) {
      try {
        await submitImplicitDailyForfeit(uid);
        setStatus('');
        showPanel('hub');
        updateHubStartButton();
        return;
      } catch (e2) {
        setStatus('Nepodarilo sa uložiť výsledok: ' + (e2.message || 'chyba'));
        showPanel('hub');
        updateHubStartButton();
        return;
      }
    }
    $('question-loading').classList.add('hidden');
    $('question-error').classList.remove('hidden');
    $('question-error').textContent = userVisibleFirestoreError(e, 'Nepodarilo sa načítať otázku.');
  } finally {
    state.startingQuestion = false;
    updateHubStartButton();
  }
}

/** Po await Firestore: neprepisovať DOM, ak už používateľ prepol záložku alebo odišiel z panelu. */
function lbLeaderboardRenderStillValid(forTab, scope = state.lbScope, generation = state.lbScopeGeneration) {
  if (scope !== state.lbScope || generation !== state.lbScopeGeneration) return false;
  if (state.lbTab !== forTab) return false;
  const p = $('panel-leaderboards');
  return !!(p && !p.classList.contains('hidden'));
}

async function renderLeaderboardTab(forTab) {
  const scope = state.lbScope;
  const generation = state.lbScopeGeneration;
  renderLeaderboardScopeControl();
  const content = $('lb-content');
  const ch = $('lb-champions');
  if (!content || !ch) return;
  ch.innerHTML = '';
  content.textContent = 'Načítavam…';

  try {
    const local = LOCATION_LEADERBOARDS_ENABLED && scope !== PROFILE_WORLD && !['badges', 'myteam'].includes(forTab);
    const payload = local ? await loadLocationLeaderboard(scope) : null;
    if (!lbLeaderboardRenderStillValid(forTab, scope, generation)) return;
    const fields = { daily_today: 'dailyToday', daily_yesterday: 'dailyPrevious', weekly_stats: 'weekly',
      weekly_previous: 'weeklyPrevious', monthly_stats: 'monthly', monthly_previous: 'monthlyPrevious', streak_stats: 'streak' };
    const readLeaderboardDoc = (name) => local
      ? Promise.resolve({ exists: true, data: () => payload[fields[name]] || { entries: [] } })
      : db.collection('leaderboards').doc(name).get();
    if (forTab === 'day') {
      const [todayDoc, yestDoc] = await Promise.all([
        readLeaderboardDoc('daily_today'),
        readLeaderboardDoc('daily_yesterday')
      ]);
      if (!lbLeaderboardRenderStillValid(forTab, scope, generation)) return;
      const y = parseChampion(yestDoc);
      if (y) {
        ch.innerHTML = `<div class="daily-champ-row"><span class="daily-champ-label">Víťaz včera</span><span class="daily-champ-value">${escapeHtml(y.nickname)} <span class="daily-champ-sep">·</span> <span class="daily-champ-pts">${y.points} b.</span></span></div>`;
      }
      content.innerHTML = renderEntryList(parseLeaderboardEntries(todayDoc), true);
    } else if (forTab === 'week') {
      const [wDoc, pDoc] = await Promise.all([
        readLeaderboardDoc('weekly_stats'),
        readLeaderboardDoc('weekly_previous')
      ]);
      if (!lbLeaderboardRenderStillValid(forTab, scope, generation)) return;
      const prev = parseChampion(pDoc);
      if (prev) {
        ch.innerHTML = `<div class="daily-champ-row"><span class="daily-champ-label">Víťaz minulého týždňa</span><span class="daily-champ-value">${escapeHtml(prev.nickname)}${prev.points != null ? ` <span class="daily-champ-sep">·</span> <span class="daily-champ-pts">${prev.points} b.</span>` : ''}</span></div>`;
      }
      content.innerHTML = renderEntryList(parseLeaderboardEntries(wDoc), true);
    } else if (forTab === 'month') {
      const [mDoc, pDoc] = await Promise.all([
        readLeaderboardDoc('monthly_stats'),
        readLeaderboardDoc('monthly_previous')
      ]);
      if (!lbLeaderboardRenderStillValid(forTab, scope, generation)) return;
      const prev = parseChampion(pDoc);
      if (prev) {
        ch.innerHTML = `<div class="daily-champ-row"><span class="daily-champ-label">Víťaz minulého mesiaca</span><span class="daily-champ-value">${escapeHtml(prev.nickname)}${prev.points != null ? ` <span class="daily-champ-sep">·</span> <span class="daily-champ-pts">${prev.points} b.</span>` : ''}</span></div>`;
      }
      content.innerHTML = renderEntryList(parseLeaderboardEntries(mDoc), true);
    } else if (forTab === 'streak') {
      const sDoc = await readLeaderboardDoc('streak_stats');
      if (!lbLeaderboardRenderStillValid(forTab, scope, generation)) return;
      content.innerHTML = renderStreakList(parseStreakEntries(sDoc));
    } else if (forTab === 'badges') {
      const bDoc = await db.collection('badges').doc(state.user.uid).get();
      if (!lbLeaderboardRenderStillValid(forTab, scope, generation)) return;
      const d = bDoc.exists ? bDoc.data() : {};
      content.innerHTML = renderBadges(d);
    } else if (forTab === 'myteam') {
      const loc = state.profile.location.trim();
      if (!loc || loc === PROFILE_WORLD || !hasProfileTeam(state.profile.team)) {
        if (!lbLeaderboardRenderStillValid(forTab, scope, generation)) return;
        content.textContent = noTeamHint();
        return;
      }
      const lDoc = await db.collection('locations').doc(loc).get();
      if (!lbLeaderboardRenderStillValid(forTab, scope, generation)) return;
      if (!lDoc.exists) {
        content.innerHTML = '<p>Pre tvoju lokáciu nie sú dáta.</p>';
        return;
      }
      const raw = lDoc.data().seasonRanking;
      content.innerHTML = renderMyTeam(raw, state.profile.team);
    }
  } catch (e) {
    if (!lbLeaderboardRenderStillValid(forTab, scope, generation)) return;
    content.textContent = scope !== PROFILE_WORLD && !['badges', 'myteam'].includes(forTab)
      ? locationScopeError() : 'Chyba: ' + userVisibleFirestoreError(e);
  }
}

function escapeHtml(s) {
  const div = document.createElement('div');
  div.textContent = s;
  return div.innerHTML;
}

async function showProfilePanel(opts) {
  const fromHub = opts && opts.fromHub;
  if (!state.user) return;
  await loadUserProfileDoc(state.user.uid);
  profileEditBase = { ...state.profile };
  if (!state.locationsLoaded) await loadLocationsSelect();
  fillProfileBasics();
  await loadTeamsForLocation($('pf-location').value || state.profile.location);
  $('pf-team').value = state.profile.team;
  const back = $('btn-profile-back');
  if (back) back.classList.toggle('hidden', !fromHub);
  const head = $('profile-heading');
  if (head) head.textContent = fromHub ? 'Upraviť profil' : 'Profil';
  const apw = $('pf-avatar-picker-wrap');
  if (apw) apw.classList.add('hidden');
  const tgl = $('btn-toggle-avatar-picker');
  if (tgl) tgl.textContent = 'Vybrať avatara';
  showPanel('profile');
}

function renderHubProfileDetails() {
  const wrap = $('hub-profile-details');
  if (!wrap) return;
  const p = state.profile;
  const rows = [
    ['Prezývka', p.nickname || ''],
    ['Celé meno', p.full_name || ''],
    ['Lokácia', assignmentLabel(p.location || PROFILE_WORLD)],
    ['Tím', assignmentLabel(p.team || PROFILE_NONE)],
    ['Jazyk otázok', DAILY_QUESTION_LANGUAGE_LABELS[getDailyQuestionContentLanguage()]]
  ];
  wrap.innerHTML = rows
    .map(([k, v]) => {
      const val = v.trim() ? escapeHtml(v) : '<span class="daily-profile-missing">—</span>';
      return `<div class="daily-profile-row"><span class="daily-profile-label">${escapeHtml(k)}</span><span class="daily-profile-value">${val}</span></div>`;
    })
    .join('');
  updateHubProfileAvatar();
}

function renderEntryList(entries, showTime) {
  if (!entries.length) return '<p class="daily-lb-empty">Rebríček je prázdny alebo sa ešte prepočítava.</p>';
  return entries
    .map(
      (e) => `
    <div class="daily-lb-row">
      <span class="daily-lb-rank">${e.rank}</span>
      <span class="daily-lb-name">${escapeHtml(e.nickname)}</span>
      <span class="daily-lb-meta"><span class="daily-lb-pts">${e.points} b.</span>${showTime ? `<span class="daily-lb-sep">·</span><span class="daily-lb-time">${(e.timeMs / 1000).toFixed(1)} s</span>` : ''}</span>
    </div>`
    )
    .join('');
}

function renderStreakList(entries) {
  if (!entries.length) return '<p class="daily-lb-empty">Žiadne dáta.</p>';
  return entries
    .map(
      (e) => `
    <div class="daily-lb-row">
      <span class="daily-lb-rank">${e.rank}</span>
      <span class="daily-lb-name">${escapeHtml(e.nickname)}</span>
      <span class="daily-lb-meta"><span class="daily-lb-streak">${e.bestStreakDays} dní</span></span>
    </div>`
    )
    .join('');
}

function renderBadges(d) {
  const dw = d.daily_wins != null ? Number(d.daily_wins) : 0;
  const ww = d.weekly_wins != null ? Number(d.weekly_wins) : 0;
  const mw = d.monthly_wins != null ? Number(d.monthly_wins) : 0;
  const cs = d.current_streak != null ? Number(d.current_streak) : 0;
  const bs = d.best_streak != null ? Number(d.best_streak) : 0;
  return `
    <div class="daily-badges-grid">
      <div class="daily-badge-item"><span>${dw}</span>Víťazstiev dňa</div>
      <div class="daily-badge-item"><span>${ww}</span>Víťazstiev týždňa</div>
      <div class="daily-badge-item"><span>${mw}</span>Víťazstiev mesiaca</div>
      <div class="daily-badge-item"><span>${cs}</span>Aktuálna séria</div>
      <div class="daily-badge-item"><span>${bs}</span>Najlepšia séria</div>
    </div>`;
}

function renderMyTeam(raw, profileTeamName) {
  if (!Array.isArray(raw) || !raw.length) return '<p class="daily-lb-empty">Sezónne poradie tímov zatiaľ nie je k dispozícii.</p>';
  const myTeamNorm = (profileTeamName || '').trim().toLowerCase();
  const rows = raw
    .map((item) => {
      const m = item && typeof item === 'object' ? item : null;
      if (!m) return null;
      const team = String(m.team || '').trim();
      if (!hasProfileTeam(team)) return null;
      const pts =
        m.totalPoints != null
          ? Number(m.totalPoints)
          : m.points != null
            ? Number(m.points)
            : 0;
      return { team, pts };
    })
    .filter(Boolean)
    .sort((a, b) => b.pts - a.pts);
  if (!rows.length) return '<p class="daily-lb-empty">Žiadne tímy v poradí.</p>';
  return rows
    .map((e, i) => {
      const isMine = myTeamNorm.length > 0 && e.team.toLowerCase() === myTeamNorm;
      const rowClass = isMine ? 'daily-lb-row daily-myteam-row--mine' : 'daily-lb-row';
      return `
    <div class="${rowClass}">
      <span class="daily-lb-rank">${i + 1}</span>
      <span class="daily-lb-name">${escapeHtml(e.team)}</span>
      <span class="daily-lb-meta"><span class="daily-lb-pts">${e.pts} b.</span></span>
    </div>`;
    })
    .join('');
}

function scrollActiveLbTabIntoView() {
  requestAnimationFrame(() => {
    const active = document.querySelector('#panel-leaderboards .daily-lb-tab.active');
    if (active) {
      active.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    }
  });
}

/** Stav potiahnutia rebríčka (iOS PWA občas neodošle touchend – reset pri návrate na stránku). */
let lbSwipeG = null;
let lbSwipePtr = null;

function resetLeaderboardTouchState() {
  lbSwipeG = null;
  lbSwipePtr = null;
}

async function switchLeaderboardTab(lbKey) {
  if (!lbKey || !LB_TAB_ORDER.includes(lbKey)) return;
  state.lbTab = lbKey;
  document.querySelectorAll('.daily-lb-tab').forEach((b) => {
    b.classList.toggle('active', b.getAttribute('data-lb') === lbKey);
  });
  await renderLeaderboardTab(lbKey);
  if (state.lbTab === lbKey && $('panel-leaderboards') && !$('panel-leaderboards').classList.contains('hidden')) {
    scrollActiveLbTabIntoView();
  }
  void loadBadgesForCongratsAndMaybeShow();
}

function initLeaderboardSwipe() {
  const wrap = $('daily-lb-swipe');
  if (!wrap || wrap.dataset.lbSwipeInit) return;
  wrap.dataset.lbSwipeInit = '1';

  /** Min. posun pre prepnutie záložky (po celej oblasti pod hornými tlačidlami – aj priamo na riadkoch tabuľky). */
  const minDX = 48;
  /** Pri uzamknutí horizontálu: scroll zoznamu sa zastaví, aby „nežral“ potiahnutie. */
  const ratioLock = 1.22;
  const lockSlopPx = 10;
  const ratioEndLoose = 1.1;
  const ratioEndLocked = 1.02;

  function leaderboardsVisible() {
    const p = $('panel-leaderboards');
    return p && !p.classList.contains('hidden');
  }

  function trySwitchTab(dx, dy, wasHorizontalLocked) {
    if (!leaderboardsVisible()) return;
    const ratio = wasHorizontalLocked ? ratioEndLocked : ratioEndLoose;
    if (Math.abs(dx) < minDX) return;
    if (Math.abs(dx) < Math.abs(dy) * ratio) return;

    const idx = LB_TAB_ORDER.indexOf(state.lbTab);
    if (idx < 0) return;

    if (dx < 0) {
      if (idx < LB_TAB_ORDER.length - 1) void switchLeaderboardTab(LB_TAB_ORDER[idx + 1]);
    } else if (idx > 0) {
      void switchLeaderboardTab(LB_TAB_ORDER[idx - 1]);
    }
  }

  wrap.addEventListener(
    'touchstart',
    (e) => {
      if (!leaderboardsVisible() || e.touches.length !== 1) return;
      lbSwipeG = {
        x0: e.touches[0].clientX,
        y0: e.touches[0].clientY,
        horizontal: false,
        touch: true
      };
    },
    { capture: true, passive: true }
  );

  wrap.addEventListener(
    'touchmove',
    (e) => {
      const g = lbSwipeG;
      if (!g || !g.touch || e.touches.length !== 1) return;
      const t = e.touches[0];
      const dx = t.clientX - g.x0;
      const dy = t.clientY - g.y0;
      if (!g.horizontal) {
        if (Math.abs(dx) > lockSlopPx && Math.abs(dx) > Math.abs(dy) * ratioLock) {
          g.horizontal = true;
        }
      }
      if (g.horizontal) {
        e.preventDefault();
      }
    },
    { capture: true, passive: false }
  );

  wrap.addEventListener(
    'touchend',
    (e) => {
      const g = lbSwipeG;
      if (!g || !g.touch) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - g.x0;
      const dy = t.clientY - g.y0;
      const locked = g.horizontal;
      lbSwipeG = null;
      trySwitchTab(dx, dy, locked);
    },
    { capture: true, passive: true }
  );

  wrap.addEventListener(
    'touchcancel',
    () => {
      lbSwipeG = null;
    },
    { capture: true }
  );

  wrap.addEventListener(
    'pointerdown',
    (e) => {
      if (e.pointerType === 'touch') return;
      if (e.button !== 0 || !leaderboardsVisible()) return;
      lbSwipePtr = { x0: e.clientX, y0: e.clientY, id: e.pointerId };
    },
    { capture: true }
  );

  wrap.addEventListener(
    'pointerup',
    (e) => {
      const ptr = lbSwipePtr;
      if (!ptr || e.pointerId !== ptr.id) return;
      const dx = e.clientX - ptr.x0;
      const dy = e.clientY - ptr.y0;
      lbSwipePtr = null;
      trySwitchTab(dx, dy, false);
    },
    { capture: true }
  );

  wrap.addEventListener('pointercancel', () => {
    lbSwipePtr = null;
  });

  /* iOS PWA: občas chýba touchend / zostane „visieť“ gesture po pozastavení aplikácie */
  const thawLeaderboards = () => {
    resetLeaderboardTouchState();
  };
  document.addEventListener('visibilitychange', thawLeaderboards);
  window.addEventListener('pageshow', (ev) => {
    if (ev.persisted) thawLeaderboards();
  });
}

async function openLeaderboards() {
  state.lbScope = leaderboardScopes(state.profile.location)[0];
  state.lbScopeGeneration++;
  renderLeaderboardScopeControl();
  showPanel('leaderboards');
  const wait = pendingLeaderboardRefreshPromise;
  if (wait) {
    try {
      await wait;
    } catch (e) {
      /* chyba už v console z refreshLeaderboardsOnServer */
    }
  }
  await switchLeaderboardTab('day');
}

async function refreshUIForUserImpl() {
  const u = state.user;
  if (!u) {
    showPanel('auth');
    return;
  }
  if (state.activePanel === 'auth') {
    setStatus('Načítavam účet…', 'progress');
  } else {
    setStatus('');
  }
  try {
    await ensureDailyQuestionClientRegistered();
    await Promise.all([loadUserProfileDoc(u.uid), refreshDailyPlayStateFromServerCoalesced(u.uid)]);

    if (!profileComplete()) {
      await showProfilePanel({ fromHub: false });
      setStatus('');
      return;
    }

    showPanel('hub');
    renderHubProfileDetails();
    const mail = u.email || '';
    $('hub-greeting').textContent = `Ahoj, ${state.profile.nickname}!${mail ? ` (${mail})` : ''}`;
    updateHubStartButton();
    setStatus('');
    if (!state.answeredToday && loadCommittedDailySubmission(u.uid)) {
      setStatus('Odpoveď je uzamknutá a čaká na odoslanie.');
      flushCommittedDailySubmission(u.uid).catch((e) => console.warn('[Daily] retry committed submission', e));
    }
    loadBadgesForCongratsAndMaybeShow().catch((e) => {
      console.warn('[Daily] badges po hube', e);
    });
  } catch (err) {
    console.error('[Daily] refreshUIForUser', err);
    setStatus('Chyba pri načítaní účtu: ' + userVisibleFirestoreError(err, 'skús znova obnoviť stránku.'));
  }
}

function refreshUIForUser() {
  if (refreshUIForUserPromise) return refreshUIForUserPromise;
  refreshUIForUserPromise = refreshUIForUserImpl().finally(() => {
    refreshUIForUserPromise = null;
  });
  return refreshUIForUserPromise;
}

function formatAuthError(e) {
  const code = e?.code || '';
  if (code === 'auth/network-request-failed') {
    return (
      'Sieťové prihlásenie zlyhalo (často blokovač reklám, VPN alebo režim súkromia). Skús ich vypnúť alebo iný prehliadač. ' +
      'Ak problém trvá: Google Cloud Console → Credentials → API kľúč pre tento web musí mať v API restrictions zapnuté aspoň „Identity Toolkit API“ a v Application restrictions buď „None“, alebo správnu webovú doménu (vrátane www).'
    );
  }
  if (
    code === 'auth/popup-closed-by-user' ||
    code === 'auth/cancelled-popup-request' ||
    code === 'auth/user-cancelled'
  ) {
    return '';
  }
  return e?.message || 'Prihlásenie zlyhalo.';
}

/**
 * Prihlásenie: predvolene popup (aj v PWA; ak zlyhá, záložný redirect).
 * Vynútiť len redirect: QB_GOOGLE_USE_REDIRECT = true.
 */
async function signInGoogle() {
  setStatus('');
  if (window.QB_GOOGLE_USE_REDIRECT === true) {
    try {
      await auth.signInWithRedirect(googleProvider);
    } catch (e) {
      setStatus(formatAuthError(e));
    }
    return;
  }

  try {
    await auth.signInWithPopup(googleProvider);
  } catch (e) {
    const code = e?.code || '';
    if (
      code === 'auth/popup-blocked' ||
      code === 'auth/operation-not-supported-in-this-environment' ||
      code === 'auth/internal-error'
    ) {
      try {
        await auth.signInWithRedirect(googleProvider);
      } catch (e2) {
        setStatus(formatAuthError(e2));
      }
      return;
    }
    setStatus(formatAuthError(e));
  }
}

function wireEvents() {
  $('btn-google').onclick = () => signInGoogle();

  $('form-profile').onsubmit = async (ev) => {
    ev.preventDefault();
    setStatus('');
    const desired = {
      nickname: $('pf-nickname').value.trim(),
      full_name: $('pf-fullname').value.trim(),
      location: $('pf-location').value.trim(),
      team: $('pf-team').value.trim(),
      avatar_index: Math.max(0, Math.min(AVATAR_MAX_INDEX, parseInt($('pf-avatar-index').value, 10) || 0)),
      daily_question_language: normalizeDailyQuestionLanguage($('pf-daily-language').value)
    };
    if (!profileComplete(desired)) {
      setStatus('Vyplň všetky polia.');
      return;
    }
    try {
      await saveUserProfileDoc(desired);
      await refreshUIForUser();
    } catch (e) {
      setStatus('Uloženie profilu zlyhalo: ' + (e.message || ''));
    }
  };

  $('pf-location').onchange = async () => {
    const loc = $('pf-location').value;
    $('pf-team').value = PROFILE_NONE;
    updateAutomaticLanguageLabel();
    await loadTeamsForLocation(loc);
  };

  $('btn-start').onclick = () => startQuestionFlow();
  $('btn-leaderboards').onclick = () => openLeaderboards();
  $('btn-signout').onclick = () => auth.signOut();

  $('btn-edit-profile').onclick = async () => {
    await showProfilePanel({ fromHub: true });
  };

  $('btn-profile-back').onclick = async () => {
    showPanel('hub');
    await syncHubAnswerState();
    await loadBadgesForCongratsAndMaybeShow();
  };

  $('btn-toggle-avatar-picker').onclick = () => {
    buildAvatarPicker();
    const wrap = $('pf-avatar-picker-wrap');
    const btn = $('btn-toggle-avatar-picker');
    if (!wrap || !btn) return;
    wrap.classList.toggle('hidden');
    const open = !wrap.classList.contains('hidden');
    btn.textContent = open ? 'Skryť výber avatara' : 'Vybrať avatara';
  };

  $('btn-q-back').onclick = async () => {
    if (state.question && !state.answerLocked && !state.submittingAnswer) {
      submitAnswer({ abandon: true });
      return;
    }
    clearTimer();
    showPanel('hub');
    await syncHubAnswerState();
    await loadBadgesForCongratsAndMaybeShow();
  };

  $('btn-q-submit').onclick = () => {
    if (state.answerLocked || state.submittingAnswer || !state.selectedLetter) return;
    submitAnswer({});
  };

  $('btn-result-lb').onclick = () => openLeaderboards();
  $('btn-result-hub').onclick = async () => {
    showPanel('hub');
    await syncHubAnswerState();
    await loadBadgesForCongratsAndMaybeShow();
  };

  $('btn-lb-back').onclick = async () => {
    showPanel('hub');
    await syncHubAnswerState();
  };

  document.querySelectorAll('.daily-lb-tab').forEach((btn) => {
    btn.onclick = async () => {
      await switchLeaderboardTab(btn.getAttribute('data-lb'));
    };
  });

  initLeaderboardSwipe();

  const badgeOverlay = $('badge-congrats-overlay');
  const closeBadge = () => {
    const t = badgeOverlay?.dataset.currentType;
    markBadgeCongratsDismissed(t || '');
  };
  $('badge-congrats-close').onclick = closeBadge;
  if (badgeOverlay) {
    badgeOverlay.addEventListener('click', (ev) => {
      if (ev.target === badgeOverlay) closeBadge();
    });
  }
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    const o = $('badge-congrats-overlay');
    if (o && !o.classList.contains('hidden')) closeBadge();
  });
}

/** Apple mobil / tablet: iPhone, iPad, iPod + iPadOS desktop UA. Zahŕňa Safari, Chrome, Firefox… na iOS (všetky používajú WebKit; UA stále obsahuje iPhone/iPad). */
function isAppleTouchDeviceForPwa() {
  const ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod/.test(ua)) return true;
  try {
    if (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) return true;
  } catch (e) {
    /* ignore */
  }
  return false;
}

function initApplePwaBanner() {
  if (!isAppleTouchDeviceForPwa()) return;

  if (window.navigator.standalone === true) return;
  try {
    if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return;
  } catch (e) {
    /* ignore */
  }

  try {
    if (window.localStorage.getItem('qb_daily_ios_pwa_dismiss') === '1') return;
  } catch (e) {
    /* súkromné okno / blokované úložisko */
  }

  const el = document.getElementById('daily-ios-pwa-banner');
  if (!el) return;
  el.classList.remove('hidden');

  const btn = document.getElementById('daily-ios-pwa-dismiss');
  if (btn) {
    btn.addEventListener('click', () => {
      el.classList.add('hidden');
      try {
        window.localStorage.setItem('qb_daily_ios_pwa_dismiss', '1');
      } catch (e2) {
        /* ignore */
      }
    });
  }
}

async function boot() {
  try {
    await db.enableNetwork();
  } catch (e) {
    /* ignore */
  }

  try {
    wireEvents();
  } catch (e) {
    setStatus('Chyba rozhrania: ' + (e.message || ''));
    return;
  }

  initApplePwaBanner();

  const authDbg = window.QB_AUTH_DEBUG === true;

  /**
   * WebKit / iOS: ak sa onAuthStateChanged zaregistruje pred spracovaním návratu z Google,
   * prvý beh s user=null „zamrzne“ UI; getRedirectResult musí ísť pred listenerom (Firebase odporúča).
   */
  try {
    const result = await auth.getRedirectResult();
    if (authDbg) {
      if (result && result.user) {
        console.log('[Auth] getRedirectResult: OK', { uid: result.user.uid, email: result.user.email });
      } else {
        console.log(
          '[Auth] getRedirectResult: null / bez usera — pri bežnom načítaní stránky (bez návratu z Google) je to normálne, NIE je to sám o sebe dôkaz third-party cookies.'
        );
      }
    }
    if (result && result.user) {
      setStatus('');
    }
  } catch (e) {
    const code = e?.code || '';
    let msg = formatAuthError(e);
    if (code === 'auth/unauthorized-domain') {
      msg =
        'Doména stránky nie je v Firebase → Authentication → Settings → Authorized domains. Pridaj presne túto adresu (vrátane www alebo bez www).';
    } else if (code === 'auth/operation-not-allowed') {
      msg = 'V Firebase Console → Authentication → Sign-in method zapni Google.';
    }
    console.warn('[Daily] getRedirectResult', code, e);
    if (msg) setStatus(msg);
  }

  if (typeof auth.authStateReady === 'function') {
    try {
      await auth.authStateReady();
      if (authDbg) {
        console.log('[Auth] authStateReady hotovo, aktuálny user z auth:', auth.currentUser ? auth.currentUser.uid : null);
      }
    } catch (e) {
      /* ignore */
    }
  }

  auth.onAuthStateChanged(async (user) => {
    if (authDbg) {
      console.log('[Auth] onAuthStateChanged', user ? { uid: user.uid, email: user.email, name: user.displayName } : 'žiadny');
    }
    try {
      state.user = user;
      if (!user) {
        state.pendingBadgeCongrats = [];
        state.lastBadgesSnapshot = null;
        showPanel('auth');
        return;
      }
      await refreshUIForUser();
    } catch (err) {
      console.error('[Daily] onAuthStateChanged', err);
      setStatus('Chyba prihlásenia: ' + (err.message || ''));
    }
  });

  function tryRefreshUiIfLoggedInButAuthPanel() {
    const u = auth.currentUser;
    if (!u || state.activePanel !== 'auth') return;
    state.user = u;
    refreshUIForUser().catch((err) => {
      console.error('[Daily] auth UI sync po návrate na stránku', err);
      setStatus('Chyba pri načítaní účtu: ' + userVisibleFirestoreError(err, 'skús znova obnoviť stránku.'));
    });
  }

  function trySyncHubAfterReturn() {
    if (!auth.currentUser || state.activePanel !== 'hub') return;
    syncHubAnswerState().catch((e) => console.warn('[Daily] hub sync po návrate', e));
  }

  window.addEventListener('pageshow', () => {
    tryRefreshUiIfLoggedInButAuthPanel();
    trySyncHubAfterReturn();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      tryRefreshUiIfLoggedInButAuthPanel();
      trySyncHubAfterReturn();
    }
  });
}

boot();
