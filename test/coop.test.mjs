// The co-op client, without a browser: the parts that do not need a socket to
// open. A fake WebSocket lets a test speak the gateway's protocol by hand.

import test from 'node:test';
import assert from 'node:assert/strict';

import { createCoop, peerPosition, MAX_PEERS } from '../public/game/coop.js';

/** A socket that records what the client sends and replays what a peer says. */
class FakeSocket {
  constructor(url) {
    this.url = url;
    this.sent = [];
    this.listeners = {};
    this.readyState = 0;
    FakeSocket.last = this;
    setTimeout(() => {
      this.readyState = 1;
      this.emit('open', {});
    }, 0);
  }

  addEventListener(type, fn) {
    (this.listeners[type] = this.listeners[type] || []).push(fn);
  }

  emit(type, event) {
    for (const fn of this.listeners[type] || []) fn(event);
  }

  send(payload) {
    this.sent.push(JSON.parse(payload));
  }

  close() {
    this.readyState = 3;
  }

  /** What the gateway would push down. */
  say(message) {
    this.emit('message', { data: JSON.stringify(message) });
  }
}

FakeSocket.OPEN = 1;

globalThis.WebSocket = FakeSocket;

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

function connected(options = {}) {
  const coop = createCoop({ url: 'ws://test/ws', name: 'Aarav', ...options });
  coop.connect();
  return coop;
}

test('with no gateway the client is inert and never opens a socket', () => {
  FakeSocket.last = null;
  const coop = createCoop({ url: '' });
  coop.connect();
  coop.move(10, 10, 'right', 'walk');
  assert.equal(coop.enabled, false);
  assert.equal(FakeSocket.last, null, 'no socket was made');
  assert.deepEqual(coop.peers(), []);
});

test('a room hands back its code, its seed and the hero as host', async () => {
  const coop = connected();
  await tick();
  coop.create();
  assert.deepEqual(FakeSocket.last.sent.at(-1), { type: 'room_create', name: 'Aarav' });
  FakeSocket.last.say({ type: 'room', code: 'AB12', host: true, seed: 4242, peers: [] });
  assert.equal(coop.code, 'AB12');
  assert.equal(coop.host, true);
  assert.equal(coop.seed, 4242, 'every player generates the same world');
});

test('the room holds at most four heroes: three peers beside you', async () => {
  const coop = connected();
  await tick();
  coop.create();
  const sock = FakeSocket.last;
  sock.say({ type: 'room', code: 'AB12', host: true, seed: 1, peers: [] });
  for (let i = 0; i < 8; i += 1) {
    sock.say({ type: 'peer_join', peer: { id: 'p' + i, name: 'Hero' + i, x: i, y: 0 } });
  }
  assert.equal(coop.peers().length, MAX_PEERS - 1, 'four in the world means three peers');
});

test('a peer that leaves is gone, and its name with it', async () => {
  const coop = connected();
  await tick();
  coop.create();
  const sock = FakeSocket.last;
  sock.say({ type: 'room', code: 'AB12', host: true, seed: 1, peers: [] });
  sock.say({ type: 'peer_join', peer: { id: 'p1', name: 'Meera', x: 5, y: 6 } });
  assert.equal(coop.peers().length, 1);
  sock.say({ type: 'peer_leave', peerId: 'p1' });
  assert.deepEqual(coop.peers(), []);
});

test('a move carries x, y, facing and animation, and only about ten a second', async () => {
  const coop = connected();
  await tick();
  coop.create();
  const sock = FakeSocket.last;
  sock.say({ type: 'room', code: 'AB12', host: true, seed: 1, peers: [] });
  sock.sent.length = 0;
  // the throttle measures from process start, so let the first window pass
  await new Promise((resolve) => setTimeout(resolve, 150));

  coop.move(100, 200, 'left', 'walk');
  for (let i = 0; i < 20; i += 1) coop.move(101 + i, 200, 'left', 'walk');
  const moves = sock.sent.filter((m) => m.type === 'move');
  assert.equal(moves.length, 1, 'twenty calls in one tick are one message');
  assert.deepEqual(moves[0], { type: 'move', x: 100, y: 200, facing: 'left', anim: 'walk' });
});

test('a peer is drawn between its last two positions, never snapping', () => {
  const peer = { x: 100, y: 0, from: { x: 0, y: 0 }, seen: 1000 };
  assert.equal(peerPosition(peer, 1000).x, 0, 'the newest point starts where it came from');
  assert.ok(peerPosition(peer, 1080).x > 40 && peerPosition(peer, 1080).x < 60, 'half way at half the time');
  assert.equal(peerPosition(peer, 1200).x, 100, 'and arrives');
  assert.equal(peerPosition(peer, 9999).x, 100, 'a stale update does not overshoot');
});

test('leaving clears the room, the seed and every peer', async () => {
  const coop = connected();
  await tick();
  coop.create();
  const sock = FakeSocket.last;
  sock.say({ type: 'room', code: 'AB12', host: false, seed: 9, peers: [{ id: 'p1', name: 'Meera' }] });
  assert.equal(coop.code, 'AB12');
  coop.leave();
  assert.equal(coop.code, '');
  assert.equal(coop.seed, 0);
  assert.deepEqual(coop.peers(), []);
  assert.equal(sock.sent.at(-1).type, 'room_leave');
});

test('a room that closes empties itself', async () => {
  const coop = connected();
  await tick();
  coop.create();
  const sock = FakeSocket.last;
  sock.say({ type: 'room', code: 'AB12', host: true, seed: 3, peers: [{ id: 'p1', name: 'Meera' }] });
  sock.say({ type: 'room_closed' });
  assert.equal(coop.code, '');
  assert.deepEqual(coop.peers(), []);
});
