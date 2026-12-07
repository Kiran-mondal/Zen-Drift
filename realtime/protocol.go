package main

// The wire protocol between the game client and this gateway. JSON both ways,
// small messages, one connection per player.

// ClientMessage is anything the game sends up.
type ClientMessage struct {
	Type string `json:"type"` // hello | ping | score | room_create | room_join | room_leave | move

	// a finished run
	HeroName   string `json:"heroName"`
	Level      int    `json:"level"`
	RunSeconds int    `json:"runSeconds"`
	Kills      int    `json:"kills"`

	// co-op
	Room   string  `json:"room,omitempty"`
	Name   string  `json:"name,omitempty"`
	X      float64 `json:"x,omitempty"`
	Y      float64 `json:"y,omitempty"`
	Facing string  `json:"facing,omitempty"`
	Anim   string  `json:"anim,omitempty"`

	T int64 `json:"t,omitempty"` // client clock, echoed in pong
}

// ServerMessage is anything the gateway sends down.
type ServerMessage struct {
	Type  string  `json:"type"` // leaderboard | saved | pong | error | room | peer_join | peer_leave | peer_move | room_closed
	Rows  []Entry `json:"rows,omitempty"`
	ID    int64   `json:"id,omitempty"`
	Error string  `json:"error,omitempty"`
	T     int64   `json:"t,omitempty"`

	// co-op
	Code   string      `json:"code,omitempty"`
	Host   bool        `json:"host,omitempty"`
	Seed   int64       `json:"seed,omitempty"` // the world every player in the room generates
	Peers  []peerState `json:"peers,omitempty"`
	Peer   *peerState  `json:"peer,omitempty"`
	PeerID string      `json:"peerId,omitempty"`
	X      float64     `json:"x,omitempty"`
	Y      float64     `json:"y,omitempty"`
	Facing string      `json:"facing,omitempty"`
	Anim   string      `json:"anim,omitempty"`
}
