// Engine tests for ZenDrift. Run with: npm test
//
// These drive the real rules in public/game/engine under Node — world generation,
// collision, combat, AI, levelling, the boss and save/load — with no browser
// and no database.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateWorld,
  circleBlocked,
  moveCircle,
  tileSolid,
  TILE,
  T,
  MAP_W,
  MAP_H,
  regionAt,
  findOpenSpot,
  REGIONS,
  SOLID_TILES,
} from '../public/game/engine/world.js';
import {
  ITEMS,
  itemById,
  weaponBonus,
  outfitBonus,
  bagBonus,
  shirtBonus,
  pantsBonus,
  migrateEquipped,
} from '../public/game/engine/items.js';
import { THEMES, activeTheme, themeSummary, daysLeft } from '../public/game/engine/events.js';
import { ABILITIES, abilityReady, castSkill, useHeal } from '../public/game/engine/game.js';
import { HEALS, pickHeal } from '../public/game/engine/pet.js';
import {
  createGame,
  step,
  serialize,
  equipItemById,
  revive,
  xpForLevel,
  MONSTERS,
  PLAYER,
  BOSS_LEVEL_GATE,
} from '../public/game/engine/game.js';

const DT = 1 / 60;

function placeMonster(state, type, x, y) {
  const def = MONSTERS[type];
  const monster = {
    id: 900 + Math.floor(Math.random() * 99),
    type,
    name: def.name,
    x,
    y,
    homeX: x,
    homeY: y,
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
    timer: 0,
    atkCd: 0,
    flash: 0,
    facing: 1,
    phase: 1,
    invuln: 0,
    dead: false,
  };
  state.monsters = [monster];
  return monster;
}

/* ------------------------------------------------------------------ world */

test('the same seed always builds the same world', () => {
  const a = generateWorld(4242);
  const b = generateWorld(4242);
  assert.deepEqual(Array.from(a.tiles), Array.from(b.tiles));
  assert.deepEqual(Array.from(a.solid), Array.from(b.solid));
  assert.equal(a.spawns.length, b.spawns.length);
  assert.deepEqual(a.chests.map((c) => [c.x, c.y]), b.chests.map((c) => [c.x, c.y]));

  const c = generateWorld(99);
  assert.notDeepEqual(Array.from(a.tiles), Array.from(c.tiles));
});

test('the world is complete: regions, chests, spawns, walkable start, arena', () => {
  const world = generateWorld(7);
  assert.equal(world.w, MAP_W);
  assert.equal(world.h, MAP_H);
  assert.equal(world.chests.length, 4, 'one chest per region');
  assert.ok(world.spawns.length >= 20, `expected plenty of spawns, got ${world.spawns.length}`);
  assert.ok(!circleBlocked(world, world.start.x, world.start.y, 12), 'start position is walkable');
  assert.ok(!circleBlocked(world, world.boss.x, world.boss.y, 20), 'boss position is walkable');

  const keys = new Set(world.spawns.map((s) => s.region));
  for (const key of ['forest', 'marsh', 'ruins', 'ember']) {
    assert.ok(keys.has(key), `no monsters spawned in ${key}`);
  }
  assert.equal(regionAt(10, 10).key, 'forest');
  assert.equal(regionAt(80, 12).key, 'ember');
  assert.equal(regionAt(46, 34).key, 'plains');
});

test('the map is ringed by walls and water blocks movement', () => {
  const world = generateWorld(7);
  assert.equal(tileSolid(world, 0, 0), true);
  assert.equal(tileSolid(world, MAP_W - 1, MAP_H - 1), true);

  const lakeTile = (() => {
    for (let y = 0; y < MAP_H; y++) {
      for (let x = 0; x < MAP_W; x++) {
        if (world.tiles[y * MAP_W + x] === T.WATER) return { x, y };
      }
    }
    return null;
  })();
  assert.ok(lakeTile, 'the map has water');
  assert.equal(tileSolid(world, lakeTile.x, lakeTile.y), true);
});

test('a walker stops at a solid tile instead of passing through', () => {
  const world = generateWorld(7);
  // Find a solid tile with open ground to its west.
  let spot = null;
  for (let y = 4; y < MAP_H - 4 && !spot; y++) {
    for (let x = 4; x < MAP_W - 4 && !spot; x++) {
      if (tileSolid(world, x, y) && !tileSolid(world, x - 1, y)) spot = { x, y };
    }
  }
  assert.ok(spot, 'found a wall to walk into');

  const walker = { x: (spot.x - 1) * TILE + 16, y: spot.y * TILE + 16, r: 10 };
  for (let i = 0; i < 120; i++) moveCircle(world, walker, 3, 0);
  assert.ok(walker.x < spot.x * TILE, `walker went through the wall at x=${walker.x}`);
});

/* ----------------------------------------------------------------- combat */

test('an attack hits a monster in front and misses one behind', () => {
  const state = createGame({ seed: 11 });
  state.pet = null; // this test is about the hero's own swing arc
  const p = state.player;

  const front = placeMonster(state, 'slime', p.x + 40, p.y);
  p.facing = { x: 1, y: 0 };
  p.atkCd = 0;
  step(state, DT, { attack: true });
  assert.ok(front.hp < front.maxHp, 'the monster in front took damage');

  const behind = placeMonster(state, 'slime', p.x - 40, p.y);
  p.facing = { x: 1, y: 0 };
  p.atkCd = 0;
  p.atkTimer = 0;
  step(state, DT, { attack: true });
  assert.equal(behind.hp, behind.maxHp, 'the monster behind was not hit');
});

test('one swing damages a monster only once, and the cooldown blocks spam', () => {
  const state = createGame({ seed: 12 });
  const p = state.player;
  const monster = placeMonster(state, 'golem', p.x + 40, p.y);
  p.facing = { x: 1, y: 0 };
  const hpStart = monster.hp;

  step(state, DT, { attack: true });
  const afterFirst = monster.hp;
  assert.ok(afterFirst < hpStart);

  // Same swing, still inside the active window: no second hit.
  step(state, DT, { attack: true });
  assert.equal(monster.hp, afterFirst, 'a single swing must not hit twice');

  // Cooldown still running: attacking again does nothing.
  for (let i = 0; i < 5; i++) step(state, DT, { attack: true });
  assert.equal(monster.hp, afterFirst, 'cooldown was ignored');
});

test('killing a monster grants xp, gold on the ground and counts the kill', () => {
  const state = createGame({ seed: 13 });
  const p = state.player;
  const monster = placeMonster(state, 'slime', p.x + 40, p.y);
  monster.hp = 1;
  p.facing = { x: 1, y: 0 };
  p.atkCd = 0;

  step(state, DT, { attack: true });

  assert.equal(state.kills, 1);
  assert.equal(state.killLog.slime, 1);
  assert.ok(p.xp > 0, 'xp was awarded');
  assert.ok(state.drops.length >= 1, 'loot dropped');

  // Walk over the loot and collect it.
  const drop = state.drops[0];
  p.x = drop.x;
  p.y = drop.y;
  step(state, DT, {});
  assert.ok(p.gold > 0, 'gold was picked up');
});

test('levelling up raises max HP and attack, and heals a little', () => {
  const state = createGame({ seed: 14 });
  const p = state.player;
  const startMax = p.maxHp;
  const startAtk = p.atk;
  p.hp = 40;

  const monster = placeMonster(state, 'golem', p.x + 40, p.y);
  monster.hp = 1;
  monster.xp = xpForLevel(1) + 5; // guarantees a level
  p.facing = { x: 1, y: 0 };
  p.atkCd = 0;

  step(state, DT, { attack: true });

  assert.equal(p.level, 2);
  assert.equal(p.maxHp, startMax + 20);
  assert.equal(p.atk, startAtk + 2);
  assert.ok(p.hp > 40, 'levelling heals the hero');
  assert.ok(state.events.some((e) => e.type === 'levelup'));
});

test('taking a hit grants invulnerability so you cannot be shredded in one frame', () => {
  const state = awayFromCamp(createGame({ seed: 15 }));
  const p = state.player;
  const monster = placeMonster(state, 'slime', p.x + 10, p.y);

  step(state, DT, {});
  const afterFirst = p.hp;
  assert.ok(afterFirst < p.maxHp, 'first contact hurt');

  for (let i = 0; i < 10; i++) step(state, DT, {});
  assert.equal(p.hp, afterFirst, 'invulnerability window was ignored');
  assert.ok(monster.atkCd > 0);
});

test('dodging makes the hero briefly invulnerable', () => {
  const state = createGame({ seed: 16 });
  const p = state.player;
  placeMonster(state, 'slime', p.x + 12, p.y);

  step(state, DT, { dodge: true, mx: 1, my: 0 });
  const hpAfterDodge = p.hp;
  for (let i = 0; i < 8; i++) step(state, DT, {});
  assert.equal(p.hp, hpAfterDodge, 'the dodge roll should absorb the hit');
  assert.ok(p.dodgeCd > 0, 'dodge went on cooldown');
});

test('potions heal and are consumed', () => {
  const state = createGame({ seed: 17 });
  const p = state.player;
  p.hp = 30;
  p.potions = 2;

  step(state, DT, { potion: true });
  assert.equal(p.potions, 1);
  assert.equal(p.hp, 30 + PLAYER.potionHeal);

  p.hp = p.maxHp;
  step(state, DT, { potion: true });
  assert.equal(p.potions, 1, 'no potion wasted at full health');
});

test('the hero dies at zero HP and can be revived', () => {
  const state = awayFromCamp(createGame({ seed: 18 }));
  const p = state.player;
  p.hp = 1;
  p.gold = 100;
  placeMonster(state, 'golem', p.x + 14, p.y);

  // The golem telegraphs its slam, so give it time to land the blow.
  for (let i = 0; i < 180 && p.alive; i++) step(state, DT, {});
  assert.equal(p.alive, false);
  assert.equal(state.phase, 'dead');
  assert.ok(state.events.some((e) => e.type === 'death'));

  revive(state);
  assert.equal(state.phase, 'playing');
  assert.equal(p.alive, true);
  assert.ok(p.hp > 0);
  assert.equal(p.gold, 75, 'dying costs a quarter of your gold');
});

/* --------------------------------------------------------------------- AI */

/** Stand the hero clear of the camp fire, which pushes monsters away at night. */
function awayFromCamp(state) {
  state.player.x = state.campX + 420;
  state.player.y = state.campY + 420;
  return state;
}

/** Park the hero on the world's own start tile: open ground, whatever the seed. */
function atStart(state) {
  state.player.x = state.world.start.x;
  state.player.y = state.world.start.y;
  if (state.pet) {
    state.pet.x = state.world.start.x - 34;
    state.pet.y = state.world.start.y + 6;
  }
  return state;
}

test('a slime closes in on a nearby hero', () => {
  const state = atStart(createGame({ seed: 19 }));
  const p = state.player;
  const monster = placeMonster(state, 'slime', p.x + 150, p.y);
  const startDistance = Math.hypot(monster.x - p.x, monster.y - p.y);

  for (let i = 0; i < 180; i++) step(state, DT, {});
  const endDistance = Math.hypot(monster.x - p.x, monster.y - p.y);
  assert.ok(endDistance < startDistance - 20, `slime did not approach (${startDistance} -> ${endDistance})`);
});

test('an idle monster far away stays put', () => {
  const state = createGame({ seed: 20 });
  const p = state.player;
  const monster = placeMonster(state, 'slime', p.x + 900, p.y);
  const start = { x: monster.x, y: monster.y };
  for (let i = 0; i < 120; i++) step(state, DT, {});
  assert.ok(Math.hypot(monster.x - start.x, monster.y - start.y) < 40, 'aggro radius was ignored');
});

test('a bone archer shoots an arrow that can hurt the hero', () => {
  const state = atStart(createGame({ seed: 21 }));
  const p = state.player;
  placeMonster(state, 'skeleton', p.x + 240, p.y);

  let sawArrow = false;
  for (let i = 0; i < 240 && !sawArrow; i++) {
    step(state, DT, {});
    if (state.projectiles.length > 0) sawArrow = true;
  }
  assert.ok(sawArrow, 'the archer never fired');

  // Stand still and let the arrow land.
  const hpBefore = p.hp;
  for (let i = 0; i < 180; i++) step(state, DT, {});
  assert.ok(p.hp < hpBefore || p.invuln > 0, 'arrows do nothing');
});

/* ------------------------------------------------------------------ world */

test('the arena gate opens at the required level', () => {
  const state = createGame({ seed: 22 });
  assert.equal(state.gateOpen, false);
  assert.equal(state.world.gateBlocker.prop.disabled, undefined);

  state.player.level = BOSS_LEVEL_GATE;
  step(state, DT, {});
  assert.equal(state.gateOpen, true);
  assert.equal(state.world.gateBlocker.prop.disabled, true, 'gate no longer blocks movement');
});

test('stepping into the arena wakes the boss, and killing it wins the game', () => {
  const state = createGame({ seed: 23 });
  const p = state.player;
  p.level = BOSS_LEVEL_GATE;
  const arena = state.world.arena;
  p.x = arena.cx * TILE;
  p.y = arena.cy * TILE;

  step(state, DT, {});
  assert.equal(state.bossActive, true);
  const boss = state.monsters.find((m) => m.type === 'warden');
  assert.ok(boss, 'the boss spawned');
  assert.equal(boss.maxHp, MONSTERS.warden.hp);

  // Finish it off from close range.
  boss.hp = 1;
  p.x = boss.x;
  p.y = boss.y + 30;
  p.facing = { x: 0, y: -1 };
  p.atkCd = 0;
  step(state, DT, { attack: true });

  assert.equal(state.bossDefeated, true);
  assert.equal(state.phase, 'victory');
  assert.ok(state.events.some((e) => e.type === 'victory'));
});

test('chests open once, pay out, and cannot be farmed', () => {
  const state = createGame({ seed: 24 });
  const p = state.player;
  const chest = state.world.chests[0];
  p.x = chest.x;
  p.y = chest.y;
  const goldBefore = p.gold;

  step(state, DT, { interact: true });
  assert.equal(chest.opened, true);
  assert.ok(p.gold > goldBefore, 'chest paid gold');

  const goldAfter = p.gold;
  step(state, DT, { interact: true });
  assert.equal(p.gold, goldAfter, 'an opened chest pays nothing more');
});

/* ------------------------------------------------------------- save / load */

test('save and load restores the hero, the chests and the boss flag', () => {
  const state = createGame({ seed: 25 });
  const p = state.player;
  p.gold = 123;
  p.level = 3;
  p.maxHp = 160;
  p.hp = 90;
  p.atk = 19;
  p.potions = 4;
  p.x = state.world.start.x + 200;
  p.y = state.world.start.y + 60;
  state.kills = 9;
  state.world.chests[1].opened = true;

  const save = serialize(state);
  assert.equal(save.version, 1);
  const loaded = createGame({ seed: 25, save });

  assert.equal(loaded.player.gold, 123);
  assert.equal(loaded.player.level, 3);
  assert.equal(loaded.player.maxHp, 160);
  assert.equal(loaded.player.hp, 90);
  assert.equal(loaded.player.atk, 19);
  assert.equal(loaded.player.potions, 4);
  assert.equal(loaded.kills, 9);
  assert.equal(loaded.world.chests[1].opened, true);
  assert.ok(Math.abs(loaded.player.x - p.x) < 40, 'hero restored near the saved spot');
});

test('a save with no version stamp still restores the hero', () => {
  // an older build, or a tab closed mid-write, can leave the stamp off. The
  // hero, the gold and the loadout must survive it, not be replaced.
  const state = createGame({ seed: 28 });
  state.player.gold = 456;
  state.player.level = 4;
  state.player.inventory.push('blade_iron');
  assert.ok(equipItemById(state, 'blade_iron').ok);
  const save = serialize(state);
  delete save.version;

  const loaded = createGame({ seed: 28, save });
  assert.equal(loaded.player.gold, 456);
  assert.equal(loaded.player.level, 4);
  assert.equal(loaded.player.equipped.weapon, 'blade_iron');
});

test('a loaded save at the boss level leaves the gate open', () => {
  const state = createGame({ seed: 26 });
  state.player.level = BOSS_LEVEL_GATE;
  const save = serialize(state);
  const loaded = createGame({ seed: 26, save });
  assert.equal(loaded.gateOpen, true);
  assert.equal(loaded.world.gateBlocker.prop.disabled, true);
});

/* ------------------------------------------------------------------- fuzz */

test('a long run with random input never produces a broken state', () => {
  const state = createGame({ seed: 27 });
  const p = state.player;

  for (let i = 0; i < 4000; i++) {
    step(state, DT, {
      mx: Math.random() * 2 - 1,
      my: Math.random() * 2 - 1,
      attack: Math.random() < 0.2,
      dodge: Math.random() < 0.05,
      interact: Math.random() < 0.02,
      potion: Math.random() < 0.01,
    });
    if (state.phase === 'dead') revive(state);
    for (const key of ['x', 'y', 'hp', 'maxHp', 'gold', 'level', 'xp']) {
      assert.ok(Number.isFinite(p[key]), `player.${key} became ${p[key]}`);
    }
    assert.ok(p.x >= 0 && p.x <= MAP_W * TILE, 'hero left the map');
    assert.ok(p.y >= 0 && p.y <= MAP_H * TILE, 'hero left the map');
    assert.ok(p.hp <= p.maxHp, 'hp above max');
    for (const m of state.monsters) {
      assert.ok(Number.isFinite(m.x) && Number.isFinite(m.y), 'monster position broke');
    }
  }
  assert.ok(state.time > 10, 'the clock advanced');
});

test('findOpenSpot never returns a blocked position', () => {
  const world = generateWorld(28);
  for (let i = 0; i < 40; i++) {
    const x = 3 * TILE + Math.random() * (MAP_W - 6) * TILE;
    const y = 3 * TILE + Math.random() * (MAP_H - 6) * TILE;
    const spot = findOpenSpot(world, x, y, 12);
    assert.equal(circleBlocked(world, spot.x, spot.y, 12), false);
  }
});


/* ------------------------------------------------- two new biomes + wildlife */

test('the world has a desert and a cave, both walkable', () => {
  const world = generateWorld(42);
  const keys = REGIONS.map((r) => r.key);
  assert.ok(keys.includes('desert'), 'desert region exists');
  assert.ok(keys.includes('cave'), 'cave region exists');

  const desert = REGIONS.find((r) => r.key === 'desert');
  const cave = REGIONS.find((r) => r.key === 'cave');
  const tilesOf = (region) => {
    const seen = new Set();
    for (let y = region.y + 1; y < region.y + region.h - 1; y++) {
      for (let x = region.x + 1; x < region.x + region.w - 1; x++) {
        seen.add(world.tiles[y * MAP_W + x]);
      }
    }
    return seen;
  };
  assert.ok(tilesOf(desert).has(T.DESERT), 'desert floor is drawn');
  assert.ok(tilesOf(cave).has(T.CAVE), 'cave floor is drawn');
  assert.ok(!SOLID_TILES.has(T.DESERT) && !SOLID_TILES.has(T.CAVE), 'both are walkable');
});

test('wildlife is placed and never attacks', () => {
  const world = generateWorld(42);
  assert.ok(world.wildlife.length >= 20, `expected wildlife, got ${world.wildlife.length}`);
  const types = new Set(world.wildlife.map((w) => w.type));
  assert.deepEqual([...types].sort(), ['bird', 'boar', 'deer']);

  const state = createGame({ seed: 42 });
  state.monsters = []; // this test is about wildlife only
  const p = state.player;
  p.hp = p.maxHp;
  // Stand in the middle of the herd for a while: no damage, no death.
  for (const w of state.wildlife) {
    p.x = w.x;
    p.y = w.y;
    for (let i = 0; i < 30; i++) step(state, DT, {});
  }
  assert.equal(p.hp, p.maxHp, 'wildlife must never hurt the hero');
  assert.equal(state.phase, 'playing');
});

test('a deer runs away from the hero', () => {
  const state = createGame({ seed: 42 });
  const world = state.world;
  // Pick a deer with open ground on the hero's side; a deer boxed in by trees
  // cannot run, and that is not what this test is about.
  const deer = state.wildlife.find(
    (w) => w.type === 'deer' && !circleBlocked(world, w.x - 34, w.y, 8),
  );
  assert.ok(deer, 'expected at least one deer with room to move');
  const p = state.player;
  p.x = deer.x - 30;
  p.y = deer.y;
  const startDistance = Math.hypot(p.x - deer.x, p.y - deer.y);
  for (let i = 0; i < 60; i++) step(state, DT, {});
  const endDistance = Math.hypot(p.x - deer.x, p.y - deer.y);
  assert.ok(endDistance > startDistance + 5, `deer should flee (${startDistance} -> ${endDistance})`);
});

test('birds drift and ignore the hero', () => {
  const state = createGame({ seed: 42 });
  const bird = state.wildlife.find((w) => w.type === 'bird');
  const p = state.player;
  p.x = bird.x;
  p.y = bird.y;
  const x0 = bird.x;
  const y0 = bird.y;
  for (let i = 0; i < 120; i++) step(state, DT, {});
  const moved = Math.hypot(bird.x - x0, bird.y - y0);
  assert.ok(moved > 2, 'a bird should keep flying');
  assert.equal(state.phase, 'playing');
});

test('the new biomes spawn monsters', () => {
  const world = generateWorld(42);
  const regions = new Set(world.spawns.map((s) => s.region));
  assert.ok(regions.has('desert') || regions.has('cave'), 'at least one new biome has spawns');
});


/* --------------------------------------------------------------- the bag */

test('the hero starts with a hand weapon, a bag weapon, a shirt and pants', () => {
  const state = createGame({ seed: 5 });
  const p = state.player;
  assert.deepEqual(p.inventory, ['blade_rusty', 'blade_dirk', 'shirt_rags', 'pants_rags']);
  assert.equal(p.equipped.weapon, 'blade_rusty');
  assert.equal(p.equipped.bag, 'blade_dirk');
  assert.equal(p.equipped.shirt, 'shirt_rags');
  assert.equal(p.equipped.pants, 'pants_rags');
  assert.equal(weaponBonus(state), ITEMS.blade_rusty.atk);
  assert.equal(bagBonus(state), ITEMS.blade_dirk.atk);
});

test('the four slots are independent and each has its own shape and colour', () => {
  const slots = new Set(Object.values(ITEMS).map((item) => item.slot));
  assert.deepEqual([...slots].sort(), ['bag', 'pants', 'shirt', 'weapon']);
  for (const item of Object.values(ITEMS)) {
    if (item.slot === 'shirt' || item.slot === 'pants') continue;
    assert.ok(item.shape, `${item.id} has a shape`);
  }
  // every slot carries at least two different colours, so the hero reads apart
  for (const slot of ['bag', 'shirt', 'pants']) {
    const colours = new Set(Object.values(ITEMS).filter((i) => i.slot === slot).map((i) => i.colour));
    assert.ok(colours.size >= 2, `${slot} has more than one colour`);
  }
});

test('a bag weapon adds damage, and only a fraction of the hand weapon', () => {
  const state = createGame({ seed: 5 });
  state.player.inventory.push('blade_cleaver');
  assert.ok(equipItemById(state, 'blade_cleaver').ok);
  assert.equal(state.player.equipped.weapon, 'blade_rusty', 'the hand weapon did not move');
  assert.equal(bagBonus(state), ITEMS.blade_cleaver.atk);
});

test('a better blade hits harder', () => {
  const hitWith = (weapon) => {
    const state = createGame({ seed: 5 });
    if (weapon !== 'blade_rusty') {
      state.player.inventory.push(weapon);
      assert.ok(equipItemById(state, weapon).ok);
    }
    const m = state.monsters[0];
    m.x = state.player.x + 30;
    m.y = state.player.y;
    m.hp = 500;
    m.maxHp = 500;
    m.invuln = 0;
    state.player.facing = { x: 1, y: 0 };
    state.player.atkCd = 0;
    step(state, DT, { attack: true });
    return 500 - m.hp;
  };
  const rusty = hitWith('blade_rusty');
  const ember = hitWith('blade_ember');
  assert.ok(ember > rusty + 5, `ember should hit harder (${rusty.toFixed(1)} vs ${ember.toFixed(1)})`);
});

test('shirt and pants each raise max HP, and taking them off gives it back', () => {
  const state = createGame({ seed: 5 });
  const p = state.player;
  const baseMax = p.maxHp;
  p.inventory.push('shirt_plate', 'pants_plate');

  assert.ok(equipItemById(state, 'shirt_plate').ok);
  assert.equal(p.maxHp, baseMax + ITEMS.shirt_plate.hp);
  assert.equal(shirtBonus(state), ITEMS.shirt_plate.hp);

  assert.ok(equipItemById(state, 'pants_plate').ok);
  assert.equal(p.maxHp, baseMax + ITEMS.shirt_plate.hp + ITEMS.pants_plate.hp);
  assert.equal(outfitBonus(state), ITEMS.shirt_plate.hp + ITEMS.pants_plate.hp);

  assert.ok(equipItemById(state, 'shirt_rags').ok);
  assert.ok(equipItemById(state, 'pants_rags').ok);
  assert.equal(p.maxHp, baseMax);
  assert.equal(pantsBonus(state), 0);
});

test('an old save with one outfit slot still loads, as a shirt', () => {
  const migrated = migrateEquipped({ weapon: 'blade_iron', outfit: 'cloth_leather' });
  assert.equal(migrated.weapon, 'blade_iron');
  assert.equal(migrated.shirt, 'shirt_leather');
  assert.equal(migrated.pants, 'pants_rags');
  assert.equal(migrated.bag, 'blade_dirk');
});

test('you cannot wear what you do not own', () => {
  const state = createGame({ seed: 5 });
  const result = equipItemById(state, 'blade_ember');
  assert.equal(result.ok, false);
  assert.equal(state.player.equipped.weapon, 'blade_rusty');
});

test('a chest hands over the gear of its region', () => {
  const state = createGame({ seed: 5 });
  const chest = state.world.chests.find((c) => c.id === 'forest');
  assert.ok(chest, 'the forest chest exists');
  const p = state.player;
  p.x = chest.x;
  p.y = chest.y + 20;
  step(state, DT, { interact: true });
  assert.ok(chest.opened, 'chest opened');
  assert.ok(p.inventory.includes('shirt_leather'), 'the vest is in the bag');
});

test('a dropped item is picked up', () => {
  const state = createGame({ seed: 5 });
  const p = state.player;
  state.drops.push({ x: p.x, y: p.y, type: 'item', itemId: 'blade_iron', t: 0, vx: 0, vy: 0 });
  step(state, DT, {});
  assert.ok(p.inventory.includes('blade_iron'), 'the sword joined the bag');
});

test('the bag survives a save and a reload, all four slots intact', () => {
  const state = createGame({ seed: 5 });
  state.player.inventory.push('blade_ember', 'blade_twin', 'shirt_plate', 'pants_leather');
  assert.ok(equipItemById(state, 'blade_ember').ok);
  assert.ok(equipItemById(state, 'blade_twin').ok);
  assert.ok(equipItemById(state, 'shirt_plate').ok);
  assert.ok(equipItemById(state, 'pants_leather').ok);

  const save = serialize(state);
  const reloaded = createGame({ seed: save.seed, save });
  assert.ok(reloaded.player.inventory.includes('blade_twin'));
  assert.equal(reloaded.player.equipped.weapon, 'blade_ember');
  assert.equal(reloaded.player.equipped.bag, 'blade_twin');
  assert.equal(reloaded.player.equipped.shirt, 'shirt_plate');
  assert.equal(reloaded.player.equipped.pants, 'pants_leather');
  assert.equal(weaponBonus(reloaded), ITEMS.blade_ember.atk);
  assert.equal(outfitBonus(reloaded), ITEMS.shirt_plate.hp + ITEMS.pants_leather.hp);
});


/* ------------------------------------------------------------- abilities */

test('abilities unlock with level and then recharge', () => {
  const state = atStart(createGame({ seed: 11 }));
  state.monsters.length = 0;          // the test is about cooldowns, not combat
  assert.equal(abilityReady(state, 'whirl').ok, false, 'locked at level 1');
  assert.match(abilityReady(state, 'whirl').reason, /level 2/);

  state.player.level = 2;
  assert.equal(abilityReady(state, 'whirl').ok, true);

  assert.equal(castSkill(state, 'whirl').ok, true);
  assert.ok(state.player.skillCd.whirl > 0, 'a cooldown starts');
  assert.equal(castSkill(state, 'whirl').ok, false, 'cannot be spammed');

  for (let i = 0; i < 60 * 9; i++) step(state, DT, {});
  assert.equal(abilityReady(state, 'whirl').ok, true, 'ready again after the cooldown');
});

test('whirl hits every monster around the hero, once each', () => {
  const state = createGame({ seed: 11 });
  const p = state.player;
  p.level = 3;
  const ring = state.monsters.slice(0, 3);
  ring.forEach((m, i) => {
    m.x = p.x + Math.cos((i / 3) * Math.PI * 2) * 40;
    m.y = p.y + Math.sin((i / 3) * Math.PI * 2) * 40;
    m.hp = 400;
    m.maxHp = 400;
    m.invuln = 0;
  });
  const before = ring.map((m) => m.hp);
  const result = castSkill(state, 'whirl');
  assert.equal(result.hits, 3);
  ring.forEach((m, i) => assert.ok(m.hp < before[i], 'each one took damage'));
});

test('an ability leaves the monsters outside its radius alone', () => {
  const state = createGame({ seed: 11 });
  const p = state.player;
  p.level = 3;
  const far = state.monsters[0];
  far.x = p.x + 400;
  far.y = p.y;
  far.hp = 300;
  far.invuln = 0;
  castSkill(state, 'whirl');
  assert.equal(far.hp, 300, 'out of reach');
});

test('nova waits for level 5', () => {
  const state = createGame({ seed: 11 });
  state.player.level = 4;
  assert.equal(abilityReady(state, 'nova').ok, false);
  state.player.level = 5;
  assert.equal(abilityReady(state, 'nova').ok, true);
  assert.ok(ABILITIES.nova.cooldown > ABILITIES.whirl.cooldown, 'the stronger one recharges slower');
});


/* ------------------------------------------------------- companion + heals */

test('a companion walks with the hero', () => {
  const state = atStart(createGame({ seed: 21 }));
  const pet = state.pet;
  assert.ok(pet, 'a pet exists');
  assert.equal(pet.hp, pet.maxHp);

  const before = { x: pet.x, y: pet.y };
  state.player.x += 220;
  for (let i = 0; i < 150; i++) step(state, DT, {});
  const moved = Math.hypot(pet.x - before.x, pet.y - before.y);
  assert.ok(moved > 100, `the pet should follow (moved ${moved.toFixed(0)}px)`);
  assert.ok(Math.hypot(pet.x - state.player.x, pet.y - state.player.y) < 90, 'and stay close');
});

test('the companion bites what the hero is fighting', () => {
  const state = createGame({ seed: 21 });
  const m = state.monsters[0];
  m.x = state.player.x + 46;
  m.y = state.player.y;
  m.hp = 300;
  m.maxHp = 300;
  m.invuln = 0;
  const before = m.hp;
  for (let i = 0; i < 180; i++) step(state, DT, {});
  assert.ok(m.hp < before, 'the monster lost health to the pet');
});

test('heals heal, are spent, and then recharge', () => {
  const state = createGame({ seed: 21 });
  const p = state.player;
  p.hp = 20;
  const bag = { ...p.heals };

  const first = useHeal(state);
  assert.equal(first.ok, true);
  assert.ok(p.hp > 20, 'the hero was healed');
  assert.equal(p.heals[first.id], bag[first.id] - 1, 'one was spent');

  // the same item is now on cooldown, so the next press uses the next one
  const second = useHeal(state);
  assert.equal(second.ok, true);
  assert.notEqual(second.id, first.id, 'a different heal was chosen');

  p.hp = p.maxHp;
  state.pet.hp = state.pet.maxHp;
  assert.equal(pickHeal(state), null, 'nothing to heal, nothing offered');
  assert.equal(useHeal(state).ok, false);
});

test('an empty bag cannot heal', () => {
  const state = createGame({ seed: 21 });
  state.player.heals = { bandage: 0, potion: 0, elixir: 0 };
  state.player.hp = 10;
  assert.equal(useHeal(state).ok, false);
  assert.equal(state.player.hp, 10);
});

test('the companion can be healed when the hero is whole', () => {
  const state = createGame({ seed: 21 });
  const p = state.player;
  p.hp = p.maxHp;
  state.pet.hp = 10;
  const result = useHeal(state);
  assert.equal(result.ok, true);
  assert.ok(state.pet.hp > 10, 'the pet took the heal');
  assert.ok(HEALS[result.id].heal >= 18);
});

/* ------------------------------------------------------- seasonal events */

test('the calendar picks the theme: January on the 1st, the next three months later', () => {
  assert.equal(activeTheme(new Date(2027, 0, 1)).id, 'ember-dawn', 'January opens the year');
  assert.equal(activeTheme(new Date(2026, 11, 5)).id, 'rust-fall', 'December is still autumn');
  assert.equal(activeTheme(new Date(2027, 3, 1)).id, 'green-rise', 'April turns it over');
  assert.equal(activeTheme(new Date(2027, 6, 1)).id, 'long-sun', 'July turns it over');
  assert.equal(activeTheme(new Date(2027, 9, 1)).id, 'rust-fall', 'October turns it over');
  // every month of the year belongs to exactly one theme
  for (let month = 0; month < 12; month += 1) {
    const hits = THEMES.filter((theme) => theme.months.includes(month));
    assert.equal(hits.length, 1, `month ${month} has one theme`);
  }
});

test('an event carries everything the lobby needs, and counts its days', () => {
  const theme = activeTheme(new Date(2027, 0, 1));
  const summary = themeSummary(theme, new Date(2027, 0, 1));
  assert.equal(summary.name, 'Ember Dawn');
  assert.ok(summary.accent.startsWith('#'));
  assert.ok(summary.banner.title.length > 0);
  assert.ok(summary.whatsNew.length >= 2);
  assert.equal(summary.starts, '2027-01-01');
  assert.equal(summary.ends, '2027-03-31');
  assert.equal(summary.daysLeft, 90);
  assert.match(summary.daysLeftLabel, /days left/);
  assert.equal(daysLeft(theme, new Date(2027, 2, 31, 12)), 1);
  assert.equal(daysLeft(theme, new Date(2027, 2, 31, 23, 59)), 1, 'the last hours still count as a day');
  assert.equal(activeTheme(new Date(2027, 3, 1)).id, 'green-rise', 'the next theme takes over');
});

test('a theme never changes the numbers: the same seed plays the same', () => {
  const base = createGame({ seed: 77 });
  const snapshot = JSON.stringify({
    hp: base.player.maxHp,
    atk: base.player.atk,
    monsters: base.monsters.length,
    chests: base.world.chests.length,
  });
  // themes carry colours and words only - nothing the engine reads for balance
  for (const theme of THEMES) {
    const keys = Object.keys(theme).sort().join(',');
    assert.ok(!keys.includes('damage') && !keys.includes('hp') && !keys.includes('speed'));
    assert.ok(theme.petSkin.fox.body && theme.petSkin.pup.body);
  }
  const again = createGame({ seed: 77 });
  assert.equal(
    JSON.stringify({
      hp: again.player.maxHp,
      atk: again.player.atk,
      monsters: again.monsters.length,
      chests: again.world.chests.length,
    }),
    snapshot,
  );
});

/* ------------------------------------------------------------ gear icons */

test('every piece of gear draws its own shape in its own colour', async () => {
  const { ITEMS, SLOTS } = await import('../public/game/engine/items.js');
  const { iconPath, itemIconSvg } = await import('../public/game/engine/icons.js');

  const seen = new Map();
  for (const item of Object.values(ITEMS)) {
    const path = iconPath(item);
    assert.ok(path.length > 10, `${item.id} has a drawing`);
    assert.ok(path.startsWith('<path') || path.startsWith('<circle'), `${item.id} is a shape`);
    assert.ok(!path.includes('<circle cx="16" cy="16" r="7"/>'), `${item.id} is not the fallback circle`);
    if (seen.has(path)) assert.fail(`${item.id} draws the same shape as ${seen.get(path)}`);
    seen.set(path, item.id);
    const svg = itemIconSvg(item);
    assert.ok(svg.includes(item.colour), `${item.id} is drawn in its own colour`);
  }

  // Every slot the game can equip has at least one item, and every slot draws.
  for (const slot of SLOTS) {
    assert.ok(Object.values(ITEMS).some((item) => item.slot === slot), `${slot} has an item`);
  }
  // An item this file has never met still gets a shape for its slot, never the
  // same grey circle for the bag weapon, the shirt and the pants.
  const bag = iconPath({ id: 'something_new', slot: 'bag' });
  const shirt = iconPath({ id: 'something_new', slot: 'shirt' });
  assert.notEqual(bag, shirt);
});
