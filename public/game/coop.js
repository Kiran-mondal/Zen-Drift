// ZenDrift — co-op: two to four heroes in one world.
//
// The Go gateway owns the rooms; this module is the client half. It is
// deliberately quiet: when no gateway is configured (`realtime: false`), or
// the socket never opens, every call is a no-op and the game plays exactly as
// it does alone. Nothing in the run depends on a message arriving.
//
// Wire protocol (JSON, one socket per player):
//   up:   {type:"room_create"} | {type:"room_join", room:"ABCD"}
//         {type:"room_leave"}  | {type:"move", x, y, facing, anim}
//   down: {type:"room", code, peers:[{id,name,x,y,facing,anim}], host}
//         {type:"peer_join", peer} | {type:"peer_leave", id}
//         {type:"peer_move", id, x, y, facing, anim} | {type:"room_closed"}

const MOVE_EVERY_MS = 100; // ~10 Hz, as the brief asks
export const MAX_PEERS = 4;
// 0.5+1+2+4+8x8s of backoff: long enough for a sleeping free host to wake.
const MAX_ATTEMPTS = 12;

export function createCoop(options = {}) {
  const {
    url = '',
    name = 'Wanderer',
    onRoom = () => {},
    onPeers = () => {},
    onNotice = () => {},
    onError = () => {},
  } = options;

  const peers = new Map(); // id -> {id, name, x, y, facing, anim, seen, from:{x,y}}
  let socket = null;
  let code = '';
  let host = false;
  let seed = 0;   // the world this room plays in, handed out by the gateway
  let stopped = true;
  let attempts = 0;
  let lastMove = 0;
  let pending = null;   // an intent sent before the socket was open
  let myName = String(name || 'Wanderer').slice(0, 16);

  function roomState() {
    return { code, host, seed, peers: [...peers.values()], joined: !!code };
  }

  function setPeers() {
    onPeers([...peers.values()]);
    onRoom(roomState());
  }

  function handle(raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    switch (msg.type) {
      case 'room': {
        code = msg.code || '';
        host = !!msg.host;
        seed = Number(msg.seed) || 0;
        peers.clear();
        for (const peer of Array.isArray(msg.peers) ? msg.peers : []) {
          if (peer && peer.id && peers.size < MAX_PEERS - 1) {
            peers.set(peer.id, {
              id: peer.id,
              name: peer.name || 'Wanderer',
              x: Number(peer.x) || 0,
              y: Number(peer.y) || 0,
              facing: peer.facing === 'left' ? 'left' : 'right',
              anim: typeof peer.anim === 'string' ? peer.anim : 'idle',
              from: { x: Number(peer.x) || 0, y: Number(peer.y) || 0 },
              seen: performance.now(),
            });
          }
        }
        setPeers();
        if (code) onNotice(host ? `Room ${code} is open` : `Joined room ${code}`);
        break;
      }
      case 'peer_join': {
        const peer = msg.peer || {};
        if (!peer.id || peer.id === pending?.id) break;
        if (peers.size >= MAX_PEERS - 1) break;
        peers.set(peer.id, {
          id: peer.id,
          name: peer.name || 'Wanderer',
          x: Number(peer.x) || 0,
          y: Number(peer.y) || 0,
          facing: 'right',
          anim: 'idle',
          from: { x: Number(peer.x) || 0, y: Number(peer.y) || 0 },
          seen: performance.now(),
        });
        onNotice(`${peer.name || 'A hero'} joined`);
        setPeers();
        break;
      }
      case 'peer_leave': {
        if (peers.delete(msg.peerId || msg.id)) {
          onNotice('A hero left the room');
          setPeers();
        }
        break;
      }
      case 'peer_move': {
        const peer = peers.get(msg.peerId || msg.id);
        if (!peer) break;
        peer.from = { x: peer.x, y: peer.y };
        peer.x = Number(msg.x) || 0;
        peer.y = Number(msg.y) || 0;
        peer.facing = msg.facing === 'left' ? 'left' : 'right';
        peer.anim = typeof msg.anim === 'string' ? msg.anim : 'idle';
        peer.seen = performance.now();
        break;
      }
      case 'room_closed':
        code = '';
        host = false;
        seed = 0;
        peers.clear();
        setPeers();
        onNotice('The room closed');
        break;
      case 'error':
        onError(msg.error || 'Realtime error');
        break;
      default:
        break;
    }
  }

  function open() {
    if (!url || socket) return;
    try {
      socket = new WebSocket(url);
    } catch {
      socket = null;
      return;
    }
    socket.addEventListener('open', () => {
      attempts = 0;
      try {
        socket.send(JSON.stringify({ type: 'hello' }));
      } catch {
        /* the close handler reconnects */
      }
      if (code) {
        // a dropped socket rejoins the room it was in
        try {
          socket.send(JSON.stringify({ type: 'room_join', room: code, name: myName }));
        } catch {
          /* ignore */
        }
      }
      // a room asked for before the socket opened is sent now
      if (pending) {
        try {
          socket.send(JSON.stringify(pending));
        } catch {
          /* the close handler will retry */
        }
        pending = null;
      }
    });
    socket.addEventListener('message', (event) => handle(event.data));
    socket.addEventListener('close', () => {
      socket = null;
      if (stopped) return;
      attempts += 1;
      // A free host sleeps when nobody is playing, and the first player wakes
      // it: that takes 30-60 seconds, during which the socket is refused. Give
      // up after about ninety seconds, not fifteen, or co-op looks broken to
      // exactly the player who came back to use it.
      if (attempts > MAX_ATTEMPTS) {
        stopped = true;
        code = '';
        peers.clear();
        setPeers();
        onNotice('No co-op host answered — the game plays the same alone');
        return;
      }
      if (attempts === 3) onNotice('Waking the co-op host — this can take a minute');
      setTimeout(open, Math.min(8000, 500 * 2 ** attempts));
    });
    socket.addEventListener('error', () => {});
  }

  function send(payload) {
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    try {
      socket.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  return {
    /** Open the socket (idempotent). Nothing happens without a URL. */
    connect() {
      if (!url) return;
      stopped = false;
      open();
    },
    get enabled() {
      return !!url;
    },
    /** The hero's name, for the peers who see this player. */
    setName(value) {
      const next = String(value || '').slice(0, 16);
      if (next) myName = next;
    },
    get name() {
      return myName;
    },
    get code() {
      return code;
    },
    get host() {
      return host;
    },
    /** The seed of the room's world; 0 when solo. */
    get seed() {
      return seed;
    },
    get joined() {
      return !!code;
    },
    peers() {
      return [...peers.values()];
    },
    /** Make a room and get its code back. */
    create() {
      this.connect();
      const payload = { type: 'room_create', name: myName };
      if (!send(payload)) pending = payload;
      return true;
    },
    /** Join a code, or the one open room when the code is empty. */
    join(room = '') {
      this.connect();
      const wanted = String(room || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
      const payload = { type: 'room_join', room: wanted, name: myName };
      if (!send(payload)) pending = payload;
      return true;
    },
    leave() {
      send({ type: 'room_leave' });
      code = '';
      host = false;
      seed = 0;
      peers.clear();
      setPeers();
    },
    /** Called from the frame loop; the throttle lives here, not there. */
    move(x, y, facing, anim) {
      if (!code) return;
      const now = performance.now();
      if (now - lastMove < MOVE_EVERY_MS) return;
      lastMove = now;
      send({ type: 'move', x: Math.round(x), y: Math.round(y), facing, anim });
    },
    stop() {
      stopped = true;
      if (socket) socket.close();
      socket = null;
    },
  };
}

/** Where a peer is drawn this frame: eased from its last spot to its newest. */
export function peerPosition(peer, now) {
  const age = Math.max(0, Math.min(160, now - (peer.seen || now)));
  const t = age / 160;
  return {
    x: peer.from ? peer.from.x + (peer.x - peer.from.x) * t : peer.x,
    y: peer.from ? peer.from.y + (peer.y - peer.from.y) * t : peer.y,
  };
}
