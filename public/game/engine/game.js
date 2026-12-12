// Zen Drift — game rules: the hero, real-time combat, monster AI, loot,
// levelling, the boss and save/load.
//
// No DOM access in this file. The browser renderer and the Node tests both
// drive the same `step()` function, so what the tests prove is what the player
// actually gets.

import { HEALS, HEAL_ORDER, makePet, petById, pickHeal } from './pet.js';

import {
  LOOT_TABLE,
  MONSTER_DROPS,
  STARTER,
  bagBonus,
  equip as equipItem,
  equippedItem,
  grantItem,
  itemById,
  migrateEquipped,
  outfitBonus,
  weaponBonus,
} from './items.js';

import {
  MAP_W,
  MAP_H,
  generateWorld,
  moveCircle,
  circleBlocked,
  findOpenSpot,
  regionAt,
  TILE,
  T,
} from './world.js';

/** True between 19:00 and 05:00 - the hours when the wilds bite harder. */
/** The clock the world runs on: real time, plus however many nights were slept. */
export function stateNow(state) {
  const offset = (state && state.clockOffset) || 0;
  return new Date(Date.now() + offset);
}

export function nightNow(date = new Date()) {
  const hour = date.getHours();
  return hour >= 19 || hour < 5;
}

export const ABILITIES = {
  whirl: {
    id: 'whirl',
    name: 'Whirl',
    key: '1',
    unlock: 2,
    cooldown: 8,
    radius: 74,
    mult: 0.6,
    desc: 'Spin, and everything around you is cut. Your companion answers the call and bites harder for a while.',
  },
  nova: {
    id: 'nova',
    name: 'Nova',
    key: '2',
    unlock: 5,
    cooldown: 18,
    radius: 98,
    mult: 1.2,
    desc: 'Embers burst outward and shove the pack back.',
  },
};

export const PLAYER = {
  r: 12,
  speed: 170,
  maxHp: 100,
  atk: 13,
  attackRange: 54,
  attackArc: Math.PI * 0.8,
  attackCooldown: 0.36,
  attackActive: 0.15,
  dodgeSpeed: 470,
  dodgeTime: 0.17,
  dodgeCooldown: 0.62,
  invulnTime: 0.65,
  potionHeal: 45,
  pickupRange: 30,
  interactRange: 52,
};

export const MONSTERS = {
  slime: { name: 'Mire Slime', hp: 34, dmg: 8, speed: 54, r: 14, xp: 14, gold: 4, aggro: 220, cooldown: 1.1 },
  wolf: { name: 'Grey Wolf', hp: 46, dmg: 11, speed: 118, r: 14, xp: 22, gold: 6, aggro: 320, cooldown: 1.0 },
  skeleton: { name: 'Bone Archer', hp: 38, dmg: 9, speed: 74, r: 13, xp: 26, gold: 8, aggro: 380, cooldown: 1.9, ranged: true },
  golem: { name: 'Stone Golem', hp: 130, dmg: 18, speed: 56, r: 20, xp: 48, gold: 14, aggro: 270, cooldown: 2.2, heavy: true },
  wraith: { name: 'Marsh Wraith', hp: 58, dmg: 12, speed: 92, r: 15, xp: 32, gold: 9, aggro: 340, cooldown: 1.3 },
  warden: { name: 'Ember Warden', hp: 520, dmg: 20, speed: 82, r: 30, xp: 400, gold: 150, aggro: 620, cooldown: 1.6, boss: true },
};

export const BOSS_LEVEL_GATE = 4;

const TAU = Math.PI * 2;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export function xpForLevel(level) {
  return 40 + (level - 1) * 38;
}

/* --------------------------------------------------------------- creation */

export function createGame({ seed = 1, save = null, gender = 'm', petId = 'fox' } = {}) {
  const world = generateWorld(seed);
  const spawnPoint = pickSpawn(world, seed);
  const state = {
    seed,
    world,
    time: 0,
    phase: 'playing', // playing | dead | victory
    player: null,
    monsters: [],
    wildlife: [],
    projectiles: [],
    drops: [],
    floats: [],
    events: [],
    kills: 0,
    killLog: {},
    bossDefeated: false,
    bossActive: false,
    gateOpen: false,
    hint: '',
    regionName: regionAt(
      Math.floor(world.start.x / TILE),
      Math.floor(world.start.y / TILE),
    ).name,
    nextId: 1,
  };

  state.campX = spawnPoint.x;
  state.campY = spawnPoint.y;

  /* The camp is a clearing in the grassland. Filtering spawn candidates for pure
     grass found nowhere on this map - every seed fell back to the default start,
     which sits where the desert, the lake and the plains meet. So the clearing is
     painted instead: everything within nine tiles of the camp becomes grass. A camp
     with sand on one side and water on the other is not a camp, it is a border. */
  {
    const ctx = Math.floor(spawnPoint.x / TILE);
    const cty = Math.floor(spawnPoint.y / TILE);
    const R = 9;
    for (let oy = -R; oy <= R; oy += 1) {
      for (let ox = -R; ox <= R; ox += 1) {
        if (ox * ox + oy * oy > R * R) continue;          // a disc, not a square
        const tx = ctx + ox;
        const ty = cty + oy;
        if (tx < 1 || ty < 1 || tx >= MAP_W - 1 || ty >= MAP_H - 1) continue;
        world.tiles[ty * MAP_W + tx] = T.GRASS;
      }
    }
  }

  state.wildlife = (world.wildlife || []).map((w) => ({
    ...w,
    r: 8,
    fleeing: 0,
    vx: 0,
    vy: 0,
  }));

  state.player = {
    gender: gender === 'f' ? 'f' : 'm',
    inventory: [STARTER.weapon, STARTER.bag, STARTER.shirt, STARTER.pants],
    equipped: { ...STARTER },
    x: spawnPoint.x,
    y: spawnPoint.y,
    r: PLAYER.r,
    hp: PLAYER.maxHp,
    maxHp: PLAYER.maxHp,
    level: 1,
    xp: 0,
    xpNext: xpForLevel(1),
    atk: PLAYER.atk,
    gold: 0,
    potions: 1,
    heals: { bandage: 3, potion: 2, elixir: 1 },
    healCd: { bandage: 0, potion: 0, elixir: 0 },
    facing: { x: 0, y: 1 },
    attackAngle: Math.PI / 2,
    atkTimer: 0,
    atkCd: 0,
    swingId: 0,
    dodgeTimer: 0,
    dodgeCd: 0,
    dodgeDir: { x: 0, y: 1 },
    invuln: 0,
    skillCd: { whirl: 0, nova: 0 },
    hurtFlash: 0,
    walkPhase: 0,
    alive: true,
  };

  for (const spawn of world.spawns) spawnMonster(state, spawn);

  // nothing may be waiting on the doorstep
  for (const monster of state.monsters) {
    const away = Math.hypot(monster.x - state.player.x, monster.y - state.player.y);
    if (away < 190) {
      const angle = Math.random() * Math.PI * 2;
      const spot = findOpenSpot(world, state.player.x + Math.cos(angle) * 260, state.player.y + Math.sin(angle) * 260, monster.r + 2);
      if (spot) {
        monster.x = spot.x;
        monster.y = spot.y;
        monster.homeX = spot.x;
        monster.homeY = spot.y;
      }
    }
  }

  if (save) applySave(state, save);

  // the companion arrives beside wherever the hero actually is
  const petSpot = findOpenSpot(world, state.player.x - 34, state.player.y + 6, 12)
    || { x: state.player.x - 34, y: state.player.y + 6 };
  state.pet = makePet(save?.petId || petId, petSpot.x, petSpot.y);
  return state;
}

/** Somewhere open to wake up, never the same place twice. */
function pickSpawn(world, seed = 1) {
  const arena = world.arena;
  let state = (seed * 2654435761) % 4294967296 || 1;
  const next = () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const x = 4 + next() * (MAP_W - 8);
    const y = 4 + next() * (MAP_H - 8);
    if (Math.hypot(x - arena.cx, y - arena.cy) < arena.r + 8) continue;
    const spot = findOpenSpot(world, x * TILE, y * TILE, 14);
    if (!spot || !spot.x || !spot.y) continue;


    // a spawn with room around it: the hero must be able to walk out of it, and
    // an arrow from a few tiles away must have a clear line to arrive
    let open = 0;
    for (let i = 0; i < 8; i += 1) {
      const angle = (i / 8) * Math.PI * 2;
      for (const reach of [120, 240]) {
        const px = spot.x + Math.cos(angle) * reach;
        const py = spot.y + Math.sin(angle) * reach;
        if (!circleBlocked(world, px, py, 12)) open += 1;
      }
    }
    if (open >= 14) return spot;       // 16 samples: a clearing, not a corridor
  }
  return { x: world.start.x, y: world.start.y };
}

function spawnMonster(state, spawn) {
  const def = MONSTERS[spawn.type];
  if (!def) return null;
  const spot = findOpenSpot(state.world, spawn.x, spawn.y, def.r + 2);
  const monster = {
    id: state.nextId++,
    type: spawn.type,
    name: def.name,
    x: spot.x,
    y: spot.y,
    homeX: spawn.x,
    homeY: spawn.y,
    r: def.r,
    hp: def.hp,
    maxHp: def.hp,
    dmg: def.dmg,
    speed: def.speed,
    xp: def.xp,
    gold: def.gold,
    aggro: def.aggro,
    cooldown: def.cooldown,
    ai: 'idle',
    timer: Math.random() * 1.5,
    atkCd: 0,
    flash: 0,
    facing: 1,
    phase: 1,
    invuln: 0,
    skillCd: { whirl: 0, nova: 0 },
    spawn,
    dead: false,
  };
  spawn.monsterId = monster.id;
  spawn.timer = 0;
  state.monsters.push(monster);
  return monster;
}

/* ----------------------------------------------------------------- events */

function addEvent(state, type, text) {
  state.events.push({ type, text });
  if (state.events.length > 12) state.events.shift();
}

function addFloat(state, x, y, text, color = '#fff', size = 14) {
  state.floats.push({ x, y, text, color, size, t: 0, life: 0.85 });
  if (state.floats.length > 60) state.floats.shift();
}

/* ----------------------------------------------------------------- combat */

function damageMonster(state, monster, amount, fromX, fromY) {
  if (monster.dead || monster.invuln > 0) return;
  monster.hp -= amount;
  monster.flash = 0.16;
  addFloat(state, monster.x, monster.y - monster.r - 4, String(Math.round(amount)), '#ffe9a8', 15);

  // knockback away from the hit
  const dx = monster.x - fromX;
  const dy = monster.y - fromY;
  const len = Math.hypot(dx, dy) || 1;
  const push = monster.type === 'warden' ? 4 : 16;
  moveCircle(state.world, monster, (dx / len) * push, (dy / len) * push);

  if (monster.hp <= 0) killMonster(state, monster);
}

function killMonster(state, monster) {
  if (monster.dead) return;
  monster.dead = true;
  monster.hp = 0;
  state.kills += 1;
  state.killLog[monster.type] = (state.killLog[monster.type] || 0) + 1;

  const player = state.player;
  gainXp(state, monster.xp);
  state.drops.push({ x: monster.x, y: monster.y, type: 'gold', amount: monster.gold, t: 0, vx: (Math.random() - 0.5) * 40, vy: (Math.random() - 0.5) * 40 });
  // A lucky kill can hand over a blade or a coat the hero does not have yet.
  if (monster.type !== 'warden' && Math.random() < 0.12) {
    const missing = MONSTER_DROPS.filter((id) => !(state.player.inventory || []).includes(id));
    if (missing.length) {
      const id = missing[Math.floor(Math.random() * missing.length)];
      state.drops.push({
        x: monster.x - 10,
        y: monster.y,
        type: 'item',
        itemId: id,
        t: 0,
        vx: (Math.random() - 0.5) * 40,
        vy: (Math.random() - 0.5) * 40,
      });
    }
  }

  if (monster.type !== 'warden' && Math.random() < 0.24) {
    state.drops.push({ x: monster.x + 10, y: monster.y, type: 'potion', amount: 1, t: 0, vx: (Math.random() - 0.5) * 40, vy: (Math.random() - 0.5) * 40 });
  }

  if (monster.spawn) monster.spawn.timer = 26;
  if (monster.type === 'warden') {
    state.bossDefeated = true;
    state.bossActive = false;
    state.phase = 'victory';
    addEvent(state, 'victory', 'The Ember Warden falls. The wilds are free.');
  } else {
    addEvent(state, 'kill', `${monster.name} slain`);
  }
  if (state.player.hp > 0) {
    addFloat(state, monster.x, monster.y - 22, `+${monster.xp} xp`, '#9fe8ff', 12);
  }
}

function gainXp(state, amount) {
  const p = state.player;
  p.xp += amount;
  while (p.xp >= p.xpNext) {
    p.xp -= p.xpNext;
    p.level += 1;
    p.xpNext = xpForLevel(p.level);
    p.maxHp += 20;
    p.atk += 2;
    p.hp = Math.min(p.maxHp, p.hp + 30);
    addEvent(state, 'levelup', `Level ${p.level} — max HP and attack up`);
    addFloat(state, p.x, p.y - 30, 'LEVEL UP', '#ffe066', 16);
  }
}

function damagePlayer(state, amount, fromX, fromY) {
  if (nightNow(stateNow(state)) && !state.rested) amount *= 1.35;
  const p = state.player;
  if (!p.alive || p.invuln > 0 || p.dodgeTimer > 0) return;
  p.hp -= amount;
  p.invuln = PLAYER.invulnTime;
  p.hurtFlash = 0.3;
  addFloat(state, p.x, p.y - 26, `-${Math.round(amount)}`, '#ff9a9a', 15);

  const dx = p.x - fromX;
  const dy = p.y - fromY;
  const len = Math.hypot(dx, dy) || 1;
  moveCircle(state.world, p, (dx / len) * 14, (dy / len) * 14);

  if (p.hp <= 0) {
    p.hp = 0;
    p.alive = false;
    state.phase = 'dead';
    addEvent(state, 'death', 'You fell. The wilds keep your gold.');
  }
}

/* -------------------------------------------------------------- player act */

function playerAttack(state) {
  const p = state.player;
  if (p.atkCd > 0) return;

  const weapon = equippedItem(state, 'weapon');
  const angle = Math.atan2(p.facing.y, p.facing.x);

  // A gun fires bullets; a blade swings an arc.
  if (weapon && weapon.kind === 'gun') {
    p.atkCd = weapon.cd || PLAYER.attackCooldown;
    p.atkTimer = 0.08;
    p.swingId += 1;
    p.attackAngle = angle;

    const pellets = weapon.pellets || 1;
    for (let i = 0; i < pellets; i += 1) {
      const spread = (Math.random() - 0.5) * (weapon.spread || 0.03) * 2;
      const a = angle + spread;
      state.projectiles.push({
        x: p.x + Math.cos(a) * 12,
        y: p.y + Math.sin(a) * 12,
        vx: Math.cos(a) * (weapon.speed || 520),
        vy: Math.sin(a) * (weapon.speed || 520),
        r: 4,
        dmg: p.atk + (weapon.atk || 0) + Math.random() * 2,
        life: 1.1,
        kind: 'bullet',
        friendly: true,
        pierce: weapon.pierce || 0,
        hit: [],
      });
    }
    return;
  }

  p.atkCd = PLAYER.attackCooldown;
  p.atkTimer = PLAYER.attackActive;
  p.swingId += 1;
  p.attackAngle = angle;

  for (const monster of state.monsters) {
    if (monster.dead) continue;
    const d = dist(p, monster);
    if (d > PLAYER.attackRange + monster.r) continue;
    const angle = Math.atan2(monster.y - p.y, monster.x - p.x);
    let delta = angle - p.attackAngle;
    while (delta > Math.PI) delta -= TAU;
    while (delta < -Math.PI) delta += TAU;
    if (Math.abs(delta) > PLAYER.attackArc / 2) continue;
    damageMonster(state, monster, p.atk + weaponBonus(state) + bagBonus(state) * 0.5 + Math.random() * 3, p.x, p.y);
  }
}

/** Can this ability be used right now? */
export function abilityReady(state, id) {
  const ability = ABILITIES[id];
  const p = state.player;
  if (!ability) return { ok: false, reason: 'No such ability' };
  if (p.level < ability.unlock) return { ok: false, reason: `Unlocks at level ${ability.unlock}` };
  const left = (p.skillCd && p.skillCd[id]) || 0;
  if (left > 0) return { ok: false, reason: `Ready in ${Math.ceil(left)}s` };
  return { ok: true, reason: '' };
}

/** Fire an ability: everything inside its radius takes the hit. */
/** Send the hero home to camp. Returns what happened, so the UI can say it. */
/** Sleep through the night: monsters hit normally again until the next dusk. */
export function sleepTillDawn(state) {
  if (!nightNow(stateNow(state))) return { ok: false, reason: 'It is not night yet' };
  if (state.rested) return { ok: false, reason: 'Already rested tonight' };
  state.rested = true;
  // the night is a clock, not a wall: sleeping moves the world's own clock to 06:00
  // so the sun actually comes up, whatever the hour is outside
  const now = stateNow(state);
  const morning = new Date(now);
  morning.setHours(6, 0, 0, 0);
  if (morning <= now) morning.setDate(morning.getDate() + 1);
  state.clockOffset = (state.clockOffset || 0) + (morning - now);
  const p = state.player;
  p.hp = p.maxHp;
  addEvent(state, 'sleep', 'You sleep until dawn. The wilds calm.');
  return { ok: true, reason: 'You sleep until dawn' };
}

export function recallToCamp(state) {
  const p = state.player;
  if (state.recallCd > 0) {
    return { ok: false, reason: `Recall ready in ${Math.ceil(state.recallCd)}s` };
  }
  if (!state.campX && !state.campY) return { ok: false, reason: 'No camp yet' };
  p.x = state.campX;
  p.y = state.campY;
  p.hp = Math.min(p.maxHp, p.hp + Math.round(p.maxHp * 0.15));
  state.recallCd = 45;
  addEvent(state, 'recall', 'Back at camp.');
  return { ok: true, reason: 'Back at camp' };
}

export function castSkill(state, id) {
  const check = abilityReady(state, id);
  if (!check.ok) return check;
  const ability = ABILITIES[id];
  const p = state.player;
  p.skillCd = p.skillCd || { whirl: 0, nova: 0 };
  p.skillCd[id] = ability.cooldown;

  const power = (p.atk + weaponBonus(state) + bagBonus(state) * 0.5) * ability.mult;
  let hits = 0;

  if (id === 'whirl' && state.pet) {
    // the whirl is a call: the companion comes, and bites harder for a while
    const side = p.facing.x >= 0 ? 1 : -1;
    state.pet.x = p.x + side * 26;
    state.pet.y = p.y + 6;
    state.pet.whistleBoost = 6;          // seconds of extra bite
    addFloat(state, p.x, p.y - 40, 'Whirl!', '#9fe8ff', 14);
  }
  for (const monster of state.monsters) {
    if (monster.dead) continue;
    if (Math.hypot(monster.x - p.x, monster.y - p.y) > ability.radius + monster.r) continue;
    damageMonster(state, monster, power + Math.random() * 3, p.x, p.y);
    hits += 1;
  }

  state.floats.push({
    x: p.x,
    y: p.y - 26,
    text: ability.name,
    color: id === 'nova' ? '#ffb36b' : '#8fd0ff',
    t: 0,
    life: 0.9,
    size: 16,
  });
  addEvent(state, 'skill', `${ability.name} — ${hits} hit${hits === 1 ? '' : 's'}`);
  return { ok: true, hits };
}

/**
 * Use the best heal that is ready. The hero is healed first; if the hero is
 * whole, the companion gets it instead.
 */
export function useHeal(state) {
  const p = state.player;
  const id = pickHeal(state);
  if (!id) {
    if ((p.heals?.potion || 0) + (p.heals?.bandage || 0) + (p.heals?.elixir || 0) === 0) {
      addEvent(state, 'info', 'No heals left');
      return { ok: false, reason: 'empty' };
    }
    return { ok: false, reason: 'cooldown' };
  }
  const heal = HEALS[id];
  p.heals[id] -= 1;
  p.healCd[id] = heal.cooldown;

  const pet = state.pet;
  if (p.hp < p.maxHp) {
    const before = p.hp;
    p.hp = Math.min(p.maxHp, p.hp + heal.heal);
    addFloat(state, p.x, p.y - 30, `+${Math.round(p.hp - before)}`, '#8dffb0', 14);
  } else if (pet && pet.down <= 0) {
    pet.hp = Math.min(pet.maxHp, pet.hp + heal.heal);
    addFloat(state, pet.x, pet.y - 22, `+${heal.heal}`, '#8dffb0', 13);
  }
  addEvent(state, 'heal', `${heal.name} used`);
  return { ok: true, id };
}

/** Follow, bite, come back, revive. */
function updatePet(state, dt) {
  const pet = state.pet;
  if (!pet) return;
  const p = state.player;

  if (pet.down > 0) {
    pet.down -= dt;
    if (pet.down <= 0) {
      pet.hp = Math.round(pet.maxHp * 0.5);
      pet.x = p.x - 26;
      pet.y = p.y + 8;
      addEvent(state, 'pet', 'Your companion is back on its feet');
    }
    return;
  }

  const def = petById(pet.id) || petById('fox');
  pet.cd = Math.max(0, pet.cd - dt);

  // Pick the closest monster near the hero; otherwise stay by the hero's side.
  let target = null;
  let best = 210;
  for (const m of state.monsters) {
    if (m.dead) continue;
    const d = Math.hypot(m.x - p.x, m.y - p.y);
    if (d < best) {
      best = d;
      target = m;
    }
  }

  const goal = target
    ? { x: target.x - Math.sign(target.x - pet.x) * 20, y: target.y }
    : { x: p.x - 30 * Math.sign(p.facing.x || 1), y: p.y + 8 };

  const dx = goal.x - pet.x;
  const dy = goal.y - pet.y;
  const dist = Math.hypot(dx, dy);
  const speed = def.speed * dt;

  if (dist > 6) {
    moveCircle(state.world, pet, (dx / dist) * Math.min(speed, dist), (dy / dist) * Math.min(speed, dist));
    pet.facing = { x: dx / (dist || 1), y: dy / (dist || 1) };
  }

  if (target && pet.cd <= 0 && Math.hypot(target.x - pet.x, target.y - pet.y) < def.reach) {
    pet.cd = def.cooldown;
    damageMonster(state, target, def.damage + Math.random() * 2, pet.x, pet.y);
  }

  // A companion in the middle of a fight gets hurt too.
  for (const m of state.monsters) {
    if (m.dead) continue;
    if (Math.hypot(m.x - pet.x, m.y - pet.y) < m.r + 16) {
      pet.hp -= 6 * dt;
      break;
    }
  }
  if (pet.hp <= 0) {
    pet.hp = 0;
    pet.down = def.reviveAfter;
    addEvent(state, 'pet', 'Your companion is down');
  }
}

function playerDodge(state, mx, my) {
  const p = state.player;
  if (p.dodgeCd > 0) return;
  const len = Math.hypot(mx, my);
  p.dodgeDir = len > 0.1 ? { x: mx / len, y: my / len } : { ...p.facing };
  p.dodgeTimer = PLAYER.dodgeTime;
  p.dodgeCd = PLAYER.dodgeCooldown;
}

function usePotion(state) {
  const p = state.player;
  if (p.potions <= 0) {
    addEvent(state, 'info', 'No potions left');
    return;
  }
  if (p.hp >= p.maxHp) {
    addEvent(state, 'info', 'Already at full health');
    return;
  }
  p.potions -= 1;
  p.hp = Math.min(p.maxHp, p.hp + PLAYER.potionHeal);
  addFloat(state, p.x, p.y - 30, `+${PLAYER.potionHeal}`, '#8dffb0', 14);
}

/** True when an unopened chest is close enough to open - the touch UI asks. */
export function chestInReach(state) {
  if (!state || !state.player) return false;
  const p = state.player;
  return state.world.chests.some(
    (c) => !c.opened && Math.hypot(c.x - p.x, c.y - p.y) < PLAYER.interactRange,
  );
}

function interact(state) {
  const p = state.player;
  let best = null;
  let bestD = Infinity;
  for (const chest of state.world.chests) {
    if (chest.opened) continue;
    const d = Math.hypot(chest.x - p.x, chest.y - p.y);
    if (d < PLAYER.interactRange && d < bestD) {
      best = chest;
      bestD = d;
    }
  }
  if (best) {
    best.opened = true;
    p.gold += best.loot.gold || 0;
    p.potions += best.loot.potions || 0;
    if (best.loot.upgrade === 'atk') p.atk += 3;
    if (best.loot.upgrade === 'maxHp') {
      p.maxHp += 25;
      p.hp += 25;
    }
    const bits = [];
    const gearId = LOOT_TABLE[best.id];
    if (gearId && grantItem(state, gearId)) {
      const gear = itemById(gearId);
      bits.push(gear ? gear.name : gearId);
    }
    if (best.loot.gold) bits.push(`${best.loot.gold} gold`);
    if (best.loot.potions) bits.push(`${best.loot.potions} potions`);
    if (best.loot.upgrade) bits.push(best.loot.upgrade === 'atk' ? '+3 attack' : '+25 max HP');
    addEvent(state, 'chest', `Chest opened: ${bits.join(', ')}`);
    return;
  }
  const gate = state.world.gateBlocker;
  if (Math.hypot(gate.x - p.x, gate.y - p.y) < PLAYER.interactRange + 20) {
    addEvent(
      state,
      'info',
      state.gateOpen ? 'The gate stands open' : `The gate is sealed. Reach level ${BOSS_LEVEL_GATE}.`,
    );
  }
}

/* ------------------------------------------------------------------- AI */

function moveToward(state, monster, tx, ty, speed, dt) {
  const dx = tx - monster.x;
  const dy = ty - monster.y;
  const len = Math.hypot(dx, dy) || 1;
  moveCircle(state.world, monster, (dx / len) * speed * dt, (dy / len) * speed * dt);
  if (Math.abs(dx) > 1) monster.facing = dx > 0 ? 1 : -1;
}

function separate(state, monster) {
  for (const other of state.monsters) {
    if (other === monster || other.dead) continue;
    const dx = monster.x - other.x;
    const dy = monster.y - other.y;
    const d = Math.hypot(dx, dy);
    const min = monster.r + other.r;
    if (d > 0 && d < min) {
      const push = (min - d) * 0.5;
      moveCircle(state.world, monster, (dx / d) * push, (dy / d) * push);
    }
  }
}

function meleeContact(state, monster, dt) {
  const p = state.player;
  const d = dist(monster, p);
  if (d < monster.r + p.r + 3 && monster.atkCd <= 0) {
    monster.atkCd = monster.cooldown;
    damagePlayer(state, monster.dmg, monster.x, monster.y);
  }
  monster.atkCd = Math.max(0, monster.atkCd - dt);
}

function shoot(state, monster, speed = 230) {
  const p = state.player;
  const dx = p.x - monster.x;
  const dy = p.y - monster.y;
  const len = Math.hypot(dx, dy) || 1;
  state.projectiles.push({
    x: monster.x,
    y: monster.y,
    vx: (dx / len) * speed,
    vy: (dy / len) * speed,
    r: 5,
    dmg: monster.dmg,
    life: 3.2,
    kind: monster.type === 'warden' ? 'ember' : 'arrow',
  });
}

/* The fire's ring. At night nothing hostile comes inside it; in daylight the
   ring is only a picture, so the wilds stay as hard as they were. */
const CAMP_LIGHT = 210;

function pushedByFire(state, monster, dt) {
  if (!state.campX && !state.campY) return false;
  if (!nightNow(stateNow(state)) || state.rested) return false;
  const d = Math.hypot(monster.x - state.campX, monster.y - state.campY);
  if (d > CAMP_LIGHT) return false;

  const angle = Math.atan2(monster.y - state.campY, monster.x - state.campX) || 0;
  const targetX = state.campX + Math.cos(angle) * (CAMP_LIGHT + 24);
  const targetY = state.campY + Math.sin(angle) * (CAMP_LIGHT + 24);
  moveToward(state, monster, targetX, targetY, monster.speed * 1.1, dt);
  monster.ai = 'idle';
  return true;
}

function updateMonster(state, monster, dt) {
  const p = state.player;
  const def = MONSTERS[monster.type];
  const d = dist(monster, p);
  monster.flash = Math.max(0, monster.flash - dt);
  monster.invuln = Math.max(0, monster.invuln - dt);
  monster.atkCd = Math.max(0, monster.atkCd - dt);
  monster.timer -= dt;

  if (!p.alive) {
    monster.ai = 'idle';
    return;
  }

  // the fire keeps the night out
  if (pushedByFire(state, monster, dt)) return;

  const engaged = d < monster.aggro;

  switch (monster.type) {
    case 'slime': {
      // Hops toward the hero, resting between hops.
      if (monster.ai === 'hop') {
        moveToward(state, monster, p.x, p.y, monster.speed * 2.4, dt);
        if (monster.timer <= 0) {
          monster.ai = 'rest';
          monster.timer = 0.55;
        }
      } else if (monster.ai === 'rest') {
        if (monster.timer <= 0) monster.ai = 'idle';
      } else if (engaged) {
        monster.ai = 'hop';
        monster.timer = 0.34;
      }
      meleeContact(state, monster, dt);
      break;
    }

    case 'wolf': {
      if (monster.ai === 'wind') {
        if (monster.timer <= 0) {
          monster.ai = 'dash';
          monster.timer = 0.34;
          monster.dashX = (p.x - monster.x) / (d || 1);
          monster.dashY = (p.y - monster.y) / (d || 1);
        }
      } else if (monster.ai === 'dash') {
        moveCircle(state.world, monster, monster.dashX * 300 * dt, monster.dashY * 300 * dt);
        if (monster.timer <= 0) {
          monster.ai = 'chase';
          monster.timer = 1.6;
        }
      } else if (engaged) {
        moveToward(state, monster, p.x, p.y, monster.speed, dt);
        if (d > 110 && d < 320 && monster.timer <= 0 && Math.random() < 0.02) {
          monster.ai = 'wind';
          monster.timer = 0.32;
        }
      }
      meleeContact(state, monster, dt);
      break;
    }

    case 'skeleton': {
      // Keeps its distance and shoots.
      if (engaged) {
        if (d < 170) moveToward(state, monster, p.x, p.y, -monster.speed, dt);
        else if (d > 300) moveToward(state, monster, p.x, p.y, monster.speed, dt);
        if (monster.timer <= 0 && d < 380) {
          monster.timer = monster.cooldown;
          shoot(state, monster);
        }
      }
      break;
    }

    case 'golem': {
      if (monster.ai === 'wind') {
        if (monster.timer <= 0) {
          monster.ai = 'idle';
          monster.timer = monster.cooldown;
          // slam: hits everything inside the ring
          if (dist(monster, p) < 82 + p.r) damagePlayer(state, monster.dmg, monster.x, monster.y);
          state.floats.push({ x: monster.x, y: monster.y, text: 'SLAM', color: '#ffb27a', size: 12, t: 0, life: 0.6 });
        }
      } else if (engaged) {
        if (d > 70) moveToward(state, monster, p.x, p.y, monster.speed, dt);
        else if (monster.timer <= 0) {
          monster.ai = 'wind';
          monster.timer = 0.7;
        }
      }
      break;
    }

    case 'wraith': {
      if (monster.ai === 'fade') {
        monster.invuln = 1;
        if (monster.timer <= 0) {
          // blink to a spot near the hero
          const angle = Math.random() * TAU;
          const spot = findOpenSpot(state.world, p.x + Math.cos(angle) * 90, p.y + Math.sin(angle) * 90, monster.r + 2);
          monster.x = spot.x;
          monster.y = spot.y;
          monster.ai = 'chase';
          monster.timer = 2.6;
        }
      } else if (engaged) {
        if (monster.timer <= 0) {
          monster.ai = 'fade';
          monster.timer = 0.45;
        } else {
          moveToward(state, monster, p.x, p.y, monster.speed, dt);
        }
      }
      meleeContact(state, monster, dt);
      break;
    }

    case 'warden': {
      updateWarden(state, monster, dt, d);
      break;
    }

    default:
      break;
  }

  if (monster.type !== 'skeleton' && monster.type !== 'golem' && monster.type !== 'warden') {
    separate(state, monster);
  }
}

function updateWarden(state, boss, dt, d) {
  const p = state.player;
  const phase = boss.hp / boss.maxHp > 0.66 ? 1 : boss.hp / boss.maxHp > 0.33 ? 2 : 3;
  if (phase !== boss.phase) {
    boss.phase = phase;
    boss.timer = 0.8;
    boss.ai = 'idle';
    addEvent(state, 'info', `The Warden burns brighter — phase ${phase}`);
    if (phase >= 2) {
      for (let i = 0; i < phase; i++) {
        const spot = findOpenSpot(state.world, boss.x + (Math.random() - 0.5) * 220, boss.y + (Math.random() - 0.5) * 220, 16);
        spawnMonster(state, { type: 'wraith', x: spot.x, y: spot.y, timer: 0 });
      }
    }
  }

  if (boss.ai === 'wind') {
    if (boss.timer <= 0) {
      boss.ai = 'charge';
      boss.timer = 0.5;
      const len = d || 1;
      boss.dashX = (p.x - boss.x) / len;
      boss.dashY = (p.y - boss.y) / len;
    }
    return;
  }

  if (boss.ai === 'charge') {
    moveCircle(state.world, boss, boss.dashX * 340 * dt, boss.dashY * 340 * dt);
    if (dist(boss, p) < boss.r + p.r + 6) damagePlayer(state, boss.dmg, boss.x, boss.y);
    if (boss.timer <= 0) {
      boss.ai = 'idle';
      boss.timer = 1.2;
    }
    return;
  }

  if (boss.ai === 'burst') {
    if (boss.timer <= 0) {
      boss.ai = 'idle';
      boss.timer = boss.cooldown;
      for (let i = 0; i < 14; i++) {
        const a = (i / 14) * TAU;
        state.projectiles.push({
          x: boss.x,
          y: boss.y,
          vx: Math.cos(a) * 190,
          vy: Math.sin(a) * 190,
          r: 6,
          dmg: Math.round(boss.dmg * 0.7),
          life: 3,
          kind: 'ember',
        });
      }
    }
    return;
  }

  // Idle: pick the next move.
  if (boss.timer <= 0) {
    if (d > 260) {
      boss.ai = 'wind';
      boss.timer = 0.55;
    } else if (d < 150) {
      boss.ai = 'burst';
      boss.timer = 0.65;
    } else {
      boss.ai = 'wind';
      boss.timer = 0.5;
    }
  } else {
    moveToward(state, boss, p.x, p.y, boss.speed, dt);
    if (dist(boss, p) < boss.r + p.r + 4) {
      boss.atkCd = Math.max(0, boss.atkCd - dt);
      if (boss.atkCd <= 0) {
        boss.atkCd = boss.cooldown;
        damagePlayer(state, boss.dmg, boss.x, boss.y);
      }
    }
  }
}

/* ------------------------------------------------------------------ frame */

function updateWildlife(state, dt) {
  const p = state.player;
  const world = state.world;

  for (const w of state.wildlife) {
    if (w.type === 'bird') {
      // Birds drift in a slow loop and never mind the player.
      w.phase += dt * 1.5;
      const cx = w.home.x + Math.cos(w.phase) * 46;
      const cy = w.home.y + Math.sin(w.phase * 1.3) * 30;
      w.x += (cx - w.x) * Math.min(1, dt * 2.4);
      w.y += (cy - w.y) * Math.min(1, dt * 2.4);
      continue;
    }

    const d = Math.hypot(p.x - w.x, p.y - w.y);
    let ax = 0;
    let ay = 0;

    if (d < 150) {
      // Deer and boar bolt when the hero gets close. If the straight line is
      // blocked (a tree, a rock), they turn and run sideways instead of
      // standing still against it.
      const speed = 120 * dt;
      let ux = (w.x - p.x) / (d || 1);
      let uy = (w.y - p.y) / (d || 1);
      if (w.turn) {
        const c = Math.cos(w.turn);
        const s2 = Math.sin(w.turn);
        const rx = ux * c - uy * s2;
        const ry = ux * s2 + uy * c;
        ux = rx;
        uy = ry;
        w.turnTimer = (w.turnTimer || 0) - dt;
        if (w.turnTimer <= 0) w.turn = 0;
      }
      ax = ux * speed;
      ay = uy * speed;
      w.fleeing = 0.9;
    } else if (w.fleeing > 0) {
      w.fleeing -= dt;
    } else {
      // Grazing: a slow wander around the spot they spawned on.
      w.phase += dt * 0.45;
      const tx = w.home.x + Math.cos(w.phase) * 28;
      const ty = w.home.y + Math.sin(w.phase * 0.7) * 22;
      ax = (tx - w.x) * dt * 0.7;
      ay = (ty - w.y) * dt * 0.7;
    }

    if (ax || ay) {
      const px = w.x;
      const py = w.y;
      moveCircle(world, w, ax, ay);
      const moved = Math.hypot(w.x - px, w.y - py);
      const wanted = Math.hypot(ax, ay);
      if (wanted > 0.01 && moved < wanted * 0.35 && !w.turn) {
        // Wedged against something: pick a side and go around it.
        w.turn = (w.phase % 2 < 1 ? 1 : -1) * (Math.PI / 2.2);
        w.turnTimer = 0.6;
      }
    }
  }
}

/** Equip an item the hero owns (the inventory panel calls this). */
export function equipItemById(state, id) {
  return equipItem(state, id);
}

export function step(state, dt, input = {}) {
  dt = clamp(dt, 0, 0.05);
  state.time += dt;

  // Effects keep fading even when the run is over.
  for (const f of state.floats) f.t += dt;
  state.floats = state.floats.filter((f) => f.t < f.life);

  updateWildlife(state, dt);
  updatePet(state, dt);

  if (state.phase !== 'playing') return state;

  const p = state.player;

  // Walking into the camp at night starts the sleep: a few seconds of loading,
  // then dawn. Stepping out cancels it, so it is never forced.
  const campDist = Math.hypot(p.x - state.campX, p.y - state.campY);
  if (nightNow(stateNow(state)) && !state.rested && campDist < CAMP_LIGHT * 0.55) {
    state.sleeping = (state.sleeping || 0) + dt;
    if (state.sleeping >= 3) {
      state.sleeping = 0;
      sleepTillDawn(state);
      addEvent(state, 'sleep', 'Morning comes.');
    }
  } else if (state.sleeping) {
    state.sleeping = 0;
  }

  const world = state.world;

  p.atkTimer = Math.max(0, p.atkTimer - dt);
  p.atkCd = Math.max(0, p.atkCd - dt);
  p.dodgeCd = Math.max(0, p.dodgeCd - dt);
  p.invuln = Math.max(0, p.invuln - dt);
  if (p.skillCd) {
    for (const key of Object.keys(p.skillCd)) {
      p.skillCd[key] = Math.max(0, p.skillCd[key] - dt);
    }
  }
  if (p.healCd) {
    for (const key of Object.keys(p.healCd)) {
      p.healCd[key] = Math.max(0, p.healCd[key] - dt);
    }
  }
  if (input.heal) useHeal(state);
  if (input.skill) castSkill(state, input.skill);
  p.hurtFlash = Math.max(0, p.hurtFlash - dt);

  let mx = input.mx || 0;
  let my = input.my || 0;
  const len = Math.hypot(mx, my);
  if (len > 1) {
    mx /= len;
    my /= len;
  }
  if (len > 0.06) {
    p.facing = { x: mx / (len > 1 ? len : 1), y: my / (len > 1 ? len : 1) };
    const flen = Math.hypot(p.facing.x, p.facing.y) || 1;
    p.facing.x /= flen;
    p.facing.y /= flen;
    p.walkPhase += dt * 9;
  }

  if (input.dodge) playerDodge(state, mx, my);
  if (input.attack) playerAttack(state);
  if (input.interact) interact(state);
  if (input.potion) usePotion(state);

  // Movement: dodge roll overrides walking.
  if (p.dodgeTimer > 0) {
    p.dodgeTimer = Math.max(0, p.dodgeTimer - dt);
    moveCircle(world, p, p.dodgeDir.x * PLAYER.dodgeSpeed * dt, p.dodgeDir.y * PLAYER.dodgeSpeed * dt);
  } else if (len > 0.06) {
    moveCircle(world, p, mx * PLAYER.speed * dt, my * PLAYER.speed * dt);
  }

  // The pet walks with the hero. It only ever moved when a skill threw it, so in a
  // run it stood at the camp while the player walked away from it.
  if (state.pet) {
    const pet = state.pet;
    const behind = 34;                       // px behind the hero
    const tx = p.x - (p.facing?.x || 0) * behind - 18;
    const ty = p.y - (p.facing?.y || 0) * behind + 12;
    const d = Math.hypot(tx - pet.x, ty - pet.y);
    if (d > 6) {
      const k = Math.min(1, (2.4 * dt * 60) / Math.max(d, 1));
      pet.x += (tx - pet.x) * Math.min(0.18, k);
      pet.y += (ty - pet.y) * Math.min(0.18, k);
    }
  }

  // Region label + interaction hint.
  const region = regionAt(Math.floor(p.x / TILE), Math.floor(p.y / TILE));
  state.regionName = region.name;

  let hint = '';
  for (const chest of world.chests) {
    if (!chest.opened && Math.hypot(chest.x - p.x, chest.y - p.y) < PLAYER.interactRange) {
      hint = 'Press E to open the chest';
      break;
    }
  }
  if (!hint) {
    const gate = world.gateBlocker;
    if (Math.hypot(gate.x - p.x, gate.y - p.y) < PLAYER.interactRange + 20) {
      hint = state.gateOpen ? 'The arena lies beyond' : `Sealed gate — reach level ${BOSS_LEVEL_GATE}`;
    }
  }
  state.hint = hint;

  // The gate opens once the hero is strong enough.
  if (!state.gateOpen && p.level >= BOSS_LEVEL_GATE) {
    state.gateOpen = true;
    world.gateBlocker.prop.disabled = true;
    addEvent(state, 'info', 'The sealed gate grinds open.');
  }

  // Boss fight starts when the hero steps into the arena.
  const arena = world.arena;
  const inArena = Math.hypot(p.x / TILE - arena.cx, p.y / TILE - arena.cy) < arena.r;
  if (inArena && !state.bossActive && !state.bossDefeated) {
    state.bossActive = true;
    const boss = spawnMonster(state, { type: 'warden', x: world.boss.x, y: world.boss.y, timer: 0 });
    if (boss) addEvent(state, 'boss', 'The Ember Warden wakes!');
  }

  for (const monster of state.monsters) {
    if (monster.dead) continue;
    updateMonster(state, monster, dt);
  }
  state.monsters = state.monsters.filter((m) => !m.dead || m.flash > 0);
  state.recallCd = Math.max(0, (state.recallCd || 0) - dt);

  // Projectiles.
  for (const shot of state.projectiles) {
    shot.x += shot.vx * dt;
    shot.y += shot.vy * dt;
    shot.life -= dt;
    if (circleBlocked(world, shot.x, shot.y, shot.r)) shot.life = 0;

    if (shot.friendly) {
      for (const monster of state.monsters) {
        if (monster.dead || shot.hit.includes(monster.id)) continue;
        if (Math.hypot(shot.x - monster.x, shot.y - monster.y) > shot.r + monster.r) continue;
        damageMonster(state, monster, shot.dmg, shot.x, shot.y);
        shot.hit.push(monster.id);
        if (shot.pierce > 0) shot.pierce -= 1;
        else shot.life = 0;
        break;
      }
    } else if (shot.life > 0 && Math.hypot(shot.x - p.x, shot.y - p.y) < shot.r + p.r) {
      damagePlayer(state, shot.dmg, shot.x, shot.y);
      shot.life = 0;
    }
  }
  state.projectiles = state.projectiles.filter((s) => s.life > 0);

  // Loot pickups.
  for (const drop of state.drops) {
    drop.t += dt;
    drop.x += drop.vx * dt;
    drop.y += drop.vy * dt;
    drop.vx *= 0.92;
    drop.vy *= 0.92;
    if (Math.hypot(drop.x - p.x, drop.y - p.y) < PLAYER.pickupRange) {
      if (drop.type === 'gold') p.gold += drop.amount;
      else if (drop.type === 'item') {
        if (grantItem(state, drop.itemId)) {
          const gear = itemById(drop.itemId);
          addEvent(state, 'loot', `${gear ? gear.name : 'An item'} picked up`);
        }
      } else p.potions += drop.amount;
      drop.t = 999;
    }
  }
  state.drops = state.drops.filter((d) => d.t < 25);

  // Respawn timers, only when the hero is far away.
  for (const spawn of world.spawns) {
    if (spawn.timer <= 0) continue;
    spawn.timer -= dt;
    const far = Math.hypot(spawn.x - p.x, spawn.y - p.y) > 460;
    if (spawn.timer <= 0 && far) spawnMonster(state, spawn);
  }

  return state;
}

/* --------------------------------------------------------------- save/load */

export function serialize(state) {
  const p = state.player;
  return {
    version: 1,
    seed: state.seed,
    time: Math.round(state.time),
    player: {
      gender: p.gender,
      x: Math.round(p.x),
      y: Math.round(p.y),
      hp: Math.round(p.hp),
      maxHp: p.maxHp,
      level: p.level,
      xp: p.xp,
      xpNext: p.xpNext,
      atk: p.atk,
      gold: p.gold,
      potions: p.potions,
      inventory: (p.inventory || []).slice(),
      heals: { ...(p.heals || {}) },
      petHp: state.pet ? Math.round(state.pet.hp) : 0,
      petId: state.pet ? state.pet.id : 'fox',
      equipped: { ...(p.equipped || {}) },
    },
    kills: state.kills,
    killLog: state.killLog,
    bossDefeated: state.bossDefeated,
    chests: state.world.chests.filter((c) => c.opened).map((c) => c.id),
  };
}

export function applySave(state, save) {
  // A save from an older build, or one half-written when the tab was closed,
  // can arrive without a `version`. Its shape is the one we know, so read it
  // rather than throwing the hero away — the next autosave then writes a
  // complete one over it.
  if (!save || !save.player) return state;
  if (save.version !== undefined && save.version !== 1) return state;
  const p = state.player;
  const saved = save.player || {};
  if (saved.gender === 'f' || saved.gender === 'm') p.gender = saved.gender;
  const spot = findOpenSpot(state.world, saved.x ?? p.x, saved.y ?? p.y, p.r);
  p.x = spot.x;
  p.y = spot.y;
  p.maxHp = saved.maxHp ?? p.maxHp;
  p.hp = clamp(saved.hp ?? p.hp, 1, p.maxHp);
  p.level = saved.level ?? p.level;
  p.xp = saved.xp ?? 0;
  p.xpNext = saved.xpNext ?? xpForLevel(p.level);
  p.atk = saved.atk ?? p.atk;
  if (saved.heals && typeof saved.heals === 'object') {
    p.heals = {
      bandage: Math.max(0, Math.min(9, Number(saved.heals.bandage) || 0)),
      potion: Math.max(0, Math.min(9, Number(saved.heals.potion) || 0)),
      elixir: Math.max(0, Math.min(9, Number(saved.heals.elixir) || 0)),
    };
  }
  if (state.pet && saved.petHp > 0) state.pet.hp = Math.min(state.pet.maxHp, saved.petHp);
  if (Array.isArray(saved.inventory)) {
    p.inventory = saved.inventory.filter((id) => itemById(id));
    if (!p.inventory.length) {
      p.inventory = [STARTER.weapon, STARTER.bag, STARTER.shirt, STARTER.pants];
    }
  }
  // Old saves carried one `outfit`; today the top is a shirt and the legs are
  // pants. migrateEquipped folds the old name in and fills any missing slot.
  p.equipped = migrateEquipped(saved.equipped);
  for (const id of Object.values(p.equipped)) {
    if (!p.inventory.includes(id)) p.inventory.push(id);
  }
  p.gold = saved.gold ?? 0;
  p.potions = saved.potions ?? 0;
  state.kills = save.kills ?? 0;
  state.killLog = save.killLog ?? {};
  state.bossDefeated = !!save.bossDefeated;
  for (const chest of state.world.chests) {
    if ((save.chests || []).includes(chest.id)) chest.opened = true;
  }
  if (p.level >= BOSS_LEVEL_GATE) {
    state.gateOpen = true;
    state.world.gateBlocker.prop.disabled = true;
  }
  // The HUD reads this: a hero who resumes in the desert must not be told
  // they are still in Greenreach until they take a step.
  state.regionName = regionAt(Math.floor(p.x / TILE), Math.floor(p.y / TILE)).name;
  return state;
}

/** Put the hero back on their feet after a death, at the cost of some gold. */
export function revive(state) {
  const p = state.player;
  p.hp = Math.round(p.maxHp * 0.6);
  p.alive = true;
  p.invuln = 1.5;
  p.gold = Math.floor(p.gold * 0.75);
  const spot = findOpenSpot(state.world, state.world.start.x, state.world.start.y, p.r);
  p.x = spot.x;
  p.y = spot.y;
  state.phase = 'playing';
  state.projectiles = [];
  // Clear monsters camping the camp.
  state.monsters = state.monsters.filter((m) => Math.hypot(m.x - p.x, m.y - p.y) > 320);
  return state;
}
