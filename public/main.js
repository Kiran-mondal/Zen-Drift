// Zen Drift — boot, input, camera, HUD and screen flow.

import { createGame, step, serialize, revive, equipItemById, chestInReach } from '/game/engine/game.js';
import { ITEMS, STARTER, itemById, SLOT_LABEL, slotOf } from '/game/engine/items.js';
import { ABILITIES, nightNow, stateNow, recallToCamp, sleepTillDawn } from '/game/engine/game.js';
import { PETS } from '/game/engine/pet.js';
import { RANKS, POINTS, pointsFor, rankFor } from '/game/rank.js';
import { THEMES, activeTheme, daysLeftLabel, petSkin, themeSummary } from '/game/engine/events.js';
import { telegram } from '/shared/telegram.js';
import { createLive } from '/game/live.js';
import { createCoop, peerPosition } from '/game/coop.js';
import { createLogin, isGuest, readSession, writeSession } from '/shared/login.js';
import { createTelemetry } from '/shared/telemetry.js';

const VERSION = 'v3.0.0';
const ENGINE = 'ZenCore';
const BUILT = '2026-12-05';
const SAVE_KEY = 'zendrift_save_v1';
const SAVE_BACKUP = 'zendrift_save_backup';
const OLD_SAVE_KEY = 'emberfall_save_v1'; // carried over from the pre-rename build
const NAME_KEY = 'zendrift_hero';
const GENDER_KEY = 'zendrift_gender';
const PET_KEY = 'zendrift_pet';
const OLD_NAME_KEY = 'emberfall_hero';

// There is one canvas now. The 2D world renderer was removed with it: keeping a
// second way to draw the same game meant every feature had to be built twice, and
// the two drifted apart until the 3D view looked like a different game.
const canvas3d = document.getElementById('stage3d');
const canvas = canvas3d;
let renderer3d = null;
const view3d = true;

/* The camera maths still asks for a viewport size and a resize call. The 3D
   renderer resizes itself, so this is the smallest stand-in that keeps the camera
   code working without dragging the old 2D renderer back in. */
const renderer = {
  get size() {
    return { W: window.innerWidth, H: window.innerHeight };
  },
  resize() { /* the 3D renderer listens for the window resize itself */ },
};

const el = {
  hud: document.getElementById('hud'),
  lvl: document.getElementById('lvl'),
  region: document.getElementById('region'),
  live: document.getElementById('live'),
  hpFill: document.getElementById('hpFill'),
  hpText: document.getElementById('hpText'),
  xpFill: document.getElementById('xpFill'),
  gold: document.getElementById('gold'),
  potions: document.getElementById('potions'),
  kills: document.getElementById('kills'),
  bossBar: document.getElementById('bossBar'),
  bossFill: document.getElementById('bossFill'),
  hint: document.getElementById('hint'),
  toasts: document.getElementById('toasts'),
  touch: document.getElementById('touch'),
  stick: document.getElementById('stick'),
  knob: document.getElementById('knob'),
  btnAttack: document.getElementById('btnAttack'),
  btnDodge: document.getElementById('btnDodge'),
  btnHeal: document.getElementById('btnHeal'),
  btnLayout: document.getElementById('btnLayout'),
  btnLayoutDone: document.getElementById('btnLayoutDone'),
  btnLayoutReset: document.getElementById('btnLayoutReset'),
  heroName: document.getElementById('heroName'),
  build: document.getElementById('build'),
  createName: document.getElementById('createName'),
  createStatus: document.getElementById('createStatus'),
  btnCreate: document.getElementById('btnCreate'),
  lobbyName: document.getElementById('lobbyName'),
  lobbyDetail: document.getElementById('lobbyDetail'),
  lobbyAvatar: document.getElementById('lobbyAvatar'),
  btnRename: document.getElementById('btnRename'),
  renameRow: document.getElementById('renameRow'),
  renameName: document.getElementById('renameName'),
  btnRenameSave: document.getElementById('btnRenameSave'),
  renameStatus: document.getElementById('renameStatus'),
  bagListWeapons: document.getElementById('bagWeapons'),
  bagListBagWeapons: document.getElementById('bagBagWeapons'),
  bagListShirts: document.getElementById('bagShirts'),
  bagListOutfits: document.getElementById('bagOutfits'),
  btnBag: document.getElementById('btnBag'),
  btnBagClose: document.getElementById('btnBagClose'),
  updateBanner: document.getElementById('updateBanner'),
  updateReload: document.getElementById('updateReload'),
  legends: document.getElementById('legends'),
  legends2: document.getElementById('legends2'),
  saveInfo: document.getElementById('saveInfo'),
  summary: document.getElementById('summary'),
  victoryStatus: document.getElementById('victoryStatus'),
  newsList: document.getElementById('newsList'),
  buildId: document.getElementById('buildId'),
  coopHud: document.getElementById('coopHud'),
  coopRoom: document.getElementById('coopRoom'),
  coopPeers: document.getElementById('coopPeers'),
  screens: {
    login: document.getElementById('screenLogin'),
    create: document.getElementById('screenCreate'),
    bag: document.getElementById('screenBag'),
    title: document.getElementById('screenTitle'),
    pause: document.getElementById('screenPause'),
    death: document.getElementById('screenDeath'),
    victory: document.getElementById('screenVictory'),
  },
};

const pageBuild = document.querySelector('meta[name="zendrift-build"]')?.content || 'dev';
el.build.textContent = VERSION;
if (el.buildId) el.buildId.textContent = pageBuild;

/* The event on the calendar right now. Its colours, words and companion skin
   are the only things a season may change — never a number in the engine. */
const theme = activeTheme();
const themeInfo = themeSummary(theme);

const telemetry = createTelemetry({ version: VERSION });
telemetry.start();

/* The served build id. The shell carries it in a meta tag; if this copy was
   served as a plain file (no rewrite), ask the API, so the footer always names
   the deploy that is actually running. */
async function stampBuild() {
  let build = pageBuild;
  if (!build || build === 'dev') {
    try {
      const res = await fetch('/api/version', { cache: 'no-store' });
      if (res.ok) build = (await res.json()).build || build;
    } catch {
      /* offline: the footer keeps what it has */
    }
  }
  if (!build) return;
  const meta = document.querySelector('meta[name="zendrift-build"]');
  if (meta) meta.content = build;
  if (el.buildId) el.buildId.textContent = build;
}

// Inside Telegram the player already has a name — offer it when they create
// their character. The name input lives on the create screen now.
const tgUser = telegram.user();
const suggestedName =
  localStorage.getItem(NAME_KEY) || localStorage.getItem(OLD_NAME_KEY) || tgUser?.name || '';
if (suggestedName) el.createName.value = suggestedName.slice(0, 16);

let game = null;
// True while `game` is only the quiet world behind the title screen: it must
// never be written over a real save.
let demoWorld = false;
// Co-op starts switched off: no URL, no socket, every call a no-op. startLive()
// swaps in a real one when /api/config reports a gateway.
let coop = createCoop({ url: '' });
let coopNotice = '';
let running = false;
let paused = false;
let last = 0;
let saveTimer = 0;
let victorySent = false;
let live = null;

const camera = { x: 0, y: 0 };
const keys = new Set();
const pressed = { attack: false, dodge: false, interact: false, heal: false, skill: null };
const stick = { x: 0, y: 0, active: false, id: null };

/* ------------------------------------------------------- touch layout ---
   Every control is a separate button the player can drag anywhere: left thumb
   drives the stick, right thumb everything else. Positions live in
   localStorage, so a phone keeps its own arrangement. */

const LAYOUT_KEY = 'zendrift_layout_v1';
const BASE_SIZE = { stick: 140, attack: 96, dodge: 68, heal: 68, skill1: 64, skill2: 64 };
const CONTROLS = {
  stick: el.stick,
  attack: el.btnAttack,
  dodge: el.btnDodge,
  heal: el.btnHeal,
  skill1: document.getElementById('btnSkill1'),
  skill2: document.getElementById('btnSkill2'),
};
let layout = null;
let customLayout = false;
let editing = false;

function layoutViewport() {
  const vv = window.visualViewport;
  return {
    W: Math.round(vv ? vv.width : window.innerWidth),
    H: Math.round(vv ? vv.height : window.innerHeight),
  };
}

function controlScale() {
  const h = layoutViewport().H;
  if (h < 420) return 0.72;
  if (h < 520) return 0.82;
  if (h < 640) return 0.92;
  return 1;
}

const MIN_TAP = 56;   // anything smaller than this is hard to hit with a thumb
const MIN_STICK = 96;

const MIN_SCALE = 0.75;
const MAX_SCALE = 1.6;

function sizeOf(name) {
  const scale = (layout && layout[name] && layout[name].s) || 1;
  const scaled = Math.round(BASE_SIZE[name] * controlScale() * scale);
  const floor = name === 'stick' ? MIN_STICK : MIN_TAP;
  return Math.max(floor, scaled);
}

function defaultLayout() {
  const { W, H } = layoutViewport();
  const m = 14;
  const a = sizeOf('attack');
  const s = sizeOf('stick');
  const d = sizeOf('dodge');
  const p = sizeOf('heal');
  const gap = 10;
  const k = sizeOf('skill1');
  // The thumb sits on attack at the bottom-right, so the two abilities are laid on
  // an arc around it - the shape a hand already makes - rather than in a row beside
  // it. Heal and dodge move to the bottom centre, where the other thumb reaches.
  const ax = W - m - a;
  const ay = H - m - a;
  const cx = ax + a / 2;
  const cy = ay + a / 2;
  const radius = a / 2 + k / 2 + 12;
  const onArc = (deg) => ({
    x: Math.round(cx + Math.cos((deg * Math.PI) / 180) * radius - k / 2),
    y: Math.round(cy - Math.sin((deg * Math.PI) / 180) * radius - k / 2),
  });
  return {
    stick: { x: m + 4, y: H - m - s },
    attack: { x: ax, y: ay },
    skill1: onArc(152),          // up and to the left of the sword
    skill2: onArc(196),          // further round, on the same arc
    dodge: { x: Math.round(W / 2 - d - 8), y: H - m - d },
    heal: { x: Math.round(W / 2 + 8), y: H - m - p },
  };
}

function clampLayout() {
  const { W, H } = layoutViewport();
  for (const name of Object.keys(CONTROLS)) {
    const size = sizeOf(name);
    const pos = layout[name] || { x: 0, y: 0 };
    pos.x = Math.min(Math.max(4, pos.x), Math.max(4, W - size - 4));
    pos.y = Math.min(Math.max(4, pos.y), Math.max(4, H - size - 4));
    layout[name] = pos;
  }
}

function applyLayout() {
  for (const [name, node] of Object.entries(CONTROLS)) {
    const size = sizeOf(name);
    node.style.width = `${size}px`;
    node.style.height = `${size}px`;
    node.style.left = `${Math.round(layout[name].x)}px`;
    node.style.top = `${Math.round(layout[name].y)}px`;
  }
}

function saveLayout() {
  try {
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
  } catch {
    /* private mode: the layout just won't persist */
  }
}

function resetLayout() {
  layout = defaultLayout();
  customLayout = false;
  clampLayout();
  applyLayout();
  try {
    localStorage.removeItem(LAYOUT_KEY);
  } catch {
    /* ignore */
  }
}

function setEditing(on) {
  editing = on;
  el.touch.classList.toggle('editing', on);
  el.btnLayout.classList.toggle('hidden', on);
  el.btnLayoutDone.classList.toggle('hidden', !on);
  el.btnLayoutReset.classList.toggle('hidden', !on);
  selectControl(selectedControl);
  if (on) {
    clampLayout();
    applyLayout();
  }
}

let selectedControl = 'attack';

function selectControl(name) {
  selectedControl = name;
  for (const [key, node] of Object.entries(CONTROLS)) {
    node.classList.toggle('selected', editing && key === name);
  }
}

function nudgeSize(delta) {
  const name = selectedControl;
  if (!layout[name]) return;
  const current = layout[name].s || 1;
  const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.round((current + delta) * 100) / 100));
  layout[name].s = next;
  customLayout = true;
  clampLayout();
  applyLayout();
  saveLayout();
}

function attachDrag(name, node) {
  let dragging = false;
  let pointerId = null;
  let grabX = 0;
  let grabY = 0;

  node.addEventListener('pointerdown', (e) => {
    if (!editing) return;
    e.preventDefault();
    e.stopPropagation();
    dragging = true;
    selectControl(name);
    pointerId = e.pointerId;
    node.setPointerCapture(e.pointerId);
    grabX = e.clientX - layout[name].x;
    grabY = e.clientY - layout[name].y;
  });

  node.addEventListener('pointermove', (e) => {
    if (!dragging || e.pointerId !== pointerId) return;
    e.preventDefault();
    layout[name].x = e.clientX - grabX;
    layout[name].y = e.clientY - grabY;
    clampLayout();
    applyLayout();
  });

  const end = (e) => {
    if (!dragging || (e && e.pointerId !== undefined && e.pointerId !== pointerId)) return;
    dragging = false;
    pointerId = null;
    saveLayout();
    customLayout = true;
  };
  node.addEventListener('pointerup', end);
  node.addEventListener('pointercancel', end);
}

/**
 * Two fingers on the control layer resize the selected control. A phone has no
 * plus or minus key, and Kiran does not want the extra buttons on screen.
 */
function attachPinch() {
  const layer = el.touch;
  const points = new Map();
  let startGap = 0;
  let startScale = 1;

  layer.addEventListener('pointerdown', (e) => {
    if (!editing) return;
    points.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (points.size === 2) {
      const [a, b] = [...points.values()];
      startGap = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      startScale = layout[selectedControl]?.s || 1;
    }
  });

  layer.addEventListener('pointermove', (e) => {
    if (!editing || !points.has(e.pointerId)) return;
    points.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (points.size !== 2 || !startGap) return;
    const [a, b] = [...points.values()];
    const gap = Math.hypot(a.x - b.x, a.y - b.y);
    const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, startScale * (gap / startGap)));
    layout[selectedControl] = layout[selectedControl] || { x: 0, y: 0 };
    layout[selectedControl].s = Math.round(next * 100) / 100;
    customLayout = true;
    clampLayout();
    applyLayout();
  });

  const clear = (e) => {
    points.delete(e.pointerId);
    if (points.size < 2) startGap = 0;
    if (editing) saveLayout();
  };
  layer.addEventListener('pointerup', clear);
  layer.addEventListener('pointercancel', clear);
}

function initLayout() {
  try {
    const raw = localStorage.getItem(LAYOUT_KEY);
    if (raw) {
      layout = JSON.parse(raw);
      customLayout = true;
    }
  } catch {
    layout = null;
  }
  if (!layout || !layout.stick) {
    layout = defaultLayout();
    customLayout = false;
  }
  clampLayout();
  applyLayout();
  for (const [name, node] of Object.entries(CONTROLS)) attachDrag(name, node);
}

/* --------------------------------------------------------------- 3D view */

function applyView3d() {
  canvas3d.classList.remove('hidden');
  // the street gradient and the title wash were painted over the 2D canvas; with
  // the 3D scene behind them they would hide it
  document.querySelector('.lobby')?.classList.add('street-off');
  document.getElementById('screenTitle')?.classList.add('street-off');
}

let renderer3dModule = null;

/* There is nothing to choose any more: the 3D view is the game. It is built once,
   at boot, and the only thing that can go wrong is a device with no WebGL - which
   gets a card that says so instead of a black rectangle. */
async function bootRenderer3d() {
  try {
    if (!renderer3dModule) renderer3dModule = await import('/game/render3d.js');
    renderer3d = renderer3dModule.createRenderer3D(canvas3d, {
      onContextLost: () => {
        // A phone that slept can come back without a GL context. There is no 2D
        // to fall back to now, so the honest thing is to offer a reload.
        renderer3d = null;
        showNoWebgl('The graphics stopped on this device.');
      },
    });
    applyView3d();
  } catch {
    renderer3d = null;
    showNoWebgl('This device cannot show ZenDrift.');
  }
}

function showNoWebgl(message) {
  let card = document.getElementById('noWebgl');
  if (!card) {
    card = document.createElement('div');
    card.id = 'noWebgl';
    card.className = 'no-webgl';
    card.innerHTML = `
      <div class="no-webgl-card">
        <h2>ZenDrift needs WebGL</h2>
        <p id="noWebglWhy"></p>
        <p class="tag">A recent Chrome, Safari or Firefox on a phone or a laptop will run it.
          If the game was open for a long time, the graphics can be handed back by reloading.</p>
        <button class="primary" type="button" onclick="location.reload()">Reload</button>
      </div>`;
    document.body.append(card);
  }
  const why = document.getElementById('noWebglWhy');
  if (why) why.textContent = message;
}

el.btnLayout.addEventListener('click', () => setEditing(true));
el.btnLayoutDone.addEventListener('click', () => setEditing(false));
el.btnLayoutReset.addEventListener('click', () => {
  resetLayout();
  setEditing(false);
});

/* ------------------------------------------------------------------ input */

const MOVE_KEYS = {
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  w: [0, -1],
  s: [0, 1],
  a: [-1, 0],
  d: [1, 0],
  W: [0, -1],
  S: [0, 1],
  A: [-1, 0],
  D: [1, 0],
};

window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement) return;
  if (MOVE_KEYS[e.key]) {
    keys.add(e.key.length === 1 ? e.key.toLowerCase() : e.key);
    e.preventDefault();
    return;
  }
  switch (e.key) {
    case 'j':
    case 'J':
    case ' ':
      pressed.attack = true;
      e.preventDefault();
      break;
    case 'Shift':
      pressed.dodge = true;
      break;
    case 'e':
    case 'E':
      pressed.interact = true;
      break;
    case 'q':
    case 'Q':
      pressed.heal = true;
      break;
    case '1':
      pressed.skill = 'whirl';
      e.preventDefault();
      break;
    case '2':
      pressed.skill = 'nova';
      e.preventDefault();
      break;
    case '+':
    case '=':
      if (editing) {
        nudgeSize(0.1);
        e.preventDefault();
      }
      break;
    case '-':
    case '_':
      if (editing) {
        nudgeSize(-0.1);
        e.preventDefault();
      }
      break;
    case 'i':
    case 'I':
      if (!running) break;
      if (el.screens.bag && !el.screens.bag.classList.contains('hidden')) closeBag();
      else openBag();
      e.preventDefault();
      break;
    case 'Escape':
      if (running) togglePause();
      break;
    default:
      break;
  }
});

window.addEventListener('keyup', (e) => {
  if (MOVE_KEYS[e.key]) keys.delete(e.key.length === 1 ? e.key.toLowerCase() : e.key);
});

function keyboardVector() {
  let x = 0;
  let y = 0;
  for (const key of keys) {
    const v = MOVE_KEYS[key] || MOVE_KEYS[key.toUpperCase?.()] || null;
    if (v) {
      x += v[0];
      y += v[1];
    }
  }
  return { x, y };
}

/* -------------------------------------------------------- touch controls */

// The buttons are always there: a thumb uses them, a mouse can too. A device
// with a keyboard also gets the key printed on each button — worked out from
// what the device can do rather than from one media query, because some
// browsers answer "pointer: none" on an ordinary desktop.
const hasKeyboard =
  window.matchMedia('(hover: hover) and (pointer: fine)').matches ||
  (!('ontouchstart' in window) && !window.matchMedia('(pointer: coarse)').matches);
document.documentElement.classList.toggle('has-keyboard', hasKeyboard);
el.touch.classList.remove('hidden');

function stickMove(e) {
  const rect = el.stick.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  let dx = e.clientX - cx;
  let dy = e.clientY - cy;
  const max = rect.width / 2 - 12;
  const len = Math.hypot(dx, dy);
  if (len > max) {
    dx = (dx / len) * max;
    dy = (dy / len) * max;
  }
  stick.x = dx / max;
  stick.y = dy / max;
  el.knob.style.transform = `translate(${dx}px, ${dy}px)`;
}

el.stick.addEventListener('pointerdown', (e) => {
  if (editing) return;
  stick.active = true;
  stick.id = e.pointerId;
  el.stick.setPointerCapture(e.pointerId);
  stickMove(e);
  e.preventDefault();
});

el.stick.addEventListener('pointermove', (e) => {
  if (!editing && stick.active && e.pointerId === stick.id) stickMove(e);
});

function endStick(e) {
  if (e && e.pointerId !== undefined && e.pointerId !== stick.id) return;
  stick.active = false;
  stick.id = null;
  stick.x = 0;
  stick.y = 0;
  el.knob.style.transform = 'translate(0, 0)';
}

el.stick.addEventListener('pointerup', endStick);
el.stick.addEventListener('pointercancel', endStick);
el.stick.addEventListener('lostpointercapture', endStick);

function bindButton(id, action) {
  const node = document.getElementById(id);
  node.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (editing) return;
    pressed[action] = true;
  });
}

bindButton('btnAttack', 'attack');
bindButton('btnDodge', 'dodge');
bindButton('btnInteract', 'interact');
bindButton('btnHeal', 'heal');

/* ---------------------------------------------------------------- screens */

function showScreen(name) {
  appReady = true;                 // the boot decided; the splash may still hold it
  // Nothing may appear over the splash: the branding comes first.
  if (!splashDone) {
    pendingScreen = name;
    return;
  }
  if (name !== 'title') stopLobbyWeather();
  if (name === 'title') offerSeasonEvent();      // the lobby is up: offer the season once
  // Moving buttons is a lobby job: a fight needs the thumbs, not a menu.
  el.btnLayout?.classList.toggle('hidden', name !== 'title');
  for (const [key, node] of Object.entries(el.screens)) {
    node.classList.toggle('hidden', key !== name);
  }
  if (name) el.hud.classList.add('hidden');
  else el.hud.classList.remove('hidden');
  // The lobby is a place to stand in, not a fight to play. The thumb controls and
  // the loadout rail belong to a run, so they are not in the lobby at all.
  const inLobby = name === 'title';
  document.getElementById('gearRail')?.classList.toggle('hidden', inLobby);
  el.touch?.classList.toggle('hidden', inLobby);
}

let petChoice = 'fox';
try {
  petChoice = localStorage.getItem(PET_KEY) === 'pup' ? 'pup' : 'fox';
} catch {
  /* private mode */
}

function paintPetChoice() {
  document.querySelectorAll('#petPick .pet-card').forEach((card) => {
    card.classList.toggle('active', card.dataset.pet === petChoice);
  });
}

document.querySelectorAll('#petPick .pet-card').forEach((card) => {
  card.addEventListener('click', () => {
    petChoice = card.dataset.pet === 'pup' ? 'pup' : 'fox';
    try {
      localStorage.setItem(PET_KEY, petChoice);
    } catch {
      /* ignore */
    }
    paintPetChoice();
  });
});
paintPetChoice();

function heroName() {
  return (profile && profile.name) || 'Wanderer';
}

function heroGender() {
  return profile && profile.gender === 'f' ? 'f' : 'm';
}

function readSave() {
  try {
    // Saves made before the rename still load, once.
    if (!localStorage.getItem(SAVE_KEY) && localStorage.getItem(OLD_SAVE_KEY)) {
      localStorage.setItem(SAVE_KEY, localStorage.getItem(OLD_SAVE_KEY));
      localStorage.removeItem(OLD_SAVE_KEY);
    }
    const raw = localStorage.getItem(SAVE_KEY);
    if (raw) return JSON.parse(raw);
    const spare = localStorage.getItem(SAVE_BACKUP);
    return spare ? JSON.parse(spare) : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------ progress ---
   Two homes for a run: this browser's storage, and (when the backend has a
   database) one row per player. Inside Telegram the player id is the Telegram
   account, so the same person resumes on any device; in a browser it is a
   per-device id, so each browser keeps its own run. */

const PLAYER_KEY = 'zendrift_player_id';

function tgInitData() {
  try {
    return window.Telegram?.WebApp?.initData || '';
  } catch {
    return '';
  }
}

function authHeaders(extra = {}) {
  const headers = { ...extra };
  const initData = tgInitData();
  if (initData) headers['x-telegram-init-data'] = initData;
  const session = readSession();
  if (session && session.token) headers.authorization = `Bearer ${session.token}`;
  return headers;
}

function playerId() {
  // Inside Telegram the signed payload is the identity, and it wins over anything
  // left in this browser. Two Telegram accounts on one phone share storage, so a
  // stored session from the first must never answer for the second.
  const tg = telegram.user();
  if (tg && tg.id) {
    const session = readSession();
    if (session && session.playerId && session.playerId !== `tg:${tg.id}`) {
      writeSession(null);          // belongs to the other account: drop it
    }
    return `tg:${tg.id}`;
  }

  const session = readSession();
  if (session && session.playerId) return session.playerId;
  try {
    let id = localStorage.getItem(PLAYER_KEY);
    if (!id) {
      id = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random()))
        .replace(/[^A-Za-z0-9_-]/g, '')
        .slice(0, 32);
      localStorage.setItem(PLAYER_KEY, id);
    }
    return `dev:${id}`;
  } catch {
    return null;
  }
}

let pushTimer = 0;
let pushBusy = false;

/**
 * A guest's progress lives in the browser, and a cleared cache would take it
 * with it. So it is copied to the server as well - on every normal save, and
 * once more when the player leaves the page.
 */
function flushSave() {
  // Only a live run owns the save. After a quit or a fall the game object is
  // the finished run, and writing it here would undo anything changed in the
  // lobby (equipping a weapon, claiming a job) the moment the tab closes.
  if (!game || demoWorld || !running) return;
  let snapshot;
  try {
    snapshot = serialize(game);
    snapshot.savedAt = Date.now();
    localStorage.setItem(SAVE_KEY, JSON.stringify(snapshot));
  } catch {
    return;
  }
  const id = playerId();
  if (!id) return;
  try {
    fetch(`/api/save/${id}`, {
      method: 'PUT',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ state: snapshot }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    /* the browser refused - the local copy is still there */
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushSave();
});
window.addEventListener('pagehide', () => flushSave());

/* A request that never answers is worse than one that fails: it holds the queue
   open and the player's progress sits behind it. Every save is given a deadline. */
function withDeadline(url, options = {}, ms = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return fetch(url, { ...options, signal: controller.signal })
    .finally(() => clearTimeout(timer));
}

let saveRetry = 0;
let saveRetryTimer = null;
let pendingSave = null;

function pushSave(snapshot) {
  const id = playerId();
  if (!id || !snapshot) return;
  pendingSave = snapshot;
  // Coalesce bursts: a save every few seconds is plenty.
  clearTimeout(pushTimer);
  pushTimer = setTimeout(sendSave, 1200);
}

async function sendSave() {
  const id = playerId();
  if (!id || !pendingSave || pushBusy) return;
  pushBusy = true;
  const body = JSON.stringify({ state: { ...pendingSave, savedAt: Date.now() } });
  try {
    const res = await withDeadline(`/api/save/${id}`, {
      method: 'PUT',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body,
      keepalive: true,
    });
    if (!res.ok && res.status >= 500) throw new Error(`HTTP ${res.status}`);
    saveRetry = 0;
  } catch {
    // Offline, or the server is having a minute. The local copy is the truth,
    // so try again a little later rather than dropping the save on the floor.
    saveRetry = Math.min(saveRetry + 1, 6);
    clearTimeout(saveRetryTimer);
    saveRetryTimer = setTimeout(sendSave, Math.min(30000, 1500 * 2 ** saveRetry));
  } finally {
    pushBusy = false;
  }
}

// A phone that comes back onto the network should not wait for the next tick.
window.addEventListener('online', () => {
  if (pendingSave) {
    clearTimeout(saveRetryTimer);
    saveRetry = 0;
    sendSave();
  }
});

async function pullSave() {
  const id = playerId();
  if (!id) return null;
  try {
    const res = await fetch(`/api/save/${id}`, { cache: 'no-store', headers: authHeaders() });
    if (!res.ok) return null;
    const body = await res.json();
    return body && body.state ? body.state : null;
  } catch {
    return null;
  }
}

function writeSave() {
  if (!game || demoWorld || !running) return;
  try {
    const snapshot = serialize(game);
    // stamped, so the newest copy wins when the browser and the server differ
    snapshot.savedAt = Date.now();
    const packed = JSON.stringify(snapshot);
    localStorage.setItem(SAVE_KEY, packed);
    localStorage.setItem(SAVE_BACKUP, packed);
    pushSave(snapshot);
    if (el.saveInfo) {
      el.saveInfo.textContent = `Saved — level ${game.player.level}, ${game.player.gold} gold`;
    }
  } catch {
    /* storage full or blocked: the run continues without a save */
  }
}

/* A script that dies halfway leaves a page where nothing responds. Rather
   than sit there looking broken, say so and offer the reload. */
window.addEventListener('error', () => {
  const banner = document.getElementById('updateBanner');
  if (banner) banner.classList.remove('hidden');
});

/* The game is landscape only. If the phone is turned upright mid-run, the run
   pauses rather than carrying on behind a screen the player cannot see. */
const portraitQuery = window.matchMedia('(orientation: portrait) and (max-width: 820px)');
function orientationWatch() {
  const portrait = portraitQuery.matches;
  if (portrait && running && !paused) togglePause(true);
}
portraitQuery.addEventListener?.('change', orientationWatch);
window.addEventListener('orientationchange', () => setTimeout(orientationWatch, 150));

/* ------------------------------------------- lobby weather and clock --- */

// The lobby follows the calendar: an event brings its colours, its weather and
// its companion skin. All of that lives in engine/events.js as data.

const DAY_PARTS = [
  { until: 5,  name: 'night', dim: 0.55 },
  { until: 8,  name: 'dawn',  dim: 0.25 },
  { until: 16, name: 'day',   dim: 0.0 },
  { until: 19, name: 'dusk',  dim: 0.2 },
  { until: 22, name: 'evening', dim: 0.4 },
  { until: 24, name: 'night', dim: 0.55 },
];

function dayPartFor(date = new Date()) {
  const hour = date.getHours() + date.getMinutes() / 60;
  return DAY_PARTS.find((p) => hour < p.until) || DAY_PARTS[0];
}

/** The event's colours, words and days-left, in one place. */
function applyTheme() {
  const root = document.documentElement;
  root.style.setProperty('--accent', theme.accent);
  root.style.setProperty('--accent2', theme.accent2);
  root.style.setProperty('--event-ink', theme.ink);

  const bannerTitle = document.getElementById('eventBannerTitle');
  const bannerSub = document.getElementById('eventBannerSub');
  const bannerDays = document.getElementById('eventBannerDays');
  const banner = document.getElementById('eventBanner');
  if (bannerTitle) bannerTitle.textContent = themeInfo.banner.title;
  if (bannerSub) bannerSub.textContent = themeInfo.banner.subtitle;
  if (bannerDays) bannerDays.textContent = themeInfo.daysLeftLabel;
  if (banner) banner.dataset.event = theme.id;

  const railDays = document.getElementById('railEventDays');
  if (railDays) railDays.textContent = `${themeInfo.daysLeft}d`;

  const tagline = document.getElementById('lobbyTagline');
  if (tagline) tagline.textContent = theme.tagline;

  // the "What's new" board is the event's own list
  if (el.newsList) {
    el.newsList.innerHTML = '';
    for (const line of themeInfo.whatsNew) {
      const li = document.createElement('li');
      li.textContent = line;
      el.newsList.append(li);
    }
  }
}

/** Paints the sky with the event's colours, dimmed by the hour. */
function applyLobbyMood() {
  const street = document.querySelector('.lobby-street');
  if (!street) return;
  const part = dayPartFor();
  const dim = part.dim;

  const shade = (hex, amount) => {
    const n = parseInt(hex.slice(1), 16);
    const r = Math.round(((n >> 16) & 255) * (1 - amount));
    const g = Math.round(((n >> 8) & 255) * (1 - amount));
    const b = Math.round((n & 255) * (1 - amount));
    return `rgb(${r}, ${g}, ${b})`;
  };

  theme.tint.forEach((colour, i) => {
    street.style.setProperty(`--sky-${i + 1}`, shade(colour, dim));
  });
  street.style.setProperty('--sky-glow', theme.glow);

  startLobbyWeather(theme.particle);
}

/* ---- the weather itself ------------------------------------------------------
   Snow, petals, embers and leaves are particles inside the 3D scene now. The 2D
   canvas that used to carry them has been removed, so this only has to pass the
   kind along. */
function startLobbyWeather(kind) {
  renderer3d?.setWeather?.(kind);
}

/* Leaving the lobby stops the fall: the particles belong to the street, not to the
   wilds. This was deleted with the 2D canvas and left a ReferenceError behind. */
function stopLobbyWeather() {
  renderer3d?.setWeather?.(null);
}

/* ------------------------------------------- turning the phone fills the screen --- */

/* A player who turns the phone wants the whole screen, so landscape asks for
   fullscreen. Browsers only allow it from a gesture, so a refusal is silent and
   the layout simply carries on. */
function goFullscreenOnRotate() {
  // Telegram fills the screen already, and its fullscreen exit sits at the top
  // left over the game - asking for fullscreen there closes the app instead.
  if (telegram.user()) return;
  const touch = matchMedia('(pointer: coarse)').matches;
  if (!touch) return;
  const landscape = matchMedia('(orientation: landscape)');
  const ask = () => {
    if (!landscape.matches || document.fullscreenElement) return;
    const el = document.documentElement;
    const request = el.requestFullscreen || el.webkitRequestFullscreen || el.msRequestFullscreen;
    try {
      const done = request?.call(el);
      if (done && typeof done.catch === 'function') done.catch(() => {});
    } catch { /* a browser that will not, simply will not */ }
  };
  landscape.addEventListener('change', ask);
  window.addEventListener('orientationchange', () => setTimeout(ask, 150));
  window.addEventListener('resize', ask);
  document.addEventListener('pointerup', ask);
  document.addEventListener('touchend', ask);
  ask();
}

/* --------------------------------------------------- a nudge after two hours --- */

/* Kiran asked for a health reminder: after two hours in one sitting, say so
   once, and let the player decide. It never blocks the game. */
const PLAY_REMINDER_MS = 2 * 60 * 60 * 1000;
const sessionStart = Date.now();
let reminded = false;

function checkPlayTime() {
  if (reminded) return;
  if (Date.now() - sessionStart < PLAY_REMINDER_MS) return;
  reminded = true;
  showPlayReminder();
}

function showPlayReminder() {
  const box = document.getElementById('playReminder');
  if (!box) return;
  box.classList.remove('hidden');
}

document.getElementById('btnReminderClose')?.addEventListener('click', () => {
  document.getElementById('playReminder')?.classList.add('hidden');
});

setInterval(checkPlayTime, 60 * 1000);
window.addEventListener('focus', checkPlayTime);

/* ---------------------------------------------------------------- splash --- */

/* Riftline Studios, then ZenDrift, then loading. The game stays hidden until
   the animations are done, and if the boot has not finished by the time they
   are, the splash says so instead of opening a half-built screen. */
let appReady = false;
let splashDone = false;
let pendingScreen = null;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* The intro runs on its own clock: three beats, then it takes itself away.
   Nothing else can end it early, and nothing has to remember to. */
function runSplash() {
  const el = document.getElementById('splash');
  if (!el) return;

  const stage = (n) => {
    el.querySelectorAll('.splash-stage').forEach((node) => {
      node.classList.toggle('on', Number(node.dataset.stage) === n);
    });
  };

  // landscape first: in portrait the rotate card is the only thing on screen,
  // and the intro waits until the phone is turned
  if (portraitQuery.matches) {
    el.style.display = 'none';
    const waitForLandscape = () => {
      if (portraitQuery.matches) return;
      portraitQuery.removeEventListener('change', waitForLandscape);
      el.style.display = '';
      stage(1);
      startSequence();
    };
    portraitQuery.addEventListener('change', waitForLandscape);
    return;
  }

  stage(1);
  startSequence();
}

function startSequence() {
  const el = document.getElementById('splash');
  if (!el) return;
  setTimeout(() => el.querySelectorAll('.splash-stage').forEach((n) => n.classList.toggle('on', Number(n.dataset.stage) === 2)), 1200);
  setTimeout(() => el.querySelectorAll('.splash-stage').forEach((n) => n.classList.toggle('on', Number(n.dataset.stage) === 3)), 2400);
  setTimeout(() => {
    el.classList.add('done');
    splashDone = true;
    setTimeout(() => el.remove(), 420);
    if (pendingScreen) {
      const next = pendingScreen;
      pendingScreen = null;
      showScreen(next);
    }
  }, 3400);
}

document.getElementById('btnSplashRetry')?.addEventListener('click', () => location.reload());

/* --------------------------------------------- the lobby sections popup --- */

/** What the popup shows: the live run if there is one, else the saved hero. */
function lobbyData() {
  // Only a run in progress counts as live: a leftover game object from a
  // finished run has zeros in it, and that hid every finished mission.
  if (running && game && game.player) {
    return {
      gold: game.player.gold || 0,
      level: game.player.level || 1,
      kills: game.kills || 0,
      inventory: game.player.inventory || [],
      equipped: { ...STARTER, ...(game.player.equipped || {}) },
      live: true,
    };
  }
  const save = readSave();
  const player = (save && save.player) || {};
  return {
    gold: player.gold || 0,
    level: player.level || 1,
    kills: (save && save.kills) || 0,
    inventory: player.inventory || [],
    // a hero with no run yet is still dressed: the starter gear is the floor
    equipped: { ...STARTER, ...(player.equipped || {}) },
    live: false,
  };
}

function equipFromLobby(id) {
  const item = itemById(id);
  if (!item) return;
  const data = lobbyData();

  if (data.live) {
    const result = equipItemById(game, id);
    if (result.ok) toast(result.message, 'chest');
    writeSave();
  } else {
    const save = readSave();
    if (!save) return;
    save.player = save.player || {};
    save.player.equipped = save.player.equipped || {};
    save.player.equipped[item.slot] = id;
    // Stamped and sent to the server: an unstamped local edit loses to the
    // older remote copy on the next boot, and the hero comes back undressed.
    save.savedAt = Date.now();
    const packed = JSON.stringify(save);
    localStorage.setItem(SAVE_KEY, packed);
    localStorage.setItem(SAVE_BACKUP, packed);
    pushSave(save);
    toast(`${item.name} equipped`, 'chest');
  }

  paintLobby();
  renderLobbyPanel('bag');
}

/** The jobs a player can be given. Each one pays exactly once. */
const MISSION_POOL = [
  { id: 'slay10', label: 'Slay 10 beasts', need: 10, pay: 60, have: (d) => d.kills || 0 },
  { id: 'slay25', label: 'Slay 25 beasts', need: 25, pay: 120, have: (d) => d.kills || 0 },
  { id: 'lvl3', label: 'Reach level 3', need: 3, pay: 45, have: (d) => d.level || 1 },
  { id: 'lvl5', label: 'Reach level 5', need: 5, pay: 90, have: (d) => d.level || 1 },
  { id: 'lvl8', label: 'Reach level 8', need: 8, pay: 150, have: (d) => d.level || 1 },
  { id: 'arm', label: 'Hold a weapon in hand', need: 1, pay: 30, have: (d) => (d.equipped && d.equipped.weapon ? 1 : 0) },
  { id: 'pack', label: 'Fill the bag weapon slot', need: 1, pay: 30, have: (d) => (d.equipped && d.equipped.bag ? 1 : 0) },
  { id: 'clad', label: 'Wear a shirt and pants', need: 2, pay: 40, have: (d) => (d.equipped && d.equipped.shirt ? 1 : 0) + (d.equipped && d.equipped.pants ? 1 : 0) },
  { id: 'purse', label: 'Save up 200 gold', need: 200, pay: 70, have: (d) => d.gold || 0 },
  { id: 'purse5', label: 'Save up 500 gold', need: 500, pay: 140, have: (d) => d.gold || 0 },
];

/** Which jobs have already been paid, from the save. */
function claimedJobs() {
  if (running && game && game.player) return game.player.claimed || {};
  const save = readSave();
  return (save && save.player && save.player.claimed) || {};
}

function markJobClaimed(id) {
  if (running && game && game.player) {
    game.player.claimed = game.player.claimed || {};
    game.player.claimed[id] = Date.now();
    writeSave();
    return;
  }
  const save = readSave() || { player: {} };
  save.player = save.player || {};
  save.player.claimed = save.player.claimed || {};
  save.player.claimed[id] = Date.now();
  save.savedAt = Date.now();
  try { localStorage.setItem(SAVE_KEY, JSON.stringify(save)); } catch { /* private */ }
}

/** Gold has to land somewhere: the live run, the save, or a fresh save. */
function grantGold(amount) {
  if (running && game && game.player) {
    game.player.gold = (game.player.gold || 0) + amount;
    writeSave();
    return game.player.gold;
  }
  const save = readSave() || { player: {}, kills: 0 };
  save.player = save.player || {};
  save.player.gold = (save.player.gold || 0) + amount;
  save.savedAt = Date.now();
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(save));
  } catch {
    /* private mode */
  }
  return save.player.gold;
}

/* The lobby banner is the season's own. Name, colours, dates and the days
   left all come from the theme data in engine/events.js, so the January theme
   brings January's banner without a line of code changing. */
function seasonBanner({ closable = true } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'season-banner';
  wrap.dataset.event = theme.id;
  wrap.style.setProperty('--accent', theme.accent);
  wrap.style.setProperty('--accent2', theme.accent2);
  wrap.style.setProperty('--ink', theme.ink);

  const next = THEMES[(THEMES.findIndex((t) => t.id === theme.id) + 1) % THEMES.length];
  wrap.innerHTML = `
    <div class="season-art" aria-hidden="true"><i></i><i></i><i></i></div>
    <div class="season-copy">
      <span class="season-kicker">Season</span>
      <b class="season-name">${themeInfo.banner.title}</b>
      <span class="season-sub">${themeInfo.banner.subtitle}</span>
      <span class="season-when">${themeInfo.starts} → ${themeInfo.ends} · <b>${themeInfo.daysLeftLabel}</b></span>
    </div>
    ${closable ? '<button class="season-x" type="button" aria-label="Close">×</button>' : ''}`;

  const hint = document.createElement('span');
  hint.className = 'season-next';
  hint.textContent = `Next: ${next.name}`;
  wrap.querySelector('.season-copy').append(hint);
  return wrap;
}

function renderLobbyPanel(kind) {
  const body = document.getElementById('modalBody');
  if (!body) return;
  const data = lobbyData();
  body.innerHTML = '';

  const row = (html) => {
    const div = document.createElement('div');
    div.className = 'modal-row';
    div.innerHTML = html;
    return div;
  };

  if (kind === 'bag') {
    const list = (title, slot) => {
      const head = document.createElement('h3');
      head.textContent = title;
      body.append(head);
      const ul = document.createElement('ul');
      ul.className = 'shelf';
      const ids = data.inventory.filter((id) => itemById(id) && itemById(id).slot === slotOf(slot));
      if (!ids.length) {
        const li = document.createElement('li');
        li.className = 'modal-row empty';
        li.innerHTML = '<span>Nothing yet — chests and the store fill this.</span>';
        ul.append(li);
      }
      for (const id of ids) {
        const item = itemById(id);
        const on = data.equipped[slot] === id;
        const li = document.createElement('li');
        li.className = 'modal-row';
        li.innerHTML = `
          <span class="bag-icon">${itemIcon(id)}</span>
          <div class="grow"><b>${item.name}</b><span>${item.slot === 'weapon' || item.slot === 'bag' ? '+' + (item.atk || 0) + ' attack' : '+' + (item.hp || 0) + ' max HP'} · ${item.desc || ''}</span></div>
          <button class="ghost small" type="button" ${on ? 'disabled' : ''}>${on ? 'Equipped' : 'Equip'}</button>`;
        li.querySelector('button').addEventListener('click', () => equipFromLobby(id));
        ul.append(li);
      }
      body.append(ul);
    };

    list(SLOT_LABEL.weapon, 'weapon');
    list(SLOT_LABEL.bag, 'bag');
    list(SLOT_LABEL.shirt, 'shirt');
    list(SLOT_LABEL.pants, 'pants');

    const purse = document.createElement('h3');
    purse.textContent = `Gold: ${data.gold} · Level ${data.level}`;
    body.append(purse);
    return;
  }

  if (kind === 'rank') {
    const standing = rankFor(pointsFor(data));
    const head = document.createElement('h3');
    head.textContent = `${standing.rank.name} · ${standing.points} points`;
    body.append(head);

    const bar = document.createElement('div');
    bar.className = 'rank-bar';
    bar.innerHTML = `<i style="width:${Math.round(standing.progress * 100)}%"></i>`;
    body.append(bar);

    const line = document.createElement('p');
    line.className = 'tag';
    line.textContent = standing.next
      ? `${standing.remaining} more points to ${standing.next.name}.`
      : 'This is the top of the ladder.';
    body.append(line);

    const ul = document.createElement('ul');
    ul.className = 'rank-ladder';
    for (const rung of RANKS) {
      const reached = standing.points >= rung.min;
      const li = document.createElement('li');
      li.className = `rank-rung${reached ? ' reached' : ''}${rung.name === standing.rank.name ? ' current' : ''}`;
      li.innerHTML = `
        <span class="rank-dot" style="background:${rung.colour}"></span>
        <div class="grow"><b>${rung.name}</b><span>${rung.blurb}</span></div>
        <small>${rung.min}</small>`;
      ul.append(li);
    }
    body.append(ul);

    const how = document.createElement('p');
    how.className = 'tag';
    how.textContent = `A kill is ${POINTS.kill}, a chest is ${POINTS.chest}, a level is ${POINTS.level}. Points are never spent, so a rank cannot fall.`;
    body.append(how);
  }

  if (kind === 'missions') {
    const claimed = claimedJobs();
    const head = document.createElement('h3');
    head.textContent = 'Jobs';
    body.append(head);

    const ul = document.createElement('ul');
    const open = MISSION_POOL.filter((job) => !claimed[job.id]).slice(0, 4);

    for (const job of open) {
      const have = Math.min(job.need, job.have(data));
      const done = have >= job.need;
      const li = document.createElement('li');
      li.className = 'modal-row';
      li.innerHTML = `
        <div class="grow"><b>${job.label}</b><span>${have} / ${job.need}${done ? ' · ready' : ''}</span></div>
        <button class="ghost small" type="button" ${done ? '' : 'disabled'}>${done ? 'Claim ' + job.pay + ' 🪙' : job.pay + ' 🪙'}</button>`;
      li.querySelector('button').addEventListener('click', () => {
        if (!done) return;
        if (claimedJobs()[job.id]) return;      // already paid: never twice
        markJobClaimed(job.id);
        const total = grantGold(job.pay);
        toast(`+${job.pay} gold claimed · ${total} in the purse`, 'chest');
        paintLobby();
        renderLobbyPanel('missions');
      });
      ul.append(li);
    }
    if (!open.length) {
      const li = document.createElement('li');
      li.className = 'modal-row';
      li.innerHTML = '<span>Every job is done. New ones arrive tomorrow.</span>';
      ul.append(li);
    }
    body.append(ul);

    return;
  }

  if (kind === 'store') {
    const head = document.createElement('h3');
    head.textContent = 'Store';
    body.append(head);

    const note = document.createElement('p');
    note.className = 'modal-note';
    note.textContent = 'Buying happens here in the lobby, never mid-run.';
    body.append(note);

    const ul = document.createElement('ul');
    const owned = new Set(
      (data.inventory || []).concat(Object.values(data.equipped || {})).filter(Boolean),
    );
    const forSale = Object.values(ITEMS)
      .filter((i) => i.price > 0 && !owned.has(i.id))
      .sort((a, b) => b.price - a.price);          // dearest at the top

    for (const item of forSale) {
      const can = data.gold >= item.price;
      const li = document.createElement('li');
      li.className = 'modal-row';
      li.innerHTML = `
        <span class="bag-icon">${itemIcon(item.id)}</span>
        <div class="grow"><b>${item.name}</b><span>${item.desc || ''}</span></div>
        <button class="ghost small" type="button" ${can ? '' : 'disabled'}>${item.price} 🪙</button>`;
      li.querySelector('button').addEventListener('click', () => {
        if (data.gold < item.price) {
          toast(`You need ${item.price - data.gold} more gold`, 'levelup');
          return;
        }
        if (running && game && game.player) {
          game.player.gold -= item.price;
          grantItem(game, item.id);
          writeSave();
        } else {
          const save = readSave() || { player: {} };
          save.player = save.player || {};
          save.player.gold = (save.player.gold || 0) - item.price;
          save.player.inventory = save.player.inventory || [];
          save.player.inventory.push(item.id);
          save.savedAt = Date.now();
          try { localStorage.setItem(SAVE_KEY, JSON.stringify(save)); } catch { /* private */ }
        }
        toast(`${item.name} bought`, 'chest');
        paintLobby();
        renderLobbyPanel('store');
      });
      ul.append(li);
    }
    body.append(ul);
    return;
  }

  if (kind === 'account') {
    const head = document.createElement('h3');
    head.textContent = 'Account';
    body.append(head);

    // Inside Telegram, the account can be claimed with one tap.
    if (telegram.user() && !readSession()) {
      const row = document.createElement('div');
      row.className = 'modal-row';
      row.innerHTML = `<div class="grow"><b>Signed out</b><span>Telegram knows who you are — link it and your progress follows you.</span></div>
        <button class="primary small" type="button">Link Telegram</button>`;
      row.querySelector('button').addEventListener('click', async () => {
        const btn = row.querySelector('button');
        btn.disabled = true;
        btn.textContent = 'Linking…';
        await telegramSignIn();
        renderLobbyPanel('account');
      });
      body.append(row);
    }

    // The keys to this hero: each one shows its own mark, and says plainly
    // whether it is connected. A second key opens the same hero, never a new one.
    const keys = document.createElement('div');
    keys.className = 'keys';
    keys.innerHTML = '<h4>Sign-in methods</h4>';
    body.append(keys);

    const MARKS = {
      google: '<svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9 3.6l6.7-6.7C35.6 2.6 30.2 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.8 6.1C12.3 13.4 17.6 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.6c0-1.6-.1-3.1-.4-4.6H24v9.1h12.4c-.5 2.9-2.1 5.3-4.5 6.9l7.6 5.9c4.4-4.1 6.6-10.1 6.6-17.3z"/><path fill="#FBBC05" d="M10.4 28.7c-.5-1.5-.8-3-.8-4.7s.3-3.2.8-4.7l-7.8-6.1C.9 16.4 0 20.1 0 24s.9 7.6 2.6 10.8l7.8-6.1z"/><path fill="#34A853" d="M24 48c6.2 0 11.4-2 15.2-5.5l-7.6-5.9c-2.1 1.4-4.8 2.3-7.6 2.3-6.4 0-11.7-3.9-13.6-9.3l-7.8 6.1C6.5 42.6 14.6 48 24 48z"/></svg>',
      telegram: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#29A9EB"/><path fill="#fff" d="M5.4 11.9l11.2-4.3c.5-.2 1 .1.9.7l-1.9 9c-.1.5-.4.7-.9.4l-2.6-1.9-1.3 1.2c-.1.1-.3.2-.5.2l.2-2.6 4.7-4.2c.2-.2 0-.3-.3-.1l-5.8 3.6-2.5-.8c-.5-.2-.5-.7-.2-.9z"/></svg>',
      email: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="3" fill="#8b9bb1"/><path d="M3 6.5l9 6 9-6" fill="none" stroke="#0b1622" stroke-width="1.8" stroke-linecap="round"/></svg>',
    };

    const LABELS = { google: 'Google', telegram: 'Telegram', email: 'Email' };

    fetch('/api/account/methods', { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)
      .then((state) => {
        const linked = state || { google: false, telegram: false, email: false };
        for (const kind of ['google', 'telegram', 'email']) {
          const row = document.createElement('div');
          row.className = `key-row${linked[kind] ? ' on' : ''}`;
          row.innerHTML = `<span class="key-mark">${MARKS[kind]}</span>
            <span class="key-name">${LABELS[kind]}</span>
            <span class="key-state">${linked[kind] ? 'Connected' : 'Not connected'}</span>`;
          if (!linked[kind] && kind === 'google') {
            const btn = document.createElement('button');
            btn.className = 'ghost small';
            btn.type = 'button';
            btn.textContent = 'Connect';
            btn.addEventListener('click', () => {
              const id = playerId();
              if (!id) return;
              location.href = `/api/auth/google/start?link=1&player=${encodeURIComponent(id)}`;
            });
            row.append(btn);
          }
          keys.append(row);
        }
      });

    // share from the lobby, not only from an end screen
    const shareRow = document.createElement('div');
    shareRow.className = 'modal-row';
    shareRow.innerHTML = `<div class="grow"><b>Share ZenDrift</b><span>Send a card to any app on this device.</span></div>
      <button class="ghost small" type="button">Share</button>`;
    shareRow.querySelector('button').addEventListener('click', () => shareRun());
    body.append(shareRow);

    const mins = Math.max(1, Math.round((Date.now() - sessionStart) / 60000));
    const session = readSession();
    const tgName = telegram.user()?.name;
    const rows = [
      ['Account', (() => {
        const id = session ? session.playerId : (playerId() || '');
        const how = id.startsWith('g:') ? 'Google'
          : id.startsWith('tg:') ? 'Telegram'
          : id.startsWith('acc:') ? 'Email'
          : 'Guest';
        const mark = how === 'Google'
          ? '<svg viewBox="0 0 48 48" width="16" height="16" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9 3.6l6.7-6.7C35.6 2.6 30.2 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.8 6.1C12.3 13.4 17.6 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.6c0-1.6-.1-3.1-.4-4.6H24v9.1h12.4c-.5 2.9-2.1 5.3-4.5 6.9l7.6 5.9c4.4-4.1 6.6-10.1 6.6-17.3z"/><path fill="#FBBC05" d="M10.4 28.7c-.5-1.5-.8-3-.8-4.7s.3-3.2.8-4.7l-7.8-6.1C.9 16.4 0 20.1 0 24s.9 7.6 2.6 10.8l7.8-6.1z"/><path fill="#34A853" d="M24 48c6.2 0 11.4-2 15.2-5.5l-7.6-5.9c-2.1 1.4-4.8 2.3-7.6 2.3-6.4 0-11.7-3.9-13.6-9.3l-7.8 6.1C6.5 42.6 14.6 48 24 48z"/></svg>'
          : how === 'Telegram'
            ? '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="#26A5E4" d="M12 0a12 12 0 1 0 0 24 12 12 0 0 0 0-24zm5.6 8.2-1.9 8.8c-.1.6-.5.8-1 .5l-2.8-2-1.3 1.3c-.2.2-.3.3-.6.3l.2-3 5.4-4.9c.2-.2 0-.3-.3-.1l-6.7 4.2-2.9-.9c-.6-.2-.6-.6.1-.9l11.3-4.4c.5-.2 1 .1.8.9z"/></svg>'
            : how === 'Email'
              ? '<span class="acct-dot" aria-hidden="true">@</span>'
              : '<span class="acct-dot" aria-hidden="true">◇</span>';
        return `<span class="acct-avatar" aria-hidden="true">${mark}</span> Bound with ${how}`;
      })()],
      ['ID', (session ? session.playerId : (playerId() || '-'))],
      ['Name', profile?.name || 'Wanderer'],
      ['Level', String(data.level)],
      ['Gold', `${data.gold} 🪙`],
      ['Beasts slain', String(data.kills)],
      ['Playing this sitting', `${Math.floor(mins / 60)}h ${mins % 60}m`],
      ['Mode', session ? 'signed in' : isGuest() ? 'guest (saved in this browser)' : 'not signed in'],
    ];
    const ul = document.createElement('ul');
    for (const [label, value] of rows) {
      const li = document.createElement('li');
      li.className = 'modal-row';
      li.innerHTML = `<div class="grow"><b>${label}</b><span>${value}</span></div>`;
      ul.append(li);
    }
    body.append(ul);

    const signOut = document.createElement('button');
    signOut.type = 'button';
    signOut.className = 'ghost wide';
    signOut.textContent = session ? 'Sign out' : 'Sign in';
    signOut.addEventListener('click', () => {
      if (session) signOutAccount();
      else openDoor();
    });
    body.append(signOut);
    return;
  }

  if (kind === 'pets') {
    const head = document.createElement('h3');
    head.textContent = 'Companions';
    body.append(head);

    const ul = document.createElement('ul');
    for (const pet of Object.values(PETS)) {
      const on = petChoice === pet.id;
      const li = document.createElement('li');
      li.className = 'modal-row';
      li.innerHTML = `
        <span class="bag-icon">${petIcon(pet.id)}</span>
        <div class="grow"><b>${pet.name}</b><span>${pet.hp} HP · ${pet.damage} damage · ${pet.speed > 120 ? 'quick' : 'steady'}</span></div>
        <button class="ghost small" type="button" ${on ? 'disabled' : ''}>${on ? 'With you' : 'Choose'}</button>`;
      li.querySelector('button').addEventListener('click', () => {
        petChoice = pet.id;
        try { localStorage.setItem(PET_KEY, pet.id); } catch { /* private */ }
        paintLobby();
        renderLobbyPanel('pets');
        toast(`${pet.name} joins you`, 'chest');
      });
      ul.append(li);
    }
    body.append(ul);
    return;
  }

  if (kind === 'events') {
    body.append(seasonBanner({ closable: false }));

    const head = document.createElement('h3');
    head.textContent = themeInfo.banner.title;
    body.append(head);

    body.append(row(`
      <div class="grow">
        <b>${themeInfo.tagline}</b>
        <span>${themeInfo.starts} → ${themeInfo.ends} · ${themeInfo.daysLeftLabel}</span>
      </div>`));

    const list = document.createElement('ul');
    for (const line of themeInfo.whatsNew) {
      const li = document.createElement('li');
      li.className = 'modal-row';
      li.innerHTML = `<span>${line}</span>`;
      list.append(li);
    }
    body.append(list);

    // what comes next, so the calendar is never a surprise
    const next = THEMES[(THEMES.findIndex((t) => t.id === theme.id) + 1) % THEMES.length];
    const nextNote = document.createElement('p');
    nextNote.className = 'modal-note';
    nextNote.textContent = `Next: ${next.name} — ${next.tagline} It switches itself on the first day of its window; nothing to claim, nothing to install.`;
    body.append(nextNote);

    const fairness = document.createElement('p');
    fairness.className = 'modal-note';
    fairness.textContent = 'Colours and words change. The numbers never do.';
    body.append(fairness);
    return;
  }

  if (kind === 'coop') {
    // One thing to do here, and one thing to read. Nothing else.
    const head = document.createElement('h3');
    head.textContent = 'Co-op';
    body.append(head);

    if (!coop.enabled) {
      const note = document.createElement('p');
      note.className = 'modal-note';
      note.textContent = 'Offline on this build. The game plays the same alone.';
      body.append(note);
      return;
    }

    if (coop.code) {
      const card = document.createElement('div');
      card.className = 'coop-card';
      card.innerHTML = `<span class="coop-label">Room</span>
        <b class="coop-code-big">${coop.code}</b>
        <span class="coop-count">${coop.peers().length + 1} / 8${coop.host ? ' · host' : ''}</span>`;
      body.append(card);

      const leave = document.createElement('button');
      leave.type = 'button';
      leave.className = 'ghost wide';
      leave.textContent = 'Leave';
      leave.addEventListener('click', () => {
        coop.leave();
        paintLobby();
        renderLobbyPanel('coop');
      });
      body.append(leave);
      return;
    }

    const make = document.createElement('button');
    make.type = 'button';
    make.className = 'primary wide';
    make.textContent = 'Create room';
    make.addEventListener('click', () => {
      coop.setName(heroName());
      coop.create();
      setTimeout(() => {
        if (!coop.code) coop.create();
        paintLobby();
        renderLobbyPanel('coop');
      }, 1200);
    });
    body.append(make);

    const joinRow = row('');
    const input = document.createElement('input');
    input.maxLength = 6;
    input.placeholder = 'CODE';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.className = 'coop-code';
    const go = document.createElement('button');
    go.type = 'button';
    go.className = 'ghost small';
    go.textContent = 'Join';
    go.addEventListener('click', () => {
      coop.setName(heroName());
      const wanted = input.value;
      coop.join(wanted);
      setTimeout(() => {
        if (!coop.code) coop.join(wanted);
        paintLobby();
        renderLobbyPanel('coop');
      }, 1200);
    });
    joinRow.append(input, go);
    body.append(joinRow);

    if (coopNotice) {
      const status = document.createElement('p');
      status.className = 'modal-note';
      status.id = 'coopStatus';
      status.textContent = coopNotice;
      body.append(status);
    }
    return;
  }

  if (kind === 'account') {
    const head = document.createElement('h3');
    head.textContent = 'Account';
    body.append(head);

    // Inside Telegram, the account can be claimed with one tap.
    if (telegram.user() && !readSession()) {
      const row = document.createElement('div');
      row.className = 'modal-row';
      row.innerHTML = `<div class="grow"><b>Signed out</b><span>Telegram knows who you are — link it and your progress follows you.</span></div>
        <button class="primary small" type="button">Link Telegram</button>`;
      row.querySelector('button').addEventListener('click', async () => {
        const btn = row.querySelector('button');
        btn.disabled = true;
        btn.textContent = 'Linking…';
        await telegramSignIn();
        renderLobbyPanel('account');
      });
      body.append(row);
    }

    // The keys to this hero: each one shows its own mark, and says plainly
    // whether it is connected. A second key opens the same hero, never a new one.
    const keys = document.createElement('div');
    keys.className = 'keys';
    keys.innerHTML = '<h4>Sign-in methods</h4>';
    body.append(keys);

    const MARKS = {
      google: '<svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9 3.6l6.7-6.7C35.6 2.6 30.2 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.8 6.1C12.3 13.4 17.6 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.6c0-1.6-.1-3.1-.4-4.6H24v9.1h12.4c-.5 2.9-2.1 5.3-4.5 6.9l7.6 5.9c4.4-4.1 6.6-10.1 6.6-17.3z"/><path fill="#FBBC05" d="M10.4 28.7c-.5-1.5-.8-3-.8-4.7s.3-3.2.8-4.7l-7.8-6.1C.9 16.4 0 20.1 0 24s.9 7.6 2.6 10.8l7.8-6.1z"/><path fill="#34A853" d="M24 48c6.2 0 11.4-2 15.2-5.5l-7.6-5.9c-2.1 1.4-4.8 2.3-7.6 2.3-6.4 0-11.7-3.9-13.6-9.3l-7.8 6.1C6.5 42.6 14.6 48 24 48z"/></svg>',
      telegram: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#29A9EB"/><path fill="#fff" d="M5.4 11.9l11.2-4.3c.5-.2 1 .1.9.7l-1.9 9c-.1.5-.4.7-.9.4l-2.6-1.9-1.3 1.2c-.1.1-.3.2-.5.2l.2-2.6 4.7-4.2c.2-.2 0-.3-.3-.1l-5.8 3.6-2.5-.8c-.5-.2-.5-.7-.2-.9z"/></svg>',
      email: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="3" fill="#8b9bb1"/><path d="M3 6.5l9 6 9-6" fill="none" stroke="#0b1622" stroke-width="1.8" stroke-linecap="round"/></svg>',
    };

    const LABELS = { google: 'Google', telegram: 'Telegram', email: 'Email' };

    fetch('/api/account/methods', { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)
      .then((state) => {
        const linked = state || { google: false, telegram: false, email: false };
        for (const kind of ['google', 'telegram', 'email']) {
          const row = document.createElement('div');
          row.className = `key-row${linked[kind] ? ' on' : ''}`;
          row.innerHTML = `<span class="key-mark">${MARKS[kind]}</span>
            <span class="key-name">${LABELS[kind]}</span>
            <span class="key-state">${linked[kind] ? 'Connected' : 'Not connected'}</span>`;
          if (!linked[kind] && kind === 'google') {
            const btn = document.createElement('button');
            btn.className = 'ghost small';
            btn.type = 'button';
            btn.textContent = 'Connect';
            btn.addEventListener('click', () => {
              const id = playerId();
              if (!id) return;
              location.href = `/api/auth/google/start?link=1&player=${encodeURIComponent(id)}`;
            });
            row.append(btn);
          }
          keys.append(row);
        }
      });

    // share from the lobby, not only from an end screen
    const shareRow = document.createElement('div');
    shareRow.className = 'modal-row';
    shareRow.innerHTML = `<div class="grow"><b>Share ZenDrift</b><span>Send a card to any app on this device.</span></div>
      <button class="ghost small" type="button">Share</button>`;
    shareRow.querySelector('button').addEventListener('click', () => shareRun());
    body.append(shareRow);

    const mins = Math.max(1, Math.round((Date.now() - sessionStart) / 60000));
    const session = readSession();
    const tgName = telegram.user()?.name;
    const rows = [
      ['Account', (() => {
        const id = session ? session.playerId : (playerId() || '');
        const how = id.startsWith('g:') ? 'Google'
          : id.startsWith('tg:') ? 'Telegram'
          : id.startsWith('acc:') ? 'Email'
          : 'Guest';
        const mark = how === 'Google'
          ? '<svg viewBox="0 0 48 48" width="16" height="16" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9 3.6l6.7-6.7C35.6 2.6 30.2 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.8 6.1C12.3 13.4 17.6 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.6c0-1.6-.1-3.1-.4-4.6H24v9.1h12.4c-.5 2.9-2.1 5.3-4.5 6.9l7.6 5.9c4.4-4.1 6.6-10.1 6.6-17.3z"/><path fill="#FBBC05" d="M10.4 28.7c-.5-1.5-.8-3-.8-4.7s.3-3.2.8-4.7l-7.8-6.1C.9 16.4 0 20.1 0 24s.9 7.6 2.6 10.8l7.8-6.1z"/><path fill="#34A853" d="M24 48c6.2 0 11.4-2 15.2-5.5l-7.6-5.9c-2.1 1.4-4.8 2.3-7.6 2.3-6.4 0-11.7-3.9-13.6-9.3l-7.8 6.1C6.5 42.6 14.6 48 24 48z"/></svg>'
          : how === 'Telegram'
            ? '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="#26A5E4" d="M12 0a12 12 0 1 0 0 24 12 12 0 0 0 0-24zm5.6 8.2-1.9 8.8c-.1.6-.5.8-1 .5l-2.8-2-1.3 1.3c-.2.2-.3.3-.6.3l.2-3 5.4-4.9c.2-.2 0-.3-.3-.1l-6.7 4.2-2.9-.9c-.6-.2-.6-.6.1-.9l11.3-4.4c.5-.2 1 .1.8.9z"/></svg>'
            : how === 'Email'
              ? '<span class="acct-dot" aria-hidden="true">@</span>'
              : '<span class="acct-dot" aria-hidden="true">◇</span>';
        return `<span class="acct-avatar" aria-hidden="true">${mark}</span> Bound with ${how}`;
      })()],
      ['ID', (session ? session.playerId : (playerId() || '-'))],
      ['Name', profile?.name || 'Wanderer'],
      ['Level', String(data.level)],
      ['Gold', `${data.gold} 🪙`],
      ['Beasts slain', String(data.kills)],
      ['Playing this sitting', `${Math.floor(mins / 60)}h ${mins % 60}m`],
      ['Mode', session ? 'signed in' : isGuest() ? 'guest (saved in this browser)' : 'not signed in'],
    ];
    const ul = document.createElement('ul');
    for (const [label, value] of rows) {
      const li = document.createElement('li');
      li.className = 'modal-row';
      li.innerHTML = `<div class="grow"><b>${label}</b><span>${value}</span></div>`;
      ul.append(li);
    }
    body.append(ul);

    const signOut = document.createElement('button');
    signOut.type = 'button';
    signOut.className = 'ghost wide';
    signOut.textContent = session ? 'Sign out' : 'Sign in';
    signOut.addEventListener('click', () => {
      if (session) signOutAccount();
      else openDoor();
    });
    body.append(signOut);
    return;
  }

  if (kind === 'pets') {
    const head = document.createElement('h3');
    head.textContent = 'Companions';
    body.append(head);

    const ul = document.createElement('ul');
    for (const pet of Object.values(PETS)) {
      const on = petChoice === pet.id;
      const li = document.createElement('li');
      li.className = 'modal-row';
      li.innerHTML = `
        <span class="bag-icon">${petIcon(pet.id)}</span>
        <div class="grow"><b>${pet.name}</b><span>${pet.hp} HP · ${pet.damage} damage · ${pet.speed > 120 ? 'quick' : 'steady'}</span></div>
        <button class="ghost small" type="button" ${on ? 'disabled' : ''}>${on ? 'With you' : 'Choose'}</button>`;
      li.querySelector('button').addEventListener('click', () => {
        petChoice = pet.id;
        try { localStorage.setItem(PET_KEY, pet.id); } catch { /* private */ }
        paintLobby();
        renderLobbyPanel('pets');
        toast(`${pet.name} joins you`, 'chest');
      });
      ul.append(li);
    }
    body.append(ul);
    return;
  }

  if (kind === 'events') {
    body.append(seasonBanner({ closable: false }));

    const head = document.createElement('h3');
    head.textContent = themeInfo.banner.title;
    body.append(head);

    body.append(row(`
      <div class="grow">
        <b>${themeInfo.tagline}</b>
        <span>${themeInfo.starts} → ${themeInfo.ends} · ${themeInfo.daysLeftLabel}</span>
      </div>`));

    const list = document.createElement('ul');
    for (const line of themeInfo.whatsNew) {
      const li = document.createElement('li');
      li.className = 'modal-row';
      li.innerHTML = `<span>${line}</span>`;
      list.append(li);
    }
    body.append(list);

    // what comes next, so the calendar is never a surprise
    const next = THEMES[(THEMES.findIndex((t) => t.id === theme.id) + 1) % THEMES.length];
    const nextNote = document.createElement('p');
    nextNote.className = 'modal-note';
    nextNote.textContent = `Next: ${next.name} — ${next.tagline} It switches itself on the first day of its window; nothing to claim, nothing to install.`;
    body.append(nextNote);

    const fairness = document.createElement('p');
    fairness.className = 'modal-note';
    fairness.textContent = 'Colours and words change. The numbers never do.';
    body.append(fairness);
    return;
  }

  if (kind === 'coop') {
    const head = document.createElement('h3');
    head.textContent = 'Play together';
    body.append(head);

    const note = document.createElement('p');
    note.className = 'modal-note';
    note.textContent = coop.enabled
      ? 'Up to eight heroes, one world.'
      : 'Co-op needs the realtime gateway, and this deployment has none. The game plays exactly the same alone.';
    body.append(note);

    if (!coop.enabled) {
      const solo = document.createElement('p');
      solo.className = 'modal-note';
      solo.textContent = 'Your run and your save work without it.';
      body.append(solo);
      return;
    }

    if (coop.code) {
      body.append(row(`
        <div class="grow"><b>Room ${coop.code}</b><span>${coop.peers().length + 1} of 4 in the world${coop.host ? ' · you are the host' : ''}</span></div>`));
      const leave = document.createElement('button');
      leave.type = 'button';
      leave.className = 'ghost wide';
      leave.textContent = 'Leave the room';
      leave.addEventListener('click', () => {
        coop.leave();
        paintLobby();
        renderLobbyPanel('coop');
      });
      body.append(leave);
      return;
    }

    const make = document.createElement('button');
    make.type = 'button';
    make.className = 'primary wide';
    make.textContent = 'Make a room';
    make.addEventListener('click', () => {
      coop.setName(heroName());
      coop.create();
      // the socket may still be opening: ask once more if nothing came back
      setTimeout(() => {
        if (!coop.code) coop.create();
        paintLobby();
        renderLobbyPanel('coop');
      }, 1200);
    });
    body.append(make);

    const joinRow = row(`
      <div class="grow"><b>Join a room</b><span></span></div>`);
    const input = document.createElement('input');
    input.maxLength = 6;
    input.placeholder = 'CODE';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.className = 'coop-code';
    const go = document.createElement('button');
    go.type = 'button';
    go.className = 'ghost small';
    go.textContent = 'Join';
    go.addEventListener('click', () => {
      coop.setName(heroName());
      const wanted = input.value;
      coop.join(wanted);
      setTimeout(() => {
        if (!coop.code) coop.join(wanted);
        paintLobby();
        renderLobbyPanel('coop');
      }, 1200);
    });
    joinRow.append(input, go);
    body.append(joinRow);

    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'ghost wide';
    open.textContent = 'Join the open room';
    open.addEventListener('click', () => {
      coop.setName(heroName());
      coop.join('');
      setTimeout(() => {
        if (!coop.code) coop.join('');
        paintLobby();
        renderLobbyPanel('coop');
      }, 1200);
    });
    body.append(open);

    const status = document.createElement('p');
    status.className = 'modal-note';
    status.id = 'coopStatus';
    status.textContent = coopNotice || 'Waiting for a room…';
    body.append(status);
    return;
  }
}

function openLobbyPanel(kind) {
  const modal = document.getElementById('lobbyModal');
  if (!modal) return;
  telemetry.feature(`lobby_${kind}`);
  modal.classList.remove('hidden');
  renderLobbyPanel(kind);
}

document.getElementById('lobbyAccount')?.addEventListener('click', () => openLobbyPanel('account'));
document.getElementById('lobbyAccount')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') openLobbyPanel('account');
});

// The loadout rail: a slot opens the panel that changes it.
document.querySelectorAll('[data-gear]').forEach((slot) => {
  slot.addEventListener('click', () => {
    openLobbyPanel(slot.dataset.gear === 'pet' ? 'pets' : 'bag');
  });
});

document.getElementById('btnCoopQuick')?.addEventListener('click', () => openLobbyPanel('coop'));

document.getElementById('btnModalClose')?.addEventListener('click', () => {
  document.getElementById('lobbyModal')?.classList.add('hidden');
});

document.getElementById('lobbyModal')?.addEventListener('click', (e) => {
  if (e.target.id === 'lobbyModal') e.target.classList.add('hidden');
});

/* ------------------------------------------------------- lobby figure --- */

/**
 * The lobby hero and pet are 3D actors now. This painted them onto a 2D canvas that
 * has been removed, so it stays as an empty call to keep its callers honest.
 */
function drawLobbyFigure() { /* drawn by render3d in the lobby */ }

/* ------------------------------------------------------- account, lobby ---
   One character per account. The hero is fixed at creation; the name can
   change once a month (the server enforces it). If the backend is unreachable
   the character is kept locally, so the game never becomes unplayable. */

const LOCAL_PROFILE_KEY = 'zendrift_profile_v1';
let profile = null;
let createGender = 'm';

function readLocalProfile() {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_PROFILE_KEY) || 'null');
  } catch {
    return null;
  }
}

function writeLocalProfile(value) {
  try {
    const safeProfile = value && typeof value === 'object'
      ? {
          exists: !!value.exists,
          name: typeof value.name === 'string' ? value.name : '',
          gender: value.gender === 'f' ? 'f' : 'm',
          canRename: !!value.canRename,
          renameInDays: Number.isFinite(value.renameInDays) ? value.renameInDays : 0,
        }
      : null;
    localStorage.setItem(LOCAL_PROFILE_KEY, JSON.stringify(safeProfile));
  } catch {
    /* private mode */
  }
}

async function fetchProfile() {
  const id = playerId();
  if (!id) return null;
  try {
    // A door that waits six seconds on a sick database feels broken. Give the
    // server 2.5 s, then carry on with what this browser already knows.
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout
      ? AbortSignal.timeout(2500)
      : undefined;
    const res = await fetch(`/api/profile/${id}`, { headers: authHeaders(), cache: 'no-store', signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/** The right-hand rail: what is in each slot, with its own icon. */
function paintGearRail() {
  const data = lobbyData();
  const equipped = data.equipped || {};
  const set = (slot, name, icon) => {
    const nameEl = document.getElementById(`gearName${slot}`);
    const iconEl = document.getElementById(`gearIcon${slot}`);
    if (nameEl) nameEl.textContent = name;
    if (iconEl) iconEl.innerHTML = icon;
  };
  for (const slot of ['weapon', 'bag', 'shirt', 'pants']) {
    const item = itemById(equipped[slot]);
    const cap = slot.charAt(0).toUpperCase() + slot.slice(1);
    set(cap, item ? item.name : 'Empty', item ? itemIcon(item.id) : '—');
  }
  const pet = PETS[petChoice] || PETS.fox;
  const skin = petSkin(theme, petChoice, { body: pet.colour, trim: pet.trim });
  set(
    'Pet',
    pet.name,
    `<svg viewBox="0 0 32 32" width="26" height="26" fill="none" stroke="${skin.body}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 22c0-6 3-10 8-10s8 4 8 10"/><path d="M11 13l-2-5 5 2"/><path d="M21 13l2-5-5 2"/><path d="M13 26v3M19 26v3"/><circle cx="16" cy="17" r="1"/></svg>`,
  );

  const coopChip = document.getElementById('btnCoopQuick');
  if (coopChip) {
    coopChip.classList.toggle('on', !!coop.code);
    coopChip.textContent = coop.code ? `Room ${coop.code}` : 'Play with friends';
  }
  const railCoop = document.getElementById('railCoop');
  if (railCoop) railCoop.textContent = coop.code ? coop.code : 'solo';
  const railDays = document.getElementById('railEventDays');
  if (railDays) railDays.textContent = `${themeInfo.daysLeft}d`;
  const railMissions = document.getElementById('railMissionCount');
  if (railMissions) railMissions.textContent = `${MISSION_POOL.filter((j) => !claimedJobs()[j.id]).length} jobs`;
}

function paintLobby() {
  const name = heroName();
  el.lobbyName.textContent = name;
  el.lobbyAvatar.textContent = name.slice(0, 1).toUpperCase();
  const save = readSave();
  const level = save && save.player ? save.player.level : 1;
  const gold = save && save.player ? save.player.gold : 0;
  const guest = !readSession() && isGuest();
  const who = `${heroGender() === 'f' ? 'Female' : 'Male'} · level ${level} · ${gold} gold`;
  el.lobbyDetail.textContent = guest ? `${who} · guest` : who;
  const accountChip = document.getElementById('lobbyAccount');
  if (accountChip) accountChip.classList.toggle('signed-in', !!readSession());
  const goldChip = document.getElementById('purseGold');
  const levelChip = document.getElementById('purseLevel');
  if (goldChip) goldChip.textContent = `🪙 ${gold}`;
  if (levelChip) levelChip.textContent = `LV ${level}`;
  // the ladder decides the rank name, not the level: two players on level 8 can be
  // a Wayfarer and a Scout depending on what they actually did
  const standing = rankFor(pointsFor(save));
  const rankLevel = document.getElementById('rankLevel');
  if (rankLevel) rankLevel.textContent = String(level);
  const rankBadge = document.getElementById('rankBadge');
  const rankName = document.getElementById('rankName');
  if (rankName) {
    rankName.textContent = standing.rank.name;
    if (rankBadge) rankBadge.title = `${standing.rank.name} — ${standing.points} points`;
  }
  const railRank = document.getElementById('railRankName');
  if (railRank) railRank.textContent = standing.rank.name;
  const nextName = document.getElementById('rankNextName');
  const nextLeft = document.getElementById('rankNextLeft');
  const nextFill = document.getElementById('rankNextFill');
  const nextChip = document.getElementById('rankNext');
  if (nextName) nextName.textContent = standing.next ? standing.next.name : 'Top rank';
  if (nextLeft) nextLeft.textContent = standing.next ? `${standing.remaining} left` : `${standing.points} pts`;
  if (nextFill) nextFill.style.width = `${Math.round(standing.progress * 100)}%`;
  if (nextChip) nextChip.style.setProperty('--rank-colour', standing.rank.colour);
  // the bar under the name: how far into the current level the hero is. The game
  // has no experience total yet, so it reads from kills, which it does track.
  const xpFill = document.getElementById('heroXpFill');
  if (xpFill) {
    const kills = (save && save.kills) || 0;
    const need = 10;
    xpFill.style.width = `${Math.min(100, Math.round(((kills % need) / need) * 100))}%`;
  }
  applyTheme();
  coop.setName(heroName());
  paintGearRail();
  drawLobbyFigure();
  applyLobbyMood();
  const canRename = !profile || profile.canRename !== false;
  el.btnRename.disabled = !canRename;
  el.btnRename.textContent = canRename
    ? 'Rename'
    : `Rename in ${profile.renameInDays || 30}d`;
}

function showLobby() {
  paintLobby();
  refreshTitle();
  showScreen('title');
}

/**
 * A guest who signs in keeps what they earned: the browser save is copied to
 * the account, so the hero they were playing does not vanish on the next boot.
 */
async function adoptGuestSave(accountPlayerId) {
  if (!accountPlayerId) return;
  const local = readSave();
  if (!local) return;
  try {
    await fetch(`/api/save/${accountPlayerId}`, {
      method: 'PUT',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ state: { ...local, savedAt: Date.now() } }),
    });
    toast('Your guest progress moved to this account');
  } catch {
    /* the local copy is still there */
  }
}

const login = createLogin({
  root: el.screens.login,
  statusEl: document.getElementById('loginStatus'),
  onSignedIn: async (data) => {
    telemetry.feature(data && data.playerId ? 'account_sign_in' : 'account_guest');
    if (data && data.playerId) await adoptGuestSave(data.playerId);
    bootAccount();
  },
});

/** Telegram's door: the signed payload the Mini App already carries. */
/* The Telegram door only works inside Telegram: there the client signs a
   payload. In an ordinary browser the button is hidden rather than sitting
   there doing nothing. */
function hideTelegramDoor() {
  const btn = document.getElementById('btnTelegramLogin');
  if (!btn) return;
  const inside = !!telegram.user();
  btn.classList.toggle('hidden', !inside);
  if (inside) btn.textContent = `Continue as ${telegram.user().name || 'your Telegram self'}`;
}

/* In a plain browser there is no initData to sign, so Telegram offers the Login
   Widget instead: a button that hands back a payload signed with the same bot
   token. It only appears once the bot's domain is set in BotFather. */
/* Google's own button, drawn by their script. It only appears when the server
   has a client id - otherwise the page would offer a door that cannot open. */
/* A plain link, not a third-party script: inside Telegram's in-app browser the
   Google script is often blocked, and a button that needs it looks broken. This
   one is an anchor - it always appears, and the server does the talking. */
/* Once the lobby is on screen, offer the beta - once per sitting, and only to
   someone who is on the public build. */
const BETA_ASKED = 'zendrift_beta_asked_v1';   // remembered across refreshes

/* The season's banner greets every player who reaches the lobby, with a cross
   so it never becomes something they cannot get rid of. The key carries the
   theme id, so a new season offers itself again instead of staying hidden. */
const SEASON_SEEN = 'zendrift_season_seen';

function offerSeasonEvent() {
  const host = document.getElementById('lobbyEventSlot');
  if (!host) return;
  let seen = '';
  try { seen = localStorage.getItem(SEASON_SEEN) || ''; } catch { /* private mode */ }
  if (seen === theme.id) { offerBeta(); return; }   // this season was put away
  const card = seasonBanner();
  host.replaceChildren(card);
  card.querySelector('.season-x')?.addEventListener('click', () => {
    try { localStorage.setItem(SEASON_SEEN, theme.id); } catch { /* private mode */ }
    host.replaceChildren();
    host.classList.add('hidden');
    offerBeta();                                    // the next banner waits its turn
  });
  host.classList.remove('hidden');
}

/* A tap anywhere off the card closes it - the same as its cross, with the same
   bookkeeping, so it does not come back on the next refresh. */
function tapAnywhereClosesCards() {
  document.addEventListener('pointerdown', (event) => {
    const spring = document.querySelector('.spring-banner');
    if (spring && !spring.contains(event.target)) {
      spring.querySelector('#eventClose')?.click();
      return;
    }
    const beta = document.getElementById('betaInvite');
    if (beta && !beta.classList.contains('hidden') && !beta.contains(event.target)) {
      document.getElementById('btnBetaNo')?.click();
    }
  }, true);
}

function offerBeta() {
  if (document.body.classList.contains('beta')) return;
  try { if (localStorage.getItem(BETA_ASKED) === '1') return; } catch { /* private mode */ }
  const box = document.getElementById('betaInvite');
  if (!box) return;
  setTimeout(() => box.classList.remove('hidden'), 700);
}

function closeBetaInvite(goBeta) {
  try { localStorage.setItem(BETA_ASKED, '1'); } catch { /* private mode */ }
  document.getElementById('betaInvite')?.classList.add('hidden');
  if (goBeta) location.href = '?beta=1';
}

/* The beta deployment says so, quietly, in the corner. */
/* One URL, two channels. `?beta=1` turns the beta on and remembers it;
   `?beta=0` turns it off again. A deployment can also be beta outright, via
   CHANNEL=beta, for a preview build. */
/* The public URL stays public: the beta is only on while the address says so.
   Nothing is remembered, so nobody is left stuck in beta by a link they tapped
   once. */
function betaWanted() {
  return new URLSearchParams(location.search).get('beta') === '1';
}

async function showChannel() {
  let deployedBeta = false;
  try {
    const cfg = await (await fetch('/api/config')).json();
    deployedBeta = cfg.channel === 'beta';
  } catch { /* the chip is a nicety */ }

  const beta = deployedBeta || betaWanted();
  document.body.classList.toggle('beta', beta);
  if (!beta) return;

  const chip = document.getElementById('betaChip');
  if (chip) {
    chip.classList.remove('hidden');
    chip.textContent = 'BETA · back to public';
    chip.href = '?beta=0';
  }
  document.title = 'ZenDrift BETA';
}

async function mountGoogleDoor() {
  const box = document.getElementById('googleDoor');
  if (!box) return;
  let cfg = {};
  try {
    cfg = await (await fetch('/api/config')).json();
  } catch { return; }
  if (!cfg.google) return;

  const link = document.createElement('a');
  link.className = 'google-door-button';
  link.href = '/api/auth/google/start';
  link.innerHTML = `
    <svg class="g-logo" viewBox="0 0 48 48" width="20" height="20" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9 3.6l6.7-6.7C35.6 2.6 30.2 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.8 6.1C12.3 13.4 17.6 9.5 24 9.5z"/>
      <path fill="#4285F4" d="M46.1 24.6c0-1.6-.1-3.1-.4-4.6H24v9.1h12.4c-.5 2.9-2.1 5.3-4.5 6.9l7.6 5.9c4.4-4.1 6.6-10.1 6.6-17.3z"/>
      <path fill="#FBBC05" d="M10.4 28.7c-.5-1.5-.8-3-.8-4.7s.3-3.2.8-4.7l-7.8-6.1C.9 16.4 0 20.1 0 24s.9 7.6 2.6 10.8l7.8-6.1z"/>
      <path fill="#34A853" d="M24 48c6.2 0 11.4-2 15.2-5.5l-7.6-5.9c-2.1 1.4-4.8 2.3-7.6 2.3-6.4 0-11.7-3.9-13.6-9.3l-7.8 6.1C6.5 42.6 14.6 48 24 48z"/>
    </svg>
    <span>Continue with Google</span>`;
  box.replaceChildren(link);
}

/* Coming back from Google: the server puts the session in the query string. */
function adoptGoogleSession() {
  const params = new URLSearchParams(location.search);
  const token = params.get('signin');
  const player = params.get('player');
  const error = params.get('google_error');

  if (error) {
    const status = document.getElementById('loginStatus');
    if (status) status.textContent = `Google sign-in failed (${error})`;
    history.replaceState(null, '', location.pathname);
    return true;
  }
  if (token && player) {
    writeSession({ token, playerId: player });
    history.replaceState(null, '', location.pathname);
    bootAccount();
    return true;
  }
  return false;
}

function mountTelegramWidget() {
  const box = document.getElementById('telegramWidget');
  if (!box || telegram.user()) return;      // inside Telegram the SDK is enough

  window.onTelegramAuth = async (user) => {
    const status = document.getElementById('loginStatus');
    try {
      const res = await fetch('/api/auth/telegram/widget', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(user),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.token) throw new Error(data.error || 'Telegram sign-in failed');
      writeSession({ token: data.token, playerId: data.playerId });
      bootAccount();
    } catch (err) {
      if (status) status.textContent = err.message || 'Telegram sign-in failed';
    }
  };

  const script = document.createElement('script');
  script.async = true;
  script.src = 'https://telegram.org/js/telegram-widget.js?22';
  script.setAttribute('data-telegram-login', 'ZenDrift_bot');
  script.setAttribute('data-size', 'large');
  script.setAttribute('data-radius', '10');
  script.setAttribute('data-onauth', 'onTelegramAuth(user)');
  script.setAttribute('data-request-access', 'write');
  box.append(script);
}

async function telegramSignIn() {
  const status = document.getElementById('loginStatus');
  const initData = tgInitData();
  if (!initData) {
    if (status) status.textContent = 'Open this inside Telegram.';
    return;
  }
  try {
    const res = await fetch('/api/auth/telegram', {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: '{}',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.token) {
      const why = data.reason ? ` (${data.reason})` : '';
      throw new Error((data.error || 'Telegram sign-in failed') + why);
    }
    writeSession({ token: data.token, playerId: data.playerId });
    telemetry.feature('account_telegram');
    bootAccount();
  } catch (err) {
    if (status) status.textContent = err.message || 'Telegram sign-in failed';
  }
}

document.getElementById('btnTelegramLogin')?.addEventListener('click', telegramSignIn);

/** Back to the door, with no account and no guest flag. */
function openDoor() {
  writeSession(null);
  try {
    localStorage.removeItem('zendrift_guest');
  } catch {
    /* private mode */
  }
  profile = null;
  showScreen('login');
  login.focus();
}

/** Sign out of the account, keeping the run on this device. */
function signOutAccount() {
  writeSession(null);
  try {
    localStorage.removeItem('zendrift_guest');
  } catch {
    /* private mode */
  }
  profile = null;
  document.getElementById('lobbyModal')?.classList.add('hidden');
  openDoor();
  toast('Signed out');
}

async function bootAccount() {
  // Inside Telegram the signed payload is the identity, so there is no door.
  // On the website, sign in first - or skip it and play locally.
  const inTelegram = !!telegram.user();
  let session = readSession();

  // Opening the game from the bot is the sign-in. The payload Telegram already
  // signed is traded for a session before anything else asks a question: no
  // login screen, no logout, no button to press.
  if (inTelegram && !session) {
    try {
      const res = await fetch('/api/auth/telegram', {
        method: 'POST',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: '{}',
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.token) {
        writeSession({ token: data.token, playerId: data.playerId });
        session = readSession();
        telemetry.feature('account_telegram');
      }
    } catch {
      // Offline: the payload still identifies the save, so play continues.
    }
  }

  if (!inTelegram && !session && !isGuest()) {
    showScreen('login');
    login.focus();
    appReady = true;
    return;
  }

  const remote = await fetchProfile();
  if (remote && remote.exists) {
    profile = remote;
    writeLocalProfile(profile);
    showLobby();
    return;
  }
  // The hero this browser already made wins over an empty server: a guest who
  // played yesterday must never be sent back to "Your name" because a row was
  // lost. The local character is pushed back up instead.
  const local = readLocalProfile();
  if (local && local.exists && local.name) {
    profile = local;
    if (remote && remote.exists === false) pushLocalProfile(local);
    showLobby();
    return;
  }
  if (remote && remote.exists === false) {
    showCreateStep(1);
    showScreen('create');
    return;
  }
  // No backend answer: keep playing with a local character.
  showCreateStep(1);
  showScreen('create');
}

/** Put a locally kept character back on the server, quietly, in the background. */
async function pushLocalProfile(local) {
  const id = playerId();
  if (!id || !local || !local.name) return;
  try {
    await fetch(`/api/profile/${id}`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ name: local.name, gender: local.gender === 'f' ? 'f' : 'm' }),
    });
  } catch {
    /* offline: the local copy still plays */
  }
}

async function createCharacter() {
  const name = (el.createName.value || '').trim().slice(0, 16);
  if (!name) {
    el.createStatus.textContent = 'Pick a name first.';
    el.createName.focus();
    return;
  }
  if (name.length < 2) {
    el.createStatus.textContent = 'A name needs at least two letters.';
    el.createName.focus();
    return;
  }
  if (!/^[\p{L}\p{N} _.-]+$/u.test(name)) {
    el.createStatus.textContent = 'Letters, numbers, spaces, - _ and . only.';
    el.createName.focus();
    return;
  }
  el.btnCreate.disabled = true;
  el.createStatus.textContent = 'Creating…';
  const id = playerId();
  let problem = '';
  let keptOffline = false;
  if (id) {
    try {
      const res = await fetch(`/api/profile/${id}`, {
        method: 'POST',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({ name, gender: createGender }),
        // the same 2.5 s as the door: a sick database must not hold the player
        signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout
          ? AbortSignal.timeout(2500)
          : undefined,
      });
      if (!res.ok && res.status !== 409) {
        // A 5xx means the backend answered but cannot store anything right
        // now: the same dead end as no answer at all. Keep the hero on this
        // device instead of holding the player at the door.
        if (res.status < 500) {
          const body = await res.json().catch(() => ({}));
          problem = body.error || 'Could not create the hero.';
        } else {
          keptOffline = true;
        }
      }
      if (res.status === 409) {
        // Already made on another device: use it. If there is no character on
        // this id, the name itself is taken — say so and stay here, rather
        // than quietly making a local-only hero that vanishes on reload.
        const existing = await fetchProfile();
        if (existing && existing.exists) {
          profile = existing;
          writeLocalProfile(profile);
          el.btnCreate.disabled = false;
          el.createStatus.textContent = '';
          showLobby();
          return;
        }
        problem = 'That name is already taken. Pick another one.';
      }
    } catch {
      /* no answer in time: keep the hero on this device */
      keptOffline = true;
    }
  }
  el.btnCreate.disabled = false;
  if (problem) {
    el.createStatus.textContent = problem;
    return;
  }
  profile = { exists: true, name, gender: createGender, canRename: true, renameInDays: 0 };
  writeLocalProfile(profile);
  el.createStatus.textContent = '';
  showLobby();
  if (keptOffline) toast('Server unreachable — hero kept on this device');
}

async function saveRename() {
  const name = (el.renameName.value || '').trim().slice(0, 16);
  if (!name) {
    el.renameStatus.textContent = 'Pick a name first.';
    return;
  }
  const id = playerId();
  if (id) {
    try {
      const res = await fetch(`/api/profile/${id}`, {
        method: 'PATCH',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({ name }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status < 500) {
          el.renameStatus.textContent = body.error || 'Could not rename.';
          return;
        }
        // Storage is down: keep the new name here, exactly as the catch below
        // does when there is no answer at all.
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      profile = {
        exists: true,
        name: body.name,
        gender: body.gender,
        canRename: body.canRename,
        renameInDays: body.renameInDays,
      };
    } catch {
      profile = { ...profile, name, canRename: false, renameInDays: 30 };
    }
  } else {
    profile = { ...profile, name, canRename: false, renameInDays: 30 };
  }
  writeLocalProfile(profile);
  el.renameStatus.textContent = '';
  el.renameRow.classList.add('hidden');
  paintLobby();
  toast('Name changed');
}

document.querySelectorAll('#createGender .seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    createGender = btn.dataset.gender === 'f' ? 'f' : 'm';
    document.querySelectorAll('#createGender .seg-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.gender === createGender);
    });
  });
});

el.btnCreate.addEventListener('click', createCharacter);

/* The door asks one thing at a time: the name, then the hero. */
function showCreateStep(step) {
  const first = document.getElementById('createStepName');
  const second = document.getElementById('createStepHero');
  const dot1 = document.getElementById('stepDot1');
  const dot2 = document.getElementById('stepDot2');
  first?.classList.toggle('hidden', step !== 1);
  second?.classList.toggle('hidden', step !== 2);
  dot1?.classList.toggle('on', step === 1);
  dot2?.classList.toggle('on', step === 2);
  el.createStatus.textContent = '';
}

document.getElementById('btnNameNext')?.addEventListener('click', () => {
  const name = (el.createName.value || '').trim();
  if (!name) {
    el.createStatus.textContent = 'Pick a name first.';
    return;
  }
  showCreateStep(2);
});

document.getElementById('btnHeroBack')?.addEventListener('click', () => showCreateStep(1));
el.btnRename.addEventListener('click', () => {
  if (el.btnRename.disabled) return;
  el.renameRow.classList.toggle('hidden');
  if (!el.renameRow.classList.contains('hidden')) {
    el.renameName.value = heroName();
    el.renameName.focus();
  }
});
el.btnRenameSave.addEventListener('click', saveRename);

function startGame(save = null) {
  // In a room everybody generates the same world from the room's seed: the
  // save still brings the hero, the gold and the gear, but not its own map.
  const roomSeed = coop && coop.code && coop.seed ? coop.seed : 0;
  const seed = roomSeed || (save ? save.seed : (Date.now() % 900000) + 1013);
  const savedGender = save && save.player && save.player.gender;
  // the pet standing in the lobby is the pet that walks into the run
  const chosenPet = (save && save.petId) || petChoice;
  if (save && !save.petId) { save.petId = chosenPet; writeSave(); }
  game = createGame({ seed, save, gender: savedGender || heroGender(), petId: chosenPet });
  demoWorld = false;
  running = true;
  paused = false;
  victorySent = false;
  saveTimer = 0;
  keys.clear();
  Object.assign(pressed, { attack: false, dodge: false, interact: false, heal: false, skill: null });
  Object.assign(stick, { x: 0, y: 0, active: false });
  camera.x = game.player.x - renderer.size.W / 2;
  camera.y = game.player.y - renderer.size.H / 2;
  showScreen(null);
  telegram.setBackVisible(true);
  updateHud();
  updateSkillButtons();
  telemetry.feature('run_start');
  coop.setName(heroName());
  coop.connect();
  updateCoopHud();
  if (save) toast(`Welcome back, ${heroName()}`, 'chest');
  else toast('The Ember Warden stirs in the north-east', 'boss');
  writeSave();
}

/* ------------------------------------------------------------- the bag --- */

/**
 * A small silhouette per weapon and garment, so a row is recognisable before
 * you read it. Drawn as inline SVG: no image files, no requests.
 */
function petIcon(id) {
  const fur = id === 'pup' ? '#8d99b5' : '#e07a3c';
  return '<svg viewBox="0 0 32 32" width="26" height="26" fill="none" stroke="' + fur +
    '" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M8 22c0-6 3-10 8-10s8 4 8 10"/><path d="M11 13l-2-5 5 2"/><path d="M21 13l2-5-5 2"/>' +
    '<path d="M13 26v3M19 26v3"/><circle cx="16" cy="17" r="1"/></svg>';
}

function itemIcon(id) {
  const item = itemById(id);
  if (!item) return '';
  const stroke = 'currentColor';
  const base = '<svg viewBox="0 0 32 32" width="26" height="26" fill="none" stroke="' + stroke +
    '" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">';
  const body = {
    gun_pistol: '<path d="M6 12h14l3 4h3"/><path d="M9 12v4"/><path d="M6 12v5h6v-5"/>',
    gun_shotgun: '<path d="M4 14h22"/><path d="M8 14v4l5 4"/><path d="M6 18h7"/>',
    gun_rifle: '<path d="M3 15h24"/><path d="M11 15v5l6 3"/><path d="M17 11v4"/><path d="M23 12v3"/>',
    blade_rusty: '<path d="M8 24 24 8"/><path d="M6 22l4 4"/><path d="M20 6l4 4"/>',
    blade_iron: '<path d="M8 24 25 7"/><path d="M6 22l4 4"/><path d="M21 5l4 4"/>',
    blade_ember: '<path d="M8 24 25 7"/><path d="M6 22l4 4"/><path d="M21 5l4 4"/><circle cx="24" cy="8" r="2.4"/>',
    cloth_rags: '<path d="M12 6h8l4 6-4 2v12H12V14l-4-2z"/>',
    cloth_leather: '<path d="M12 6h8l5 7-4 3v10H11V16l-4-3z"/>',
    cloth_plate: '<path d="M12 5h8l5 7-4 3v11H11V15l-4-3z"/><path d="M14 16h4"/>',
  }[id] || '<circle cx="16" cy="16" r="7"/>';
  return base + body + '</svg>';
}

function bagRow(id) {
  const item = itemById(id);
  if (!item) return null;
  const on = game.player.equipped && game.player.equipped[item.slot] === id;
  const li = document.createElement('li');
  if (on) li.classList.add('on');

  const icon = document.createElement('span');
  icon.className = 'bag-icon';
  icon.innerHTML = itemIcon(id);

  const who = document.createElement('div');
  who.className = 'who';
  const name = document.createElement('b');
  name.textContent = item.name;
  const meta = document.createElement('span');
  meta.textContent = item.slot === 'weapon' || item.slot === 'bag'
    ? `+${item.atk} attack · ${item.desc}`
    : `+${item.hp} max HP · ${item.desc}`;
  who.append(name, meta);

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = on ? 'Equipped' : 'Equip';
  btn.disabled = on;
  btn.addEventListener('click', () => {
    const result = equipItemById(game, id);
    if (result.ok) {
      telemetry.feature('equip_item');
      toast(result.message, 'chest');
      renderBag();
      updateHud();
      writeSave();
    } else {
      toast(result.message, 'death');
    }
  });

  li.append(icon, who, btn);
  return li;
}

function renderBag() {
  if (!game) return;
  const bag = game.player.inventory || [];
  const fill = (list, slot) => {
    list.textContent = '';
    const ids = bag.filter((id) => itemById(id) && itemById(id).slot === slot);
    if (!ids.length) {
      const li = document.createElement('li');
      li.textContent = 'Nothing yet — chests and lucky kills drop gear.';
      list.append(li);
      return;
    }
    for (const id of ids) {
      const row = bagRow(id);
      if (row) list.append(row);
    }
  };
  fill(el.bagListWeapons, 'weapon');
  fill(el.bagListBagWeapons, 'bag');
  fill(el.bagListShirts, 'shirt');
  fill(el.bagListOutfits, 'pants');
}

/** Everything for sale, with what it actually does. */
function renderStore() {
  const list = document.getElementById('bagStore');
  if (!list || !game) return;
  const owned = new Set(
    (game.player.inventory || []).concat(Object.values(game.player.equipped || {})).filter(Boolean),
  );
  const forSale = Object.values(ITEMS).filter((item) => item.price > 0 && !owned.has(item.id));

  list.innerHTML = '';
  if (!forSale.length) {
    list.innerHTML = '<li class="empty">You own everything in the store</li>';
    return;
  }

  for (const item of forSale) {
    const li = document.createElement('li');
    const can = game.player.gold >= item.price;
    li.className = 'bag-row';
    li.innerHTML = `
      <span class="bag-icon">${itemIcon(item.id)}</span>
      <div class="bag-meta">
        <b>${item.name}</b>
        <span>${item.desc || ''}</span>
      </div>
      <button class="ghost small" type="button" ${can ? '' : 'disabled'}>${item.price} 🪙</button>`;
    li.querySelector('button').addEventListener('click', () => {
      if (game.player.gold < item.price) return;
      game.player.gold -= item.price;
      grantItem(game, item.id);
      toast(`${item.name} bought`, 'chest');
      saveSoon();
      paintLobby();
      openBag();
    });
    list.appendChild(li);
  }
}

/** Three small jobs, and what they pay. */
function renderMissions() {
  const list = document.getElementById('bagMissions');
  if (!list || !game) return;
  const opened = game.world ? game.world.chests.filter((c) => c.opened).length : 0;
  const jobs = [
    { label: 'Slay 10 beasts', have: Math.min(10, game.kills || 0), need: 10, pay: 60 },
    { label: 'Open 3 chests', have: Math.min(3, opened), need: 3, pay: 45 },
    { label: 'Reach level 5', have: Math.min(5, game.player.level || 1), need: 5, pay: 90 },
  ];

  list.innerHTML = '';
  for (const job of jobs) {
    const done = job.have >= job.need;
    const li = document.createElement('li');
    li.className = 'bag-row';
    li.innerHTML = `
      <div class="bag-meta">
        <b>${job.label}</b>
        <span>${job.have} / ${job.need}${done ? ' · done' : ''}</span>
      </div>
      <button class="ghost small" type="button" ${done ? '' : 'disabled'}>${done ? 'Claim ' + job.pay + ' 🪙' : job.pay + ' 🪙'}</button>`;
    li.querySelector('button').addEventListener('click', () => {
      if (!done) return;
      game.player.gold += job.pay;
      game.player.claimed = game.player.claimed || {};
      game.player.claimed[job.label] = true;
      toast(`+${job.pay} gold`, 'chest');
      saveSoon();
      paintLobby();
      openBag();
    });
    list.appendChild(li);
  }
}

function openBag() {
  if (!running || !game) {
    toast('Start a run to open the bag', 'chest');
    return;
  }
  paused = true;
  writeSave();
  renderBag();
  showScreen('bag');
}

function closeBag() {
  paused = false;
  showScreen(null);
}

for (const [control, id] of [['skill1', 'whirl'], ['skill2', 'nova']]) {
  const node = CONTROLS[control];
  if (!node) continue;
  node.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    pressed.skill = id;
  });
}

document.getElementById('btnDockPlay')?.addEventListener('click', () => {
  document.getElementById('btnNew')?.click();
});

document.querySelectorAll('[data-lobby-tab]').forEach((tab) => {
  tab.addEventListener('click', () => {
    const which = tab.dataset.lobbyTab;
    openLobbyPanel(which);
  });
});

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen().catch(() => {});
}

document.getElementById('btnFullscreenLogin')?.addEventListener('click', toggleFullscreen);

document.getElementById('btnFullscreenLobby')?.addEventListener('click', () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen().catch(() => {});
});

const btnFullscreen = document.getElementById('btnFullscreen');

/* FP and TP. The choice is remembered, because a player picks one and keeps it. */
const btnCamera = document.getElementById('btnCamera');
function applyCameraMode(mode) {
  renderer3d?.setCameraMode?.(mode);
  if (btnCamera) {
    btnCamera.title = mode === 'fp' ? 'Over the shoulder (C)' : 'First person (C)';
    btnCamera.classList.toggle('on', mode === 'fp');
  }
}
let cameraMode = 'tp';
try { cameraMode = localStorage.getItem('zendrift.camera') || 'tp'; } catch { /* private mode */ }
btnCamera?.addEventListener('click', () => {
  cameraMode = cameraMode === 'fp' ? 'tp' : 'fp';
  applyCameraMode(cameraMode);
  try { localStorage.setItem('zendrift.camera', cameraMode); } catch { /* private mode */ }
});
// the choice a player made last time is applied before the first run, not after
applyCameraMode(cameraMode);
function refreshFullscreenLabel() {
  if (!btnFullscreen) return;
  const on = !!document.fullscreenElement;
  btnFullscreen.textContent = on ? 'Exit' : 'Full';
  btnFullscreen.title = on ? 'Leave fullscreen' : 'Fullscreen';
}
btnFullscreen?.addEventListener('click', async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    /* a browser that refuses fullscreen just keeps the window as it is */
  }
  refreshFullscreenLabel();
  refreshLayout();
});
document.addEventListener('fullscreenchange', () => {
  refreshFullscreenLabel();
  refreshLayout();
});

el.btnBag.addEventListener('click', () => (paused ? closeBag() : openBag()));

/* Back to camp, and sleeping through the night. */
document.getElementById('btnRecall')?.addEventListener('click', () => {
  if (!game || !running) return;
  const result = recallToCamp(game);
  toast(result.reason, result.ok ? 'chest' : 'levelup');
});

document.getElementById('btnSleep')?.addEventListener('click', () => {
  if (!game || !running) return;
  const result = sleepTillDawn(game);
  toast(result.reason, result.ok ? 'chest' : 'levelup');
  refreshNight();
});

/** The sleep button only makes sense after dark. */
function refreshNight() {
  const btn = document.getElementById('btnSleep');
  if (!btn) return;
  btn.classList.toggle('hidden', !nightNow(stateNow(game)) || !running);
}
el.btnBagClose.addEventListener('click', closeBag);

function togglePause(force) {
  if (!running) return;
  paused = force === undefined ? !paused : force;
  if (paused) {
    writeSave();
    showScreen('pause');
  } else {
    showScreen(null);
  }
}

function backToTitle() {
  running = false;
  paused = false;
  telegram.setBackVisible(false);
  // The lobby reads the save, so it has to be redrawn on the way in: gold,
  // level, gear and the figure all changed during the run.
  paintLobby();
  showScreen('title');
  refreshTitle();
}

/* ----------------------------------------------------------------- toasts */

function toast(text, kind = '') {
  const node = document.createElement('div');
  node.className = `toast ${kind}`.trim();
  node.textContent = text;
  el.toasts.append(node);
  while (el.toasts.children.length > 3) el.toasts.firstChild.remove();
  setTimeout(() => node.remove(), 3000);
}

/* -------------------------------------------------------- hall of legends */

function renderLegends(rows) {
  for (const list of [el.legends, el.legends2]) {
    if (!list) continue;
    list.innerHTML = '';
    if (!Array.isArray(rows) || rows.length === 0) {
      list.innerHTML = '<li class="empty">No one has felled the Warden yet</li>';
      continue;
    }
    rows.slice(0, 8).forEach((row, i) => {
        const li = document.createElement('li');
        const rank = document.createElement('span');
        rank.className = 'rank';
        rank.textContent = String(i + 1);
        const who = document.createElement('span');
        who.className = 'who';
        who.textContent = row.hero_name;
        const pts = document.createElement('span');
        pts.className = 'pts';
        pts.textContent = `Lv ${row.level} · ${formatTime(row.run_seconds)}`;
      li.append(rank, who, pts);
      list.append(li);
    });
  }
}

async function loadLegends() {
  try {
    const res = await fetch('/api/legends');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    renderLegends(await res.json());
  } catch {
    for (const list of [el.legends, el.legends2]) {
      if (!list) continue;
      list.innerHTML = '<li class="empty">Hall unavailable — the game still works offline</li>';
    }
  }
}

async function submitVictory() {
  if (victorySent) return;
  victorySent = true;
  const payload = {
    heroName: heroName(),
    level: game.player.level,
    runSeconds: Math.round(game.time),
    kills: game.kills,
  };
  el.victoryStatus.textContent = 'Inscribing your name…';
  el.victoryStatus.classList.remove('bad');

  // Fast path: the socket is already open, so the score is one frame away.
  if (live && live.isLive()) {
    try {
      await live.sendScore(payload);
      el.victoryStatus.textContent = 'Your name is in the Hall of Legends.';
      return; // the gateway broadcasts the new list to everyone, us included
    } catch {
      /* fall through to the REST endpoint */
    }
  }

  try {
    const res = await fetch('/api/legends', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    el.victoryStatus.textContent = 'Your name is in the Hall of Legends.';
    await loadLegends();
  } catch {
    el.victoryStatus.textContent = 'Could not reach the Hall — your victory still stands here.';
    el.victoryStatus.classList.add('bad');
  }
}

function formatTime(seconds) {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

async function confirmIdentity() {
  const initData = tgInitData();
  if (!initData) return; // outside Telegram: the device id stands
  try {
    const res = await fetch('/api/session', { method: 'POST', headers: authHeaders() });
    if (!res.ok) return;
    const body = await res.json();
    if (body.verified && body.playerId && !body.playerId.startsWith('tg:')) {
      localStorage.setItem(PLAYER_KEY, body.playerId.replace(/^dev:/, ''));
    }
  } catch {
    /* offline: keep the unverified id */
  }
}

async function restoreFromServer() {
  const local = readSave();
  const remote = await pullSave();
  if (!remote) return;

  // Both copies exist for a guest: keep whichever was written last.
  const localAt = (local && local.savedAt) || 0;
  const remoteAt = remote.savedAt || 0;
  if (local && localAt >= remoteAt) return;

  // A remote save that is newer but poorer is not an improvement: a guest who
  // earned 2000 gold must not lose it to an empty row written at boot.
  const worth = (save) => {
    const p = (save && save.player) || {};
    return (p.gold || 0) + (p.level || 1) * 100;
  };
  if (local && worth(remote) < worth(local)) return;

  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(remote));
    refreshTitle();
    toast(local ? 'Newer progress restored from the server' : 'Progress restored');
  } catch {
    /* ignore */
  }
}

function refreshTitle() {
  const save = readSave();
  const cont = document.getElementById('btnContinue');
  if (cont) {
    cont.disabled = !save;
    cont.title = save
      ? `Level ${save.player.level}, ${save.player.gold} gold`
      : 'No saved run yet';
  }
  loadLegends();
}

/* --------------------------------------------------------------- HUD/flow */

/* Abilities: greyed until the level, then a countdown while they recharge. */
function healSummary(p) {
  const bag = p.heals || {};
  return `${(bag.bandage || 0) + (bag.potion || 0) + (bag.elixir || 0)}`;
}

function updateHealButton() {
  if (!game || !game.player || !el.btnHeal) return;
  const p = game.player;
  const bag = p.heals || {};
  const cds = p.healCd || {};
  const order = ['bandage', 'potion', 'elixir'];
  const ready = order.find((id) => (bag[id] || 0) > 0 && (cds[id] || 0) <= 0);
  const hurt = p.hp < p.maxHp || (game.pet && game.pet.down <= 0 && game.pet.hp < game.pet.maxHp);
  // the button is an icon; the word lives in the title, the state on the key line
  const label = el.btnHeal.querySelector('.key') || el.btnHeal;
  let word;
  if (!ready) {
    const left = order.reduce((n, id) => n + (bag[id] || 0), 0);
    word = left ? 'Wait' : 'None';
  } else {
    word = ready === 'bandage' ? 'Bandage' : ready === 'potion' ? 'Potion' : 'Elixir';
  }
  label.textContent = word;
  el.btnHeal.title = `Heal — ${word} (Q)`;
  el.btnHeal.classList.toggle('blocked', !hurt || !ready);
}

function updateSkillButtons() {
  if (!game || !game.player) return;
  const pairs = [['skill1', 'whirl'], ['skill2', 'nova']];
  for (const [control, id] of pairs) {
    const node = CONTROLS[control];
    if (!node) continue;
    const ability = ABILITIES[id];
    const level = game.player.level || 1;
    const left = (game.player.skillCd && game.player.skillCd[id]) || 0;
    const locked = level < ability.unlock;
    node.classList.toggle('locked', locked);
    node.classList.toggle('cooling', !locked && left > 0);
    const label = node.querySelector('.key') || node;
    const state = locked
      ? `Lv${ability.unlock}`
      : left > 0
        ? `${Math.ceil(left)}s`
        : ability.name;
    label.textContent = state;
    node.title = `${ability.name} — ${state}`;
  }
}

function updateHud() {
  if (!game) return;
  const p = game.player;
  const hpPct = Math.max(0, Math.min(1, p.hp / p.maxHp));
  const xpPct = Math.max(0, Math.min(1, p.xp / p.xpNext));
  el.hpFill.style.width = `${hpPct * 100}%`;
  el.hpText.textContent = `${Math.round(p.hp)} / ${p.maxHp}`;
  el.xpFill.style.width = `${xpPct * 100}%`;
  el.lvl.textContent = String(p.level);
  el.region.textContent = game.regionName;
  el.gold.textContent = String(p.gold);
  el.potions.textContent = healSummary(p);
  el.kills.textContent = String(game.kills);

  const boss = game.monsters.find((m) => m.type === 'warden' && !m.dead);
  if (boss) {
    el.bossBar.classList.remove('hidden');
    el.bossFill.style.width = `${Math.max(0, (boss.hp / boss.maxHp) * 100)}%`;
  } else {
    el.bossBar.classList.add('hidden');
  }
  if (game.hint) {
    el.hint.textContent = game.hint;
    el.hint.classList.remove('hidden');
  } else {
    el.hint.classList.add('hidden');
  }
}

const HAPTICS = {
  levelup: 'success',
  chest: 'select',
  boss: 'heavy',
  victory: 'success',
  death: 'error',
};

function drainEvents() {
  if (!game || game.events.length === 0) return;
  for (const event of game.events.splice(0, game.events.length)) {
    if (event.type === 'kill') continue; // too noisy for a toast
    toast(event.text, event.type);
    if (HAPTICS[event.type]) telegram.haptic(HAPTICS[event.type]);
  }
}

function handlePhase() {
  if (!game) return;
  if (game.phase === 'dead' && running) {
    running = false;
    el.hint.classList.add('hidden');
    telegram.setBackVisible(false);
    showScreen('death');
  }
  if (game.phase === 'victory' && running) {
    running = false;
    el.hint.classList.add('hidden');
    telegram.setBackVisible(false);
    el.summary.innerHTML = `
      <div><b>${game.player.level}</b><span>Level</span></div>
      <div><b>${game.kills}</b><span>Slain</span></div>
      <div><b>${formatTime(game.time)}</b><span>Time</span></div>`;
    el.victoryStatus.textContent = '';
    showScreen('victory');
    submitVictory();
  }
}

/* ------------------------------------------------------------------- loop */

let firstFrameSent = false;

/* A read-only snapshot of the run, for bug reports and the headless tests.
   It changes nothing and hands out no handle to the game. */
window.zendriftState = () => ({
  build: pageBuild,
  version: VERSION,
  theme: theme.id,
  screen: Object.entries(el.screens).find(([, node]) => node && !node.classList.contains('hidden'))?.[0] || null,
  running,
  paused,
  level: game ? game.player.level : null,
  hp: game ? Math.round(game.player.hp) : null,
  maxHp: game ? game.player.maxHp : null,
  gold: game ? game.player.gold : null,
  kills: game ? game.kills : null,
  region: game ? game.regionName || null : null,
  pet: game && game.pet ? { id: game.pet.id, hp: Math.round(game.pet.hp) } : null,
  equipped: game ? { ...(game.player.equipped || {}) } : null,
  skills: game ? { ...(game.player.skillCd || {}) } : null,
  coop: coop
    ? {
        enabled: coop.enabled,
        code: coop.code,
        seed: coop.seed,
        peers: coop.peers().map((p) => ({
          name: p.name,
          x: Math.round(p.x),
          y: Math.round(p.y),
          facing: p.facing,
          anim: p.anim,
        })),
      }
    : null,
});

let fpsFrames = 0;
let fpsSince = 0;

// Google sends the player back with a word about what happened
(function readLinkResult() {
  const params = new URLSearchParams(location.search);
  if (params.get('linked') === 'google') {
    toast('Google connected — both doors open this hero');
    history.replaceState({}, '', location.pathname);
  } else if (params.get('link_error')) {
    const why = params.get('link_error');
    toast(why === 'taken'
      ? 'That Google account already belongs to another hero'
      : 'Could not connect Google — try again in a minute');
    history.replaceState({}, '', location.pathname);
  }
})();


/* ------------------------------------------------------------------ minimap ---
   Forty metres of world in a hundred-pixel circle. The hero is the centre, hostile
   monsters are red, the camp is gold. Anything beyond the rim is simply not drawn -
   a map that shows everything is a map nobody reads. */
const MM_RANGE = 40;          // metres to the rim
const mmBox = document.getElementById('minimap');
const mmCamp = document.getElementById('mmCamp');
const mmFoes = new Map();

function updateMinimap(state, running) {
  if (!mmBox) return;
  // the map belongs to the wilds, not to the lobby: a lobby is a place you stand in,
  // and a compass there marks nothing
  const inLobby = !document.getElementById('screenTitle')?.classList.contains('hidden');
  const show = !!(running && state && state.player && !inLobby);
  mmBox.classList.toggle('hidden', !show);
  if (!show) return;
  const p = state.player;
  const R = 54;               // px radius of the drawn area
  const scale = R / MM_RANGE;
  const place = (el, x, y) => {
    const dx = (x - p.x) * scale;
    const dy = (y - p.y) * scale;
    const d = Math.hypot(dx, dy);
    const k = d > R ? R / d : 1;      // clamp to the rim rather than vanish
    el.style.left = `${50 + (dx * k) / R * 50}%`;
    el.style.top = `${50 + (dy * k) / R * 50}%`;
    el.style.opacity = d > R ? '0.35' : '1';
  };

  if (mmCamp) {
    const hasCamp = typeof state.campX === 'number' && typeof state.campY === 'number';
    mmCamp.style.display = hasCamp ? 'block' : 'none';
    if (hasCamp) place(mmCamp, state.campX, state.campY);
  }

  const seen = new Set();
  for (const m of state.monsters || []) {
    if (!m || m.dead) continue;
    const dist = Math.hypot(m.x - p.x, m.y - p.y);
    if (dist > MM_RANGE) continue;
    seen.add(m.id);
    let dot = mmFoes.get(m.id);
    if (!dot) {
      dot = document.createElement('i');
      dot.className = 'mm-dot mm-foe';
      mmBox.append(dot);
      mmFoes.set(m.id, dot);
    }
    place(dot, m.x, m.y);
  }
  for (const [id, dot] of mmFoes) {
    if (!seen.has(id)) { dot.remove(); mmFoes.delete(id); }
  }
}

function frame(now) {
  // frames per second, measured - not a guess from the target rate
  fpsFrames += 1;
  if (!fpsSince) fpsSince = now;
  if (now - fpsSince >= 500) {
    const el = document.getElementById('fps');
    if (el) el.textContent = `${Math.round((fpsFrames * 1000) / (now - fpsSince))} fps`;
    fpsFrames = 0;
    fpsSince = now;
  }

  // a slow frame must not slow the hero: 100 ms is still small enough that a step
  // cannot jump a wall, and large enough that a 10 FPS phone walks at full pace
  const dt = last ? Math.min((now - last) / 1000, 0.1) : 0;
  last = now;
  if (!firstFrameSent) {
    firstFrameSent = true;
    telemetry.firstFrame(performance.now());
  }

  if (game && running && !paused) {
    const kb = keyboardVector();
    const mx = stick.active && Math.hypot(stick.x, stick.y) > 0.06 ? stick.x : kb.x;
    const my = stick.active && Math.hypot(stick.x, stick.y) > 0.15 ? stick.y : kb.y;

    if (pressed.skill) telegram.haptic('medium');
    if (pressed.attack) telegram.haptic('light');
    step(game, dt, {
      mx,
      my,
      attack: pressed.attack,
      dodge: pressed.dodge,
      interact: pressed.interact,
      heal: pressed.heal,
      skill: pressed.skill,
    });
    Object.assign(pressed, { attack: false, dodge: false, interact: false, heal: false, skill: null });

    // the sleep screen: shown while the camp is counting down to morning
    const sleepBox = document.getElementById('sleepScreen');
    if (sleepBox) {
      // only while a run is actually playing: a stale sleeping value left the card
      // over the screen with the hero awake underneath it
      const asleep = !!(game && game.sleeping > 0 && running && game.phase === 'playing');
      sleepBox.classList.toggle('hidden', !asleep);
      const bar = document.getElementById('sleepBar');
      if (asleep && bar) bar.style.width = `${Math.min(100, (game.sleeping / 3) * 100)}%`;
      else if (bar) bar.style.width = '0%';
    }

    // the Open button exists only while a chest is within reach
    const openBtn = document.getElementById('btnInteract');
    if (openBtn) openBtn.classList.toggle('hidden', !chestInReach(game));

    updateMinimap(game, running);
    drainEvents();
    handlePhase();

    // camera: ease toward the hero, then clamp to the world edges
    const { W, H } = renderer.size;
    const worldW = game.world.w * 32;
    const worldH = game.world.h * 32;
    const targetX = worldW > W ? Math.max(0, Math.min(worldW - W, game.player.x - W / 2)) : (worldW - W) / 2;
    const targetY = worldH > H ? Math.max(0, Math.min(worldH - H, game.player.y - H / 2)) : (worldH - H) / 2;
    const ease = Math.min(1, dt * 9);
    camera.x += (targetX - camera.x) * ease;
    camera.y += (targetY - camera.y) * ease;

    saveTimer += dt;
    if (saveTimer > 15) {
      saveTimer = 0;
      writeSave();
    }

    // Ten moves a second, and only while in a room.
    if (coop.code) {
      const moving = Math.abs(mx) + Math.abs(my) > 0.05;
      const anim = game.player.atkTimer > 0 ? 'attack' : moving ? 'walk' : 'idle';
      coop.move(game.player.x, game.player.y, game.player.facing.x < 0 ? 'left' : 'right', anim);
    }
  }

  if (game) {
    if (view3d && renderer3d) {
      // the 3D view draws friends itself: names, figures and all
      const friends = coop && coop.code
        ? coop.peers().map((peer) => ({
            ...peerPosition(peer, now),
            name: peer.name,
            anim: peer.anim,
          }))
        : [];
      // the lobby is a place of its own: the 3D view builds the street there
      const inLobby = !document.getElementById('screenTitle')?.classList.contains('hidden');
      renderer3d.draw(game, camera, now, friends, inLobby);
    }
    drawPeers(now);
    if (running) {
      updateHud();
      updateSkillButtons();
      updateHealButton();
    }
  }

  requestAnimationFrame(frame);

/* The app shell is cached so a second visit opens instantly, and the phone can add
   ZenDrift to its home screen and run it full screen like an installed app. */
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => { /* private mode, or no https */ });
  });
}
}

/* ---------------------------------------------------------------- buttons */

/* START carries on: a saved run is resumed, and only a finished one starts
   fresh. (The victory screen's "Wander again" clears the save.) */
document.getElementById('btnNew').addEventListener('click', () => {
  const save = readSave();
  startGame(save && save.player ? save : null);
});
document.getElementById('btnContinue')?.addEventListener('click', () => {
  const save = readSave();
  if (save) startGame(save);
});
document.getElementById('btnResume').addEventListener('click', () => togglePause(false));
document.getElementById('btnSave').addEventListener('click', () => {
  writeSave();
  toast('Game saved', 'chest');
});
document.getElementById('btnQuit').addEventListener('click', () => {
  writeSave();
  backToTitle();
});
/** Tell a friend about the run: the card is the browser's share sheet. */
/* A card to send, not just a line of text: on a phone the share sheet shows
   every app that accepts an image - WhatsApp, Telegram, Instagram, Mail - and a
   picture travels further than a sentence. */
async function shareCard() {
  const level = game ? game.player.level : 1;
  const kills = game ? game.kills : 0;
  const gold = game ? game.player.gold : 0;
  const canvas = document.createElement('canvas');
  canvas.width = 1080;
  canvas.height = 1080;
  const ctx = canvas.getContext('2d');

  const sky = ctx.createRadialGradient(540, 320, 80, 540, 320, 760);
  sky.addColorStop(0, '#16263f');
  sky.addColorStop(1, '#05080e');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 1080, 1080);

  // the mark
  try {
    const logo = new Image();
    logo.crossOrigin = 'anonymous';
    logo.src = '/logo.svg';
    await new Promise((res, rej) => { logo.onload = res; logo.onerror = rej; });
    ctx.drawImage(logo, 440, 130, 200, 200);
  } catch { /* the card still works without it */ }

  ctx.textAlign = 'center';
  ctx.fillStyle = '#f2f6ff';
  ctx.font = '700 84px system-ui, sans-serif';
  ctx.fillText('ZenDrift', 540, 420);

  ctx.fillStyle = '#ffb27a';
  ctx.font = '600 46px system-ui, sans-serif';
  ctx.fillText(`Level ${level}`, 540, 500);

  ctx.fillStyle = '#cdd8ea';
  ctx.font = '400 40px system-ui, sans-serif';
  ctx.fillText(`${kills} beasts slain · ${gold} gold`, 540, 570);

  ctx.fillStyle = '#8d9bb0';
  ctx.font = '400 34px system-ui, sans-serif';
  ctx.fillText('Free to play · no download · no sign-up', 540, 660);
  ctx.fillText('zendrift.quarry.dpdns.org', 540, 710);

  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), 'image/png'));
}

async function shareRun() {
  const level = game ? game.player.level : 1;
  const kills = game ? game.kills : 0;
  const gold = game ? game.player.gold : 0;
  const text = `I reached level ${level} in ZenDrift with ${kills} beasts slain and ${gold} gold.`;
  const url = 'https://zendrift.quarry.dpdns.org/';

  // inside Telegram, share into a chat - that is the app everyone is already in
  if (telegram.user()) {
    const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`;
    try {
      if (window.Telegram?.WebApp?.openTelegramLink) window.Telegram.WebApp.openTelegramLink(shareUrl);
      else window.open(shareUrl, '_blank', 'noopener');
      return;
    } catch { /* fall through to the browser sheet */ }
  }

  try {
    const blob = await shareCard();
    const file = blob ? new File([blob], 'zendrift.png', { type: 'image/png' }) : null;

    // the widest door first: an image opens every app that takes one
    if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: 'ZenDrift', text: `${text} ${url}` });
      return;
    }
    if (navigator.share) {
      await navigator.share({ title: 'ZenDrift', text, url });
      return;
    }
  } catch (err) {
    if (err && err.name === 'AbortError') return;   // the player closed the sheet
  }

  // no share sheet at all: put the link on the clipboard and say so
  try {
    await navigator.clipboard.writeText(`${text} ${url}`);
    toast('Link copied - paste it anywhere', 'chest');
  } catch {
    window.open(`https://x.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`, '_blank', 'noopener');
  }
}

document.getElementById('btnShareWin')?.addEventListener('click', shareRun);
document.getElementById('btnShareDeath')?.addEventListener('click', shareRun);

document.getElementById('btnRevive').addEventListener('click', () => {
  // A fallen run ends here: the player returns to the lobby, not to camp.
  if (game) writeSave();
  running = false;
  paused = false;
  showScreen('title');
  paintLobby();
  toast('Back in the lobby', 'chest');
});
document.getElementById('btnAgain').addEventListener('click', () => {
  // A fresh run means a fresh hero: the backup copy must go too, or a reload
  // brings the old one back from the spare.
  localStorage.removeItem(SAVE_KEY);
  localStorage.removeItem(SAVE_BACKUP);
  startGame(null);
});
document.getElementById('btnTitle').addEventListener('click', () => backToTitle());

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    writeSave(); // leaving the tab must not cost the run
    if (running && !paused) togglePause(true);
  }
});

window.addEventListener('pagehide', writeSave);

function refreshLayout() {
  renderer.resize();
  renderer3d?.resize();
  if (!customLayout) layout = defaultLayout();
  clampLayout();
  applyLayout();
}

window.addEventListener('resize', refreshLayout);
window.addEventListener('orientationchange', () => setTimeout(refreshLayout, 120));
window.visualViewport?.addEventListener('resize', refreshLayout);

// Telegram opens the webview before its chrome settles, so measure again once
// the keyboard-free viewport is real. Without this the controls are placed for
// a 980px layout viewport and the browser zooms the whole page out to fit.
setTimeout(refreshLayout, 60);
setTimeout(refreshLayout, 400);
setTimeout(refreshLayout, 1200);

/* -------------------------------------------------------------------- boot */

renderer.resize();
initLayout();
bootRenderer3d();
attachPinch();
stampBuild();
startLive();
confirmIdentity().then(restoreFromServer);
telegram.init({
  onBack: () => {
    if (running) togglePause();
    else if (paused) togglePause(false);
  },
  onResize: () => refreshLayout(),
});
telegram.setBackVisible(false);
/* On a short screen the form scrolls, so the field being typed in is kept in
   view instead of hiding behind the keyboard. */
function keepFieldInView() {
  document.addEventListener('focusin', (event) => {
    const field = event.target;
    if (!field.matches('input, textarea, select')) return;
    setTimeout(() => field.scrollIntoView({ block: 'center', behavior: 'smooth' }), 120);
  });
}

keepFieldInView();
hideTelegramDoor();
mountTelegramWidget();
mountGoogleDoor();
showChannel();
tapAnywhereClosesCards();
document.getElementById('btnBetaYes')?.addEventListener('click', () => closeBetaInvite(true));
document.getElementById('btnBetaNo')?.addEventListener('click', () => closeBetaInvite(false));
goFullscreenOnRotate();
adoptGoogleSession();
runSplash();
bootAccount();
checkBuild();

// Open the realtime channel: config comes from the Python backend, and the
// client falls back to a same-origin /ws when the deployment proxies it.
async function startLive() {
  let wsUrl = '';
  let realtime = true;
  try {
    const res = await fetch('/api/config', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const cfg = await res.json();
    wsUrl = cfg.wsUrl || '';
    realtime = cfg.realtime !== false;
  } catch {
    // No config means we cannot know where the socket is; stay on REST rather
    // than hammering a same-origin /ws that may not exist.
    realtime = false;
  }

  // Serverless deployments have no socket: go straight to REST, quietly.
  if (!realtime) {
    el.live.classList.add('off');
    el.live.title = 'Realtime: not available on this host — scores save over HTTPS';
    return;
  }

  if (!wsUrl) {
    const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
    wsUrl = `${scheme}://${window.location.host}/ws`;
  }

  live = createLive({
    url: wsUrl,
    onStatus: (state) => {
      el.live.classList.toggle('on', state === 'live');
      el.live.title = state === 'live' ? 'Realtime: connected' : 'Realtime: offline';
    },
    onLeaderboard: (rows) => renderLegends(rows),
    onError: () => {},
  });
  live.connect();

  // The same socket carries rooms: two to four heroes, ten moves a second.
  coop = createCoop({
    url: wsUrl,
    name: heroName(),
    onRoom: () => {
      paintGearRail();
      updateCoopHud();
    },
    onPeers: () => updateCoopHud(),
    onNotice: (text) => {
      coopNotice = text;
      toast(text);
      paintGearRail();
      updateCoopHud();
      const panel = document.getElementById('modalBody');
      if (panel && document.getElementById('coopStatus')) {
        document.getElementById('coopStatus').textContent = text;
      }
    },
    onError: (text) => {
      coopNotice = text;
      toast(text, 'death');
    },
  });
  coop.setName(heroName());
}

/** The little HUD line that says which room you are in, and with whom. */
function updateCoopHud() {
  if (!el.coopHud) return;
  const on = !!(coop && coop.code);
  el.coopHud.classList.toggle('hidden', !on || !running);
  if (!on) return;
  if (el.coopRoom) el.coopRoom.textContent = `Room ${coop.code}`;
  const others = coop.peers().map((p) => p.name).filter(Boolean);
  if (el.coopPeers) {
    el.coopPeers.textContent = others.length ? others.join(' · ') : 'waiting for friends';
  }
}

/**
 * Friends are drawn by the 3D renderer now: it is handed the peer list and places a
 * figure and a name sprite for each. This used to paint them onto the 2D canvas,
 * which no longer exists - getContext('2d') on the WebGL canvas returns null.
 */
function drawPeers() { /* handled inside render3d.draw(..., peerList) */ }

// If this page is an older build than the one the server is serving, say so
// instead of letting the player wonder why nothing matches.
async function checkBuild() {
  return;   // Kiran never wants a reload banner on screen
  try {
    const res = await fetch('/api/version', { cache: 'no-store' });
    if (!res.ok) return; // an old build has no /api/version at all
    const data = await res.json();
    const server = String(data.version || '').replace(/^v/, '');
    const page = VERSION.replace(/^v/, '');
    if (server && server !== page) el.updateBanner?.classList.remove('hidden');
  } catch {
    /* offline: nothing to say */
  }
}

el.updateReload?.addEventListener('click', () => {
  // The query string is a cache-buster for proxies that ignore no-store.
  window.location.replace(`${window.location.pathname}?v=${Date.now()}`);
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) checkBuild();
});

// A quiet world behind the title screen. It is scenery, not a run: demoWorld
// keeps it out of the save file.
game = createGame({ seed: 5150 });
demoWorld = true;
camera.x = game.player.x - renderer.size.W / 2;
camera.y = game.player.y - renderer.size.H / 2;

requestAnimationFrame(frame);

// Test hook: lets an automated browser check read state and drive the game
// without touching gameplay code.
window.__zendrift = {
  telegram,
  get live() {
    return live;
  },
  get state() {
    return game;
  },
  get running() {
    return running;
  },
  get paused() {
    return paused;
  },
  // ---- the watcher's ear -------------------------------------------------
  // A player who hits a wall can say so from the lobby, and it lands in a table a
  // person can read. Deliberately small: one kind, one box, one button.
  report: {
    open() {
      const veil = document.getElementById('reportVeil');
      if (!veil) return;
      veil.hidden = false;
      document.getElementById('reportStatus').textContent = '';
      document.getElementById('reportText').focus();
    },
    close() {
      const veil = document.getElementById('reportVeil');
      if (veil) veil.hidden = true;
    },
    async send() {
      const kind = document.getElementById('reportKind').value;
      const message = document.getElementById('reportText').value.trim();
      const contact = document.getElementById('reportContact').value.trim();
      const status = document.getElementById('reportStatus');
      const button = document.getElementById('reportSend');
      if (message.length < 10) {
        status.style.color = '#f0a2a2';
        status.textContent = 'A sentence or two, please — at least ten characters.';
        return;
      }
      button.disabled = true;
      status.style.color = '#8b9ab2';
      status.textContent = 'Sending…';
      try {
        const response = await fetch('/api/report', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            kind,
            message,
            where: location.pathname + location.search,
            contact: contact || undefined,
          }),
        });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
        status.style.color = '#7fd6a1';
        status.textContent = `The watcher has it — report #${body.id}.`;
        document.getElementById('reportText').value = '';
        document.getElementById('reportContact').value = '';
        setTimeout(() => { document.getElementById('reportVeil').hidden = true; }, 1800);
      } catch (error) {
        status.style.color = '#f0a2a2';
        status.textContent = `Could not send: ${error.message}`;
      } finally {
        button.disabled = false;
      }
    },
  },

  start: startGame,
  revive: () => document.getElementById('btnRevive').click(),
  pause: togglePause,
};

// the report card's buttons, wired once
{
  const door = document.getElementById('reportDoor');
  if (door) {
    door.addEventListener('click', (event) => {
      event.preventDefault();
      window.__zendrift.report.open();
    });
  }
  const cancel = document.getElementById('reportCancel');
  if (cancel) cancel.addEventListener('click', () => window.__zendrift.report.close());
  const send = document.getElementById('reportSend');
  if (send) send.addEventListener('click', () => window.__zendrift.report.send());
  const veil = document.getElementById('reportVeil');
  if (veil) {
    veil.addEventListener('click', (event) => {
      if (event.target === veil) window.__zendrift.report.close();
    });
  }
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') window.__zendrift.report.close();
  });
}
