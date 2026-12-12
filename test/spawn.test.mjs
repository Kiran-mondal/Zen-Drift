import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame } from '../public/game/engine/game.js';

test('a run starts somewhere new each time', () => {
  const spots = new Set();
  for (let seed = 1; seed <= 12; seed += 1) {
    const s = createGame({ seed });
    spots.add(`${Math.round(s.player.x / 64)}:${Math.round(s.player.y / 64)}`);
  }
  assert.ok(spots.size >= 6, `spawns should vary, saw ${spots.size} of 12`);
});

test('the hero wakes on open ground, never inside rock', () => {
  for (let seed = 1; seed <= 10; seed += 1) {
    const s = createGame({ seed });
    const p = s.player;
    assert.ok(p.x > 0 && p.y > 0, 'the hero has a position');
    const tile = Math.floor(p.x / 32) + Math.floor(p.y / 32) * 96;
    assert.equal(s.world.solid[tile], 0, `seed ${seed} spawned inside a wall`);
  }
});

test('nothing is waiting within reach when the run begins', () => {
  for (let seed = 1; seed <= 8; seed += 1) {
    const s = createGame({ seed });
    for (const m of s.monsters) {
      const d = Math.hypot(m.x - s.player.x, m.y - s.player.y);
      assert.ok(d > 150, `seed ${seed}: a monster started ${Math.round(d)}px away`);
    }
  }
});

test('co-op friends do not wake on the same tile', () => {
  // The room's seed is shared, so the spawn would be shared too. Two different
  // shifts must land in two different places, both on open ground.
  const a = createGame({ seed: 4242, spawnShift: { x: 44, y: 0 } });
  const b = createGame({ seed: 4242, spawnShift: { x: -44, y: 0 } });
  const apart = Math.hypot(a.player.x - b.player.x, a.player.y - b.player.y);
  assert.ok(apart > 40, `two co-op heroes started ${Math.round(apart)}px apart`);
  for (const s of [a, b]) {
    const tile = Math.floor(s.player.x / 32) + Math.floor(s.player.y / 32) * 96;
    assert.equal(s.world.solid[tile], 0, 'a shifted spawn landed inside a wall');
  }
});

test('a solo run is unchanged by the co-op spawn rule', () => {
  const plain = createGame({ seed: 777 });
  const zero = createGame({ seed: 777, spawnShift: null });
  assert.equal(plain.player.x, zero.player.x);
  assert.equal(plain.player.y, zero.player.y);
});
