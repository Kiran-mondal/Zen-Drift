// Zen Drift — world generation and tile collision.
//
// The map is one continuous 96x72 tile world (3072x2304 px) built from a seed,
// so the same seed always gives the same landscape. No DOM here: this module is
// imported by the game engine in the browser and by the tests under Node.

export const TILE = 32;
export const MAP_W = 96;
export const MAP_H = 72;

export const T = {
  WATER: 0,
  SAND: 1,
  GRASS: 2,
  DIRT: 3,
  FOREST: 4,
  MARSH: 5,
  STONE: 6,
  RUIN: 7,
  EMBER: 8,
  WALL: 9,
  LAVA: 10,
  DESERT: 11,
  CAVE: 12,
};

export const SOLID_TILES = new Set([T.WATER, T.WALL, T.LAVA]);

export const REGIONS = [
  { key: 'ember', name: 'Ember Reach', x: 64, y: 2, w: 30, h: 22, base: T.EMBER },
  { key: 'forest', name: 'Whisperwood', x: 2, y: 2, w: 32, h: 26, base: T.FOREST },
  { key: 'marsh', name: 'Sunken Marsh', x: 2, y: 42, w: 32, h: 28, base: T.MARSH },
  { key: 'ruins', name: 'Ashen Ruins', x: 60, y: 30, w: 34, h: 26, base: T.RUIN },
  { key: 'lake', name: 'Mirror Lake', x: 54, y: 56, w: 34, h: 14, base: T.WATER },
  { key: 'desert', name: 'Sunscar Desert', x: 34, y: 44, w: 18, h: 14, base: T.DESERT },
  { key: 'cave', name: 'Hollow Deep', x: 36, y: 8, w: 16, h: 14, base: T.CAVE },
  { key: 'plains', name: 'Greenreach', x: 0, y: 0, w: MAP_W, h: MAP_H, base: T.GRASS },
];

/** The boss arena sits in the north-east corner of Ember Reach. */
export const ARENA = { cx: 78, cy: 13, r: 8, gateY: 22 };

/* ------------------------------------------------------------------ noise */

export function makeRng(seed = 1) {
  let a = seed >>> 0;
  return function rng() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(x, y, seed) {
  let h = (x * 374761393 + y * 668265263 + seed * 362437) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const smooth = (t) => t * t * (3 - 2 * t);

/** Value noise in [0,1) on a coarse grid, bilinearly smoothed. */
export function noise(x, y, scale, seed) {
  const gx = x / scale;
  const gy = y / scale;
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const fx = smooth(gx - x0);
  const fy = smooth(gy - y0);
  const a = hash2(x0, y0, seed);
  const b = hash2(x0 + 1, y0, seed);
  const c = hash2(x0, y0 + 1, seed);
  const d = hash2(x0 + 1, y0 + 1, seed);
  const top = a + (b - a) * fx;
  const bottom = c + (d - c) * fx;
  return top + (bottom - top) * fy;
}

/* ----------------------------------------------------------------- world */

export function regionAt(tx, ty) {
  for (const region of REGIONS) {
    if (tx >= region.x && tx < region.x + region.w && ty >= region.y && ty < region.y + region.h) {
      return region;
    }
  }
  return REGIONS[REGIONS.length - 1];
}

export function generateWorld(seed = 1) {
  const rng = makeRng(seed);
  const tiles = new Uint8Array(MAP_W * MAP_H);
  const solid = new Uint8Array(MAP_W * MAP_H);
  const decor = [];
  const blockers = [];
  const chests = [];

  const idx = (x, y) => y * MAP_W + x;
  const setTile = (x, y, t) => {
    if (x < 0 || y < 0 || x >= MAP_W || y >= MAP_H) return;
    tiles[idx(x, y)] = t;
  };

  // 1. Base tile per region, with a noisy edge so borders are not straight lines.
  for (let y = 0; y < MAP_H; y++) {
    for (let x = 0; x < MAP_W; x++) {
      const region = regionAt(x, y);
      let tile = region.base;
      const n = noise(x, y, 6, seed);
      if (region.key === 'plains') {
        // Greenreach is grassland and nothing else: no forest patch, no dirt
        // patch. A biome is a place with one ground; the other regions each
        // bring their own, and a second one bleeding in is what made the
        // starting field look like a mix rather than a field.
        tile = T.GRASS;
      } else if (region.key === 'forest') {
        if (n > 0.78) tile = T.DIRT;
      } else if (region.key === 'marsh') {
        if (n > 0.66) tile = T.WATER;
        else if (n < 0.3) tile = T.SAND;
      } else if (region.key === 'ruins') {
        if (n > 0.7) tile = T.STONE;
        else if (n < 0.22) tile = T.DIRT;
      } else if (region.key === 'ember') {
        if (n > 0.76) tile = T.LAVA;
        else if (n < 0.24) tile = T.STONE;
      } else if (region.key === 'lake') {
        tile = n > 0.86 ? T.SAND : T.WATER;
      } else if (region.key === 'desert') {
        if (n > 0.74) tile = T.SAND;
        else if (n < 0.22) tile = T.DIRT;
      } else if (region.key === 'cave') {
        if (n > 0.7) tile = T.STONE;
        else if (n < 0.16) tile = T.DIRT;
      }
      setTile(x, y, tile);
    }
  }

  // 2. Lake gets a sand shore.
  const lake = REGIONS.find((r) => r.key === 'lake');
  for (let y = lake.y - 2; y < lake.y + lake.h + 2; y++) {
    for (let x = lake.x - 2; x < lake.x + lake.w + 2; x++) {
      const inside =
        x >= lake.x && x < lake.x + lake.w && y >= lake.y && y < lake.y + lake.h;
      if (inside) {
        setTile(x, y, noise(x, y, 4, seed + 9) > 0.82 ? T.SAND : T.WATER);
      } else if (x >= 0 && y >= 0 && x < MAP_W && y < MAP_H) {
        setTile(x, y, T.SAND);
      }
    }
  }

  // 3. Mountain wall around the whole map.
  for (let x = 0; x < MAP_W; x++) {
    for (let t = 0; t < 2; t++) {
      setTile(x, t, T.WALL);
      setTile(x, MAP_H - 1 - t, T.WALL);
    }
  }
  for (let y = 0; y < MAP_H; y++) {
    for (let t = 0; t < 2; t++) {
      setTile(t, y, T.WALL);
      setTile(MAP_W - 1 - t, y, T.WALL);
    }
  }

  // 4. Boss arena: round ember floor, ring of pillars, one gate in the south.
  for (let y = ARENA.cy - ARENA.r - 2; y <= ARENA.cy + ARENA.r + 2; y++) {
    for (let x = ARENA.cx - ARENA.r - 2; x <= ARENA.cx + ARENA.r + 2; x++) {
      const d = Math.hypot(x - ARENA.cx, y - ARENA.cy);
      if (d <= ARENA.r) setTile(x, y, d > ARENA.r - 1.2 ? T.STONE : T.EMBER);
    }
  }

  // 5. Solid pass.
  for (let y = 0; y < MAP_H; y++) {
    for (let x = 0; x < MAP_W; x++) {
      solid[idx(x, y)] = SOLID_TILES.has(tiles[idx(x, y)]) ? 1 : 0;
    }
  }

  const isArena = (tx, ty) => Math.hypot(tx - ARENA.cx, ty - ARENA.cy) <= ARENA.r + 1.5;
  const isNearStart = (tx, ty) => Math.hypot(tx - 46, ty - 34) < 11;

  const free = (tx, ty) => {
    if (tx < 3 || ty < 3 || tx > MAP_W - 4 || ty > MAP_H - 4) return false;
    return solid[idx(tx, ty)] === 0;
  };

  // 6. Props. Solid ones also block movement.
  const addProp = (type, tx, ty, extra = {}) => {
    const x = tx * TILE + TILE / 2;
    const y = ty * TILE + TILE / 2;
    const prop = { type, x, y, ...extra };
    decor.push(prop);
    if (extra.solid) blockers.push({ x, y, r: extra.r || 14, prop });
    return prop;
  };

  for (let y = 3; y < MAP_H - 3; y++) {
    for (let x = 3; x < MAP_W - 3; x++) {
      if (!free(x, y) || isArena(x, y) || isNearStart(x, y)) continue;
      const region = regionAt(x, y);
      const n = hash2(x, y, seed + 31);
      const tile = tiles[idx(x, y)];

      if (region.key === 'forest' && tile === T.FOREST) {
        if (n > 0.55) addProp('tree', x, y, { solid: true, r: 15, size: 0.8 + n * 0.5 });
        else if (n < 0.08) addProp('bush', x, y, { size: 0.8 + n });
      } else if (region.key === 'desert') {
        if (tile === T.DESERT && n > 0.66) addProp('cactus', x, y, { solid: true, r: 11, size: 0.85 + n * 0.4 });
        else if (n < 0.1) addProp('rock', x, y, { solid: true, r: 12, size: 0.7 + n * 3 });
      } else if (region.key === 'cave') {
        if (tile === T.CAVE && n > 0.62) addProp('stalagmite', x, y, { solid: true, r: 10, size: 0.8 + n * 0.6 });
        else if (n < 0.05) addProp('crystal', x, y, { solid: true, r: 12, size: 0.7 + n * 4 });
      } else if (region.key === 'plains') {
        // a lone tree here and there is a prop, not a forest: the tile under it
        // is still grass. The forest patch that used to sit here was a second
        // biome inside the grassland.
        if (n > 0.982) addProp('tree', x, y, { solid: true, r: 14, size: 0.8 + n * 0.4 });
        else if (n > 0.955) addProp('rock', x, y, { solid: true, r: 13, size: 0.7 + n * 0.3 });
        else if (n < 0.05) addProp('bush', x, y, { size: 0.7 + n });
      } else if (region.key === 'marsh') {
        if (n > 0.86) addProp('reed', x, y, { size: 0.8 + n * 0.4 });
        else if (n < 0.06) addProp('rock', x, y, { solid: true, r: 12, size: 0.6 + n });
      } else if (region.key === 'ruins') {
        if (n > 0.9) addProp('pillar', x, y, { solid: true, r: 15, size: 0.9 + n * 0.3 });
        else if (n > 0.84) addProp('rubble', x, y, { size: 0.7 + n });
      } else if (region.key === 'ember') {
        if (n > 0.86) addProp('crystal', x, y, { solid: true, r: 14, size: 0.8 + n * 0.4 });
        else if (n < 0.06) addProp('emberrock', x, y, { size: 0.7 + n });
      } else if (region.key === 'lake') {
        if (n > 0.93 && tile === T.SAND) addProp('reed', x, y, { size: 0.7 + n * 0.3 });
      }
    }
  }

  // Arena pillars on the ring, leaving a gate gap to the south.
  for (let i = 0; i < 18; i++) {
    const a = (i / 18) * Math.PI * 2;
    if (Math.abs(a - Math.PI / 2) < 0.32) continue; // gate gap
    const tx = Math.round(ARENA.cx + Math.cos(a) * (ARENA.r + 0.6));
    const ty = Math.round(ARENA.cy + Math.sin(a) * (ARENA.r + 0.6));
    addProp('pillar', tx, ty, { solid: true, r: 15, size: 1.1, ember: true });
  }

  // The sealed gate: blocks the arena until the player is strong enough.
  const gateX = (ARENA.cx + 0.5) * TILE;
  const gateY = (ARENA.cy + ARENA.r + 1) * TILE;
  const gate = { type: 'gate', x: gateX, y: gateY, solid: true, r: 26 };
  decor.push(gate);
  const gateBlocker = { x: gateX, y: gateY, r: 26, prop: gate };
  blockers.push(gateBlocker);

  // 7. Chests: one per region, each with a fixed reward.
  const chestSpots = [
    { region: 'forest', tx: 12, ty: 20, loot: { gold: 25, potions: 2 } },
    { region: 'marsh', tx: 16, ty: 58, loot: { gold: 35, potions: 2, upgrade: 'atk' } },
    { region: 'ruins', tx: 72, ty: 40, loot: { gold: 45, potions: 3 } },
    { region: 'ember', tx: 66, ty: 8, loot: { gold: 60, potions: 3, upgrade: 'maxHp' } },
  ];
  for (const spot of chestSpots) {
    let { tx, ty } = spot;
    // Nudge onto walkable ground if noise put a lake or wall there.
    let guard = 0;
    while (!free(tx, ty) && guard < 200) {
      tx += guard % 3 === 0 ? 1 : -1;
      ty += guard % 5 === 0 ? 1 : 0;
      guard++;
    }
    const chest = { id: spot.region, type: 'chest', x: tx * TILE + 16, y: ty * TILE + 16, opened: false, loot: spot.loot, r: 13 };
    chests.push(chest);
    decor.push(chest);
    blockers.push({ x: chest.x, y: chest.y, r: 13, prop: chest });
  }

  // 8. Monster spawn points, weighted per region.
  const spawnTable = {
    forest: [['wolf', 3], ['slime', 3]],
    marsh: [['slime', 3], ['wraith', 2]],
    ruins: [['skeleton', 3], ['golem', 1]],
    ember: [['wraith', 2], ['golem', 2], ['skeleton', 1]],
    plains: [['slime', 4], ['wolf', 1]],
    lake: [['slime', 2]],
    desert: [['skeleton', 2], ['slime', 2]],
    cave: [['golem', 2], ['wraith', 2]],
  };
  const spawns = [];
  const pickType = (list, roll) => {
    const total = list.reduce((sum, item) => sum + item[1], 0);
    let acc = roll * total;
    for (const [type, weight] of list) {
      acc -= weight;
      if (acc <= 0) return type;
    }
    return list[0][0];
  };

  const spawnRng = makeRng(seed + 777);
  for (let i = 0; i < 46; i++) {
    const tx = 4 + Math.floor(spawnRng() * (MAP_W - 8));
    const ty = 4 + Math.floor(spawnRng() * (MAP_H - 8));
    if (!free(tx, ty) || isArena(tx, ty) || isNearStart(tx, ty)) continue;
    const region = regionAt(tx, ty);
    const table = spawnTable[region.key];
    if (!table) continue;
    spawns.push({
      type: pickType(table, spawnRng()),
      x: tx * TILE + 16,
      y: ty * TILE + 16,
      region: region.key,
      timer: 0,
    });
  }

  // Wildlife: harmless creatures that give the map a pulse. They never attack.
  const draftWorld = { w: MAP_W, h: MAP_H, tiles, solid, blockers };
  const wildlife = [];
  const spawnWildlife = (type, regionKey, count) => {
    const region = REGIONS.find((r) => r.key === regionKey);
    if (!region) return;
    let placed = 0;
    let tries = 0;
    while (placed < count && tries < count * 80) {
      tries += 1;
      const tx = region.x + 2 + Math.floor(spawnRng() * Math.max(1, region.w - 4));
      const ty = region.y + 2 + Math.floor(spawnRng() * Math.max(1, region.h - 4));
      if (!free(tx, ty) || isArena(tx, ty) || isNearStart(tx, ty)) continue;
      // The creature's body has to fit: a free tile next to a tree still
      // leaves it wedged, and a wedged deer can never run.
      const px = tx * TILE + 16;
      const py = ty * TILE + 16;
      if (circleBlocked({ ...draftWorld, w: MAP_W, h: MAP_H }, px, py, 12)) continue;
      wildlife.push({
        type,
        x: tx * TILE + 16,
        y: ty * TILE + 16,
        home: { x: tx * TILE + 16, y: ty * TILE + 16 },
        phase: spawnRng() * Math.PI * 2,
      });
      placed += 1;
    }
  };

  spawnWildlife('deer', 'forest', 7);
  spawnWildlife('deer', 'plains', 5);
  spawnWildlife('deer', 'desert', 2);
  spawnWildlife('boar', 'marsh', 4);
  spawnWildlife('bird', 'plains', 9);
  spawnWildlife('bird', 'desert', 3);

  const startTile = { tx: 46, ty: 34 };
  const world = {
    seed,
    w: MAP_W,
    h: MAP_H,
    tiles,
    solid,
    decor,
    blockers,
    chests,
    spawns,
    wildlife,
    gateBlocker,
    start: { x: startTile.tx * TILE + 16, y: startTile.ty * TILE + 16 },
    boss: { x: ARENA.cx * TILE, y: (ARENA.cy - 2) * TILE },
    arena: ARENA,
    regionAt,
  };
  return world;
}

/* ------------------------------------------------------------- collision */

export function tileAt(world, tx, ty) {
  if (tx < 0 || ty < 0 || tx >= world.w || ty >= world.h) return T.WALL;
  return world.tiles[ty * world.w + tx];
}

export function tileSolid(world, tx, ty) {
  if (tx < 0 || ty < 0 || tx >= world.w || ty >= world.h) return true;
  return world.solid[ty * world.w + tx] === 1;
}

function circleHitsRect(cx, cy, r, rx, ry, rw, rh) {
  const nx = Math.max(rx, Math.min(cx, rx + rw));
  const ny = Math.max(ry, Math.min(cy, ry + rh));
  const dx = cx - nx;
  const dy = cy - ny;
  return dx * dx + dy * dy < r * r;
}

/** True when a circle at (x,y) overlaps a solid tile or a blocking prop. */
export function circleBlocked(world, x, y, r) {
  const minX = Math.floor((x - r) / TILE);
  const maxX = Math.floor((x + r) / TILE);
  const minY = Math.floor((y - r) / TILE);
  const maxY = Math.floor((y + r) / TILE);
  for (let ty = minY; ty <= maxY; ty++) {
    for (let tx = minX; tx <= maxX; tx++) {
      if (!tileSolid(world, tx, ty)) continue;
      if (circleHitsRect(x, y, r, tx * TILE, ty * TILE, TILE, TILE)) return true;
    }
  }
  for (const b of world.blockers) {
    if (b.prop && b.prop.disabled) continue;
    const dx = x - b.x;
    const dy = y - b.y;
    if (dx * dx + dy * dy < (r + b.r) * (r + b.r)) return true;
  }
  return false;
}

/** Move a circle, sliding along walls one axis at a time. */
export function moveCircle(world, entity, dx, dy) {
  let moved = false;
  if (dx !== 0) {
    const nx = entity.x + dx;
    if (!circleBlocked(world, nx, entity.y, entity.r)) {
      entity.x = nx;
      moved = true;
    }
  }
  if (dy !== 0) {
    const ny = entity.y + dy;
    if (!circleBlocked(world, entity.x, ny, entity.r)) {
      entity.y = ny;
      moved = true;
    }
  }
  entity.x = Math.max(TILE, Math.min(world.w * TILE - TILE, entity.x));
  entity.y = Math.max(TILE, Math.min(world.h * TILE - TILE, entity.y));
  return moved;
}

/** Nearest walkable position to (x,y), searching outwards in tile steps. */
export function findOpenSpot(world, x, y, r = 12) {
  if (!circleBlocked(world, x, y, r)) return { x, y };
  for (let ring = 1; ring <= 12; ring++) {
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const nx = x + Math.cos(a) * ring * TILE;
      const ny = y + Math.sin(a) * ring * TILE;
      if (nx < TILE || ny < TILE || nx > world.w * TILE - TILE || ny > world.h * TILE - TILE) continue;
      if (!circleBlocked(world, nx, ny, r)) return { x: nx, y: ny };
    }
  }
  return { x: world.start.x, y: world.start.y };
}
