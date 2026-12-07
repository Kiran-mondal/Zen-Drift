package main

// Co-op rooms: two to four heroes in one world.
//
// The gateway is a relay, not an authority. A room holds at most four players,
// remembers only where each one said they were, and forwards a move to the
// other three. The world itself is generated from a seed on each client, so a
// move is a position — not a simulation step — and a dropped socket simply
// removes a peer from the room.
//
// One room is always "open": a player who asks to join with no code lands in
// it, so two strangers can find each other without exchanging anything.

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"math/big"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	maxRoomPeers  = 4
	roomCodeLen   = 4
	roomIdleLimit = 6 * time.Hour
)

// codeAlphabet leaves out the characters people misread (0/O, 1/I/L).
const codeAlphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"

// peerState is one player's last known place in the world.
type peerState struct {
	ID     string  `json:"id"`
	Name   string  `json:"name"`
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	Facing string  `json:"facing"`
	Anim   string  `json:"anim"`

	joinedAt time.Time
}

type room struct {
	code    string
	open    bool
	seed    int64 // one world for everybody in the room
	members map[*client]*peerState
	created time.Time
}

func (r *room) snapshot(except *client) []peerState {
	out := make([]peerState, 0, len(r.members))
	for c, peer := range r.members {
		if c == except {
			continue
		}
		out = append(out, *peer)
	}
	return out
}

func (r *room) full() bool { return len(r.members) >= maxRoomPeers }

// roomSet owns every room. One mutex is enough: a move is a map read and a
// marshal, and four players per room is not a hot path.
type roomSet struct {
	mu       sync.Mutex
	rooms    map[string]*room
	openCode string
}

func newRoomSet() *roomSet {
	return &roomSet{rooms: make(map[string]*room)}
}

// newRoomSeed picks the world the room plays in. Every client generates its
// terrain from this number, so two players in one room are in one world.
func newRoomSeed() int64 {
	n, err := rand.Int(rand.Reader, big.NewInt(900000))
	if err != nil {
		return time.Now().UnixNano() % 900000
	}
	return n.Int64() + 1013
}

// newPeerID is a short, unguessable handle for one socket.
func newPeerID() string {
	buf := make([]byte, 6)
	if _, err := rand.Read(buf); err != nil {
		return "peer" + strconv.FormatInt(time.Now().UnixNano()%1000000, 36)
	}
	return hex.EncodeToString(buf)
}

func newRoomCode() string {
	out := make([]byte, roomCodeLen)
	for i := range out {
		n, err := rand.Int(rand.Reader, big.NewInt(int64(len(codeAlphabet))))
		if err != nil {
			out[i] = codeAlphabet[i%len(codeAlphabet)]
			continue
		}
		out[i] = codeAlphabet[n.Int64()]
	}
	return string(out)
}

// create makes a private room and puts c in it as the host.
func (rs *roomSet) create(c *client) *room {
	rs.mu.Lock()
	defer rs.mu.Unlock()

	rs.leaveLocked(c)

	code := newRoomCode()
	for rs.rooms[code] != nil {
		code = newRoomCode()
	}
	r := &room{code: code, seed: newRoomSeed(), members: make(map[*client]*peerState), created: time.Now()}
	rs.rooms[code] = r
	rs.joinLocked(r, c)
	return r
}

// join puts c in a named room, or in the open room when the code is empty.
// A request for the open room when there is none makes one.
func (rs *roomSet) join(c *client, code string) (*room, string) {
	rs.mu.Lock()
	defer rs.mu.Unlock()

	code = strings.ToUpper(strings.TrimSpace(code))
	if code != "" && (len(code) > 6 || strings.Trim(code, codeAlphabet) != "") {
		return nil, "That is not a room code"
	}

	rs.leaveLocked(c)

	if code == "" {
		if r := rs.rooms[rs.openCode]; r != nil && !r.full() {
			rs.joinLocked(r, c)
			return r, ""
		}
		open := &room{code: newRoomCode(), open: true, seed: newRoomSeed(), members: make(map[*client]*peerState), created: time.Now()}
		rs.rooms[open.code] = open
		rs.openCode = open.code
		rs.joinLocked(open, c)
		return open, ""
	}

	r := rs.rooms[code]
	if r == nil {
		return nil, "No room with that code"
	}
	if r.full() {
		return nil, "That room is full"
	}
	rs.joinLocked(r, c)
	return r, ""
}

func (rs *roomSet) joinLocked(r *room, c *client) {
	if c.room != nil {
		return
	}
	peer := &peerState{ID: c.id, Name: c.name, Facing: "right", Anim: "idle", joinedAt: time.Now()}
	if c.peer != nil {
		peer.X, peer.Y = c.peer.X, c.peer.Y
	}
	r.members[c] = peer
	c.room = r
	c.peer = peer
}

// leave takes c out of its room and tells the rest. It is safe to call twice.
func (rs *roomSet) leave(c *client) {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	rs.leaveLocked(c)
}

func (rs *roomSet) leaveLocked(c *client) {
	r := c.room
	if r == nil {
		return
	}
	delete(r.members, c)
	c.room = nil
	c.peer = nil

	if len(r.members) == 0 {
		delete(rs.rooms, r.code)
		if rs.openCode == r.code {
			rs.openCode = ""
		}
		return
	}
	// tell whoever is left, outside the lock would be nicer, but four peers
	// and a buffered channel make it a non-issue.
	for other := range r.members {
		other.hub.sendJSON(other, ServerMessage{Type: "peer_leave", PeerID: c.id})
	}
}

// move records where c says it is and forwards it to the rest of the room.
// Returns false when c is not in a room.
func (rs *roomSet) move(c *client, x, y float64, facing, anim string) bool {
	rs.mu.Lock()
	r := c.room
	if r == nil || c.peer == nil {
		rs.mu.Unlock()
		return false
	}
	peer := c.peer
	peer.X, peer.Y = x, y
	if facing != "left" {
		facing = "right"
	}
	peer.Facing = facing
	if anim != "walk" && anim != "attack" {
		anim = "idle"
	}
	peer.Anim = anim

	targets := make([]*client, 0, len(r.members)-1)
	for other := range r.members {
		if other != c {
			targets = append(targets, other)
		}
	}
	rs.mu.Unlock()

	payload, err := json.Marshal(ServerMessage{
		Type: "peer_move", PeerID: peer.ID, X: peer.X, Y: peer.Y,
		Facing: peer.Facing, Anim: peer.Anim,
	})
	if err != nil {
		return true
	}
	for _, other := range targets {
		select {
		case other.send <- payload:
		default:
		}
	}
	return true
}

// cleanPeerName keeps a name short, printable and never empty.
func cleanPeerName(raw string) string {
	name := strings.TrimSpace(raw)
	out := make([]rune, 0, 16)
	for _, r := range name {
		if r < 32 || r == 127 {
			continue
		}
		out = append(out, r)
		if len(out) == 16 {
			break
		}
	}
	if len(out) == 0 {
		return "Wanderer"
	}
	return string(out)
}

// roomMessage is what a joiner (and everyone already inside) is told.
func roomMessage(r *room, c *client) ServerMessage {
	return ServerMessage{
		Type:  "room",
		Code:  r.code,
		Host:  len(r.members) > 0 && r.members[c] != nil && r.hostIs(c),
		Seed:  r.seed,
		Peers: r.snapshot(c),
	}
}

func (r *room) hostIs(c *client) bool {
	// The host is whoever made the room: the earliest member still inside.
	var first *client
	var at time.Time
	for member, peer := range r.members {
		if first == nil {
			first, at = member, peer.joinedAt
			continue
		}
		if peer.joinedAt.Before(at) {
			first, at = member, peer.joinedAt
		}
	}
	return first == c
}

// roomCounts is what /healthz and /api/version report.
func (rs *roomSet) counts() (rooms int, players int) {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	for _, r := range rs.rooms {
		rooms++
		players += len(r.members)
	}
	return rooms, players
}
