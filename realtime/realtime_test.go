package main

// Tests for the realtime gateway: the frame codec against the RFC, the
// handshake maths against the RFC's own example, validation, the rate limiter,
// and a full round trip over a real socket (handshake → hello → score →
// broadcast to a second client).

import (
	"bufio"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

/* ------------------------------------------------------------- fake store */

type fakeStore struct {
	entries []Entry
	nextID  int64
	failOn  string
	saved   []Entry
}

func (f *fakeStore) Ping(ctx context.Context) error {
	if f.failOn == "ping" {
		return io.ErrUnexpectedEOF
	}
	return nil
}

func (f *fakeStore) Top(ctx context.Context, limit int) ([]Entry, error) {
	if f.failOn == "top" {
		return nil, io.ErrUnexpectedEOF
	}
	if len(f.entries) > limit {
		return f.entries[:limit], nil
	}
	return f.entries, nil
}

func (f *fakeStore) Save(ctx context.Context, entry Entry) (int64, error) {
	if f.failOn == "save" {
		return 0, io.ErrUnexpectedEOF
	}
	f.nextID++
	f.saved = append(f.saved, entry)
	f.entries = append(f.entries, entry)
	return f.nextID, nil
}

func (f *fakeStore) Close() error { return nil }

func quietLogger() *slog.Logger {
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

/* ------------------------------------------------------------ test client */

// clientFrame builds a masked client frame, the way a browser would.
func clientFrame(opcode int, payload []byte) []byte {
	mask := [4]byte{0x11, 0x22, 0x33, 0x44}
	frame := []byte{0x80 | byte(opcode)}
	length := len(payload)
	switch {
	case length < 126:
		frame = append(frame, 0x80|byte(length))
	case length <= 0xffff:
		frame = append(frame, 0x80|126, byte(length>>8), byte(length))
	default:
		frame = append(frame, 0x80|127)
		ext := make([]byte, 8)
		binary.BigEndian.PutUint64(ext, uint64(length))
		frame = append(frame, ext...)
	}
	frame = append(frame, mask[:]...)
	for i, b := range payload {
		frame = append(frame, b^mask[i%4])
	}
	return frame
}

type testSocket struct {
	conn net.Conn
	br   *bufio.Reader
}

// dialWS performs a real handshake against the httptest server.
// waitForClients blocks until the hub holds want clients, or fails the test.
func waitForClients(t *testing.T, h *hub, want int) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for {
		if got := h.count(); got == want {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("hub has %d clients, want %d", h.count(), want)
		}
		time.Sleep(2 * time.Millisecond)
	}
}

func dialWS(t *testing.T, serverURL string, origin string) *testSocket {
	t.Helper()
	addr := strings.TrimPrefix(serverURL, "http://")
	conn, err := net.DialTimeout("tcp", addr, 3*time.Second)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	request := "GET /ws HTTP/1.1\r\n" +
		"Host: " + addr + "\r\n" +
		"Upgrade: websocket\r\n" +
		"Connection: Upgrade\r\n" +
		"Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
		"Sec-WebSocket-Version: 13\r\n"
	if origin != "" {
		request += "Origin: " + origin + "\r\n"
	}
	request += "\r\n"
	if _, err := conn.Write([]byte(request)); err != nil {
		t.Fatalf("handshake write: %v", err)
	}

	br := bufio.NewReader(conn)
	status, err := br.ReadString('\n')
	if err != nil {
		t.Fatalf("handshake read: %v", err)
	}
	if !strings.Contains(status, "101") {
		t.Fatalf("expected 101 Switching Protocols, got %q", strings.TrimSpace(status))
	}
	for {
		line, err := br.ReadString('\n')
		if err != nil {
			t.Fatalf("handshake headers: %v", err)
		}
		if line == "\r\n" {
			break
		}
	}
	_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
	return &testSocket{conn: conn, br: br}
}

// readServerFrame reads one unmasked server frame.
func (s *testSocket) readServerFrame(t *testing.T) (int, []byte) {
	t.Helper()
	header := make([]byte, 2)
	if _, err := io.ReadFull(s.br, header); err != nil {
		t.Fatalf("read frame header: %v", err)
	}
	opcode := int(header[0] & 0x0f)
	length := int(header[1] & 0x7f)
	switch length {
	case 126:
		ext := make([]byte, 2)
		if _, err := io.ReadFull(s.br, ext); err != nil {
			t.Fatalf("read ext length: %v", err)
		}
		length = int(binary.BigEndian.Uint16(ext))
	case 127:
		ext := make([]byte, 8)
		if _, err := io.ReadFull(s.br, ext); err != nil {
			t.Fatalf("read ext length: %v", err)
		}
		length = int(binary.BigEndian.Uint64(ext))
	}
	payload := make([]byte, length)
	if _, err := io.ReadFull(s.br, payload); err != nil {
		t.Fatalf("read payload: %v", err)
	}
	return opcode, payload
}

// readMessage skips pings and returns the next JSON message.
func (s *testSocket) readMessage(t *testing.T) ServerMessage {
	t.Helper()
	for {
		opcode, payload := s.readServerFrame(t)
		if opcode == opPing || opcode == opPong {
			continue
		}
		var msg ServerMessage
		if err := json.Unmarshal(payload, &msg); err != nil {
			t.Fatalf("bad JSON %q: %v", payload, err)
		}
		return msg
	}
}

func (s *testSocket) send(t *testing.T, payload string) {
	t.Helper()
	if _, err := s.conn.Write(clientFrame(opText, []byte(payload))); err != nil {
		t.Fatalf("send: %v", err)
	}
}

func (s *testSocket) close() { _ = s.conn.Close() }

func newTestGateway(t *testing.T, store Store) (*httptest.Server, *hub) {
	t.Helper()
	h := newHub(store, quietLogger())
	router := newRouter(h, store, quietLogger(), nil, 100)
	server := httptest.NewServer(router)
	t.Cleanup(server.Close)
	return server, h
}

/* ---------------------------------------------------------------- codec */

func TestAcceptKeyMatchesRFCExample(t *testing.T) {
	// RFC 6455 §1.3.
	if got := acceptKey("dGhlIHNhbXBsZSBub25jZQ=="); got != "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=" {
		t.Fatalf("acceptKey = %q", got)
	}
}

func TestReadFrameUnmasksPayload(t *testing.T) {
	server, client := net.Pipe()
	defer server.Close()
	defer client.Close()

	ws := &wsConn{conn: server, br: bufio.NewReader(server)}
	go func() {
		_, _ = client.Write(clientFrame(opText, []byte(`{"type":"hello"}`)))
	}()

	fin, opcode, payload, err := ws.readFrame(maxMessageSize)
	if err != nil {
		t.Fatalf("readFrame: %v", err)
	}
	if !fin || opcode != opText {
		t.Fatalf("fin=%v opcode=%d", fin, opcode)
	}
	if string(payload) != `{"type":"hello"}` {
		t.Fatalf("payload = %q", payload)
	}
}

func TestReadFrameRejectsUnmaskedClientFrame(t *testing.T) {
	server, client := net.Pipe()
	defer server.Close()
	defer client.Close()

	ws := &wsConn{conn: server, br: bufio.NewReader(server)}
	go func() {
		// A server-style (unmasked) frame must be refused.
		_, _ = client.Write([]byte{0x81, 0x02, 'h', 'i'})
	}()

	if _, _, _, err := ws.readFrame(maxMessageSize); err == nil {
		t.Fatal("expected an error for an unmasked client frame")
	}
}

func TestWriteFrameEncodesLengths(t *testing.T) {
	cases := []struct {
		size      int
		wantBytes int // header size
	}{
		{5, 2},
		{200, 4},
		{70000, 10},
	}
	for _, c := range cases {
		server, client := net.Pipe()
		ws := &wsConn{conn: server, br: bufio.NewReader(server)}

		payload := make([]byte, c.size)
		go func() {
			_ = ws.writeText(payload)
		}()

		header := make([]byte, c.wantBytes)
		if _, err := io.ReadFull(client, header); err != nil {
			t.Fatalf("size %d: %v", c.size, err)
		}
		if header[0] != 0x81 {
			t.Fatalf("size %d: first byte = %#x", c.size, header[0])
		}
		rest := make([]byte, c.size)
		if _, err := io.ReadFull(client, rest); err != nil {
			t.Fatalf("size %d payload: %v", c.size, err)
		}
		server.Close()
		client.Close()
	}
}

/* ------------------------------------------------------------ validation */

func TestValidateEntry(t *testing.T) {
	if _, problem := validateEntry("Kiran", 5, 300, 20); problem != "" {
		t.Fatalf("valid entry rejected: %s", problem)
	}
	if entry, _ := validateEntry("  <b>Kiran</b>  ", 5, 300, 20); entry.HeroName != "&lt;b&gt;Kiran&lt;/b&gt;" {
		t.Fatalf("name not escaped: %q", entry.HeroName)
	}

	bad := []struct {
		name       string
		hero       string
		level      int
		runSeconds int
		kills      int
	}{
		{"empty name", "", 2, 10, 1},
		{"long name", "abcdefghijklmnopq", 2, 10, 1},
		{"level zero", "A", 0, 10, 1},
		{"level too high", "A", 100, 10, 1},
		{"negative time", "A", 2, -1, 1},
		{"huge time", "A", 2, 99999, 1},
		{"negative kills", "A", 2, 10, -1},
	}
	for _, c := range bad {
		if _, problem := validateEntry(c.hero, c.level, c.runSeconds, c.kills); problem == "" {
			t.Fatalf("%s should have been rejected", c.name)
		}
	}
}

func TestNormalizeDSN(t *testing.T) {
	cases := map[string]string{
		"postgres://u:p@h:5432/db":                                "postgres://u:p@h:5432/db?sslmode=require",
		"postgresql://u:p@h/db?sslmode=disable":                   "postgresql://u:p@h/db?sslmode=disable",
		"postgres://u:p@h/db?uselibpqcompat=true&sslmode=disable": "postgres://u:p@h/db?sslmode=disable",
	}
	for in, want := range cases {
		got, err := normalizeDSN(in)
		if err != nil {
			t.Fatalf("normalizeDSN(%q): %v", in, err)
		}
		if got != want {
			t.Fatalf("normalizeDSN(%q) = %q, want %q", in, got, want)
		}
	}
	if _, err := normalizeDSN(""); err == nil {
		t.Fatal("empty DSN should fail")
	}
}

func TestLimiterResets(t *testing.T) {
	l := newLimiter(2, 50*time.Millisecond)
	if !l.allow("ip") || !l.allow("ip") {
		t.Fatal("first two should pass")
	}
	if l.allow("ip") {
		t.Fatal("third should be blocked")
	}
	time.Sleep(60 * time.Millisecond)
	if !l.allow("ip") {
		t.Fatal("window should reset")
	}
}

/* -------------------------------------------------------- end to end */

func TestHelloReturnsLeaderboard(t *testing.T) {
	store := &fakeStore{entries: []Entry{{HeroName: "Kiran", Level: 6, RunSeconds: 412, Kills: 37}}}
	server, _ := newTestGateway(t, store)

	socket := dialWS(t, server.URL, "http://localhost:8000")
	defer socket.close()

	socket.send(t, `{"type":"hello"}`)
	msg := socket.readMessage(t)
	if msg.Type != "leaderboard" || len(msg.Rows) != 1 || msg.Rows[0].HeroName != "Kiran" {
		t.Fatalf("unexpected message %+v", msg)
	}
}

func TestScoreIsSavedAndBroadcastToEveryone(t *testing.T) {
	store := &fakeStore{}
	server, h := newTestGateway(t, store)

	player := dialWS(t, server.URL, "http://localhost:8000")
	defer player.close()
	watcher := dialWS(t, server.URL, "http://localhost:8000")
	defer watcher.close()

	// The handshake answers before the handler registers the socket, so a
	// connection is "connected" a moment after its 101. Wait for it rather
	// than racing it: this line is the only reason this test ever flaked.
	waitForClients(t, h, 2)

	player.send(t, `{"type":"score","heroName":"Kiran","level":7,"runSeconds":301,"kills":22}`)

	saved := player.readMessage(t)
	if saved.Type != "saved" || saved.ID == 0 {
		t.Fatalf("expected a saved ack, got %+v", saved)
	}

	// The other player hears about it without asking.
	pushed := watcher.readMessage(t)
	if pushed.Type != "leaderboard" || len(pushed.Rows) != 1 || pushed.Rows[0].HeroName != "Kiran" {
		t.Fatalf("watcher did not get the new leaderboard: %+v", pushed)
	}

	if len(store.saved) != 1 || store.saved[0].RunSeconds != 301 {
		t.Fatalf("store saved %+v", store.saved)
	}
}

func TestInvalidScoreIsRejectedWithoutWriting(t *testing.T) {
	store := &fakeStore{}
	server, _ := newTestGateway(t, store)

	socket := dialWS(t, server.URL, "http://localhost:8000")
	defer socket.close()

	socket.send(t, `{"type":"score","heroName":"A","level":0,"runSeconds":10,"kills":1}`)
	msg := socket.readMessage(t)
	if msg.Type != "error" || msg.Error == "" {
		t.Fatalf("expected an error, got %+v", msg)
	}
	if len(store.saved) != 0 {
		t.Fatalf("invalid score was stored: %+v", store.saved)
	}
}

func TestPingIsEchoed(t *testing.T) {
	server, _ := newTestGateway(t, &fakeStore{})
	socket := dialWS(t, server.URL, "http://localhost:8000")
	defer socket.close()

	socket.send(t, `{"type":"ping","t":1234}`)
	msg := socket.readMessage(t)
	if msg.Type != "pong" || msg.T != 1234 {
		t.Fatalf("unexpected pong %+v", msg)
	}
}

func TestUnknownMessageTypeIsAnError(t *testing.T) {
	server, _ := newTestGateway(t, &fakeStore{})
	socket := dialWS(t, server.URL, "http://localhost:8000")
	defer socket.close()

	socket.send(t, `{"type":"nope"}`)
	if msg := socket.readMessage(t); msg.Type != "error" {
		t.Fatalf("expected error, got %+v", msg)
	}
}

func TestHandshakeRefusesForeignOrigin(t *testing.T) {
	h := newHub(&fakeStore{}, quietLogger())
	router := newRouter(h, &fakeStore{}, quietLogger(), []string{"https://zendrift.example"}, 10)
	server := httptest.NewServer(router)
	defer server.Close()

	addr := strings.TrimPrefix(server.URL, "http://")
	conn, err := net.DialTimeout("tcp", addr, 3*time.Second)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close()

	request := "GET /ws HTTP/1.1\r\nHost: " + addr +
		"\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
		"Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n" +
		"Origin: https://evil.example\r\n\r\n"
	_, _ = conn.Write([]byte(request))

	br := bufio.NewReader(conn)
	status, err := br.ReadString('\n')
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	if !strings.Contains(status, "400") {
		t.Fatalf("expected 400 for a foreign origin, got %q", strings.TrimSpace(status))
	}
}

/* --------------------------------------------------------- lazy store */

func TestLazyStoreRecoversAfterTheDatabaseComesBack(t *testing.T) {
	attempts := 0
	store := newLazyStore("dsn", quietLogger())
	store.cooldown = 0 // retry immediately for the test
	store.connect = func(string, *slog.Logger) (*postgres, error) {
		attempts++
		if attempts < 3 {
			return nil, errors.New("database down")
		}
		return &postgres{}, nil
	}

	if _, err := store.get(); err == nil {
		t.Fatal("first attempt should fail")
	}
	if _, err := store.get(); err == nil {
		t.Fatal("second attempt should fail")
	}
	if _, err := store.get(); err != nil {
		t.Fatalf("third attempt should succeed, got %v", err)
	}
	if attempts != 3 {
		t.Fatalf("connect called %d times, want 3", attempts)
	}
}

func TestLazyStoreHonoursTheCooldown(t *testing.T) {
	attempts := 0
	store := newLazyStore("dsn", quietLogger())
	store.cooldown = time.Minute
	store.connect = func(string, *slog.Logger) (*postgres, error) {
		attempts++
		return nil, errors.New("database down")
	}

	if _, err := store.get(); err == nil {
		t.Fatal("expected a failure")
	}
	if _, err := store.get(); err == nil {
		t.Fatal("expected a failure")
	}
	if attempts != 1 {
		t.Fatalf("connect called %d times inside the cooldown, want 1", attempts)
	}
}

/* ----------------------------------------------------------------- co-op */

// roomOf joins with the given payload and returns the room message.
func roomOf(t *testing.T, socket *testSocket, payload string) ServerMessage {
	t.Helper()
	socket.send(t, payload)
	msg := socket.readMessage(t)
	if msg.Type != "room" {
		t.Fatalf("expected a room message, got %q (%s)", msg.Type, msg.Error)
	}
	return msg
}

func TestTwoPlayersShareARoomAndSeeEachOtherMove(t *testing.T) {
	server, _ := newTestGateway(t, nil)
	host := dialWS(t, server.URL, "https://zendrift.example")
	defer host.close()
	guest := dialWS(t, server.URL, "https://zendrift.example")
	defer guest.close()

	room := roomOf(t, host, `{"type":"room_create","name":"Kiran"}`)
	if len(room.Code) != 4 {
		t.Fatalf("a room code is four characters, got %q", room.Code)
	}
	if !room.Host {
		t.Fatal("the player who made the room is the host")
	}

	// the guest joins and sees the host
	joined := roomOf(t, guest, `{"type":"room_join","room":"`+room.Code+`","name":"Mira"}`)
	if joined.Code != room.Code {
		t.Fatalf("joined %q, wanted %q", joined.Code, room.Code)
	}
	if len(joined.Peers) != 1 || joined.Peers[0].Name != "Kiran" {
		t.Fatalf("the guest should see the host, got %+v", joined.Peers)
	}
	if joined.Host {
		t.Fatal("the guest is not the host")
	}

	// the host is told somebody arrived
	arrival := host.readMessage(t)
	if arrival.Type != "peer_join" || arrival.Peer == nil || arrival.Peer.Name != "Mira" {
		t.Fatalf("expected a peer_join for Mira, got %+v", arrival)
	}

	// a move reaches the other player with its position
	guest.send(t, `{"type":"move","x":640,"y":480,"facing":"left","anim":"walk"}`)
	move := host.readMessage(t)
	if move.Type != "peer_move" {
		t.Fatalf("expected peer_move, got %q", move.Type)
	}
	if move.X != 640 || move.Y != 480 || move.Facing != "left" || move.Anim != "walk" {
		t.Fatalf("move arrived mangled: %+v", move)
	}
	if move.PeerID != arrival.Peer.ID {
		t.Fatalf("move came from %q, expected %q", move.PeerID, arrival.Peer.ID)
	}

	// a dropped peer disappears cleanly
	guest.close()
	left := host.readMessage(t)
	if left.Type != "peer_leave" || left.PeerID != arrival.Peer.ID {
		t.Fatalf("expected peer_leave for %q, got %+v", arrival.Peer.ID, left)
	}
}

func TestEveryPlayerInARoomGetsTheSameWorld(t *testing.T) {
	server, _ := newTestGateway(t, nil)
	host := dialWS(t, server.URL, "https://zendrift.example")
	defer host.close()

	made := roomOf(t, host, `{"type":"room_create","name":"host"}`)
	if made.Seed == 0 {
		t.Fatal("a new room must hand out a world seed")
	}

	guest := dialWS(t, server.URL, "https://zendrift.example")
	defer guest.close()
	joined := roomOf(t, guest, `{"type":"room_join","room":"`+made.Code+`","name":"guest"}`)
	if joined.Seed != made.Seed {
		t.Fatalf("both players must generate the same world: %d vs %d", made.Seed, joined.Seed)
	}

	// a different room is a different world
	other := dialWS(t, server.URL, "https://zendrift.example")
	defer other.close()
	second := roomOf(t, other, `{"type":"room_create","name":"other"}`)
	if second.Seed == made.Seed {
		t.Fatalf("two rooms should not be the same world: %d", second.Seed)
	}
}

func TestTheOpenRoomTakesAStranger(t *testing.T) {
	server, _ := newTestGateway(t, nil)
	first := dialWS(t, server.URL, "https://zendrift.example")
	defer first.close()
	second := dialWS(t, server.URL, "https://zendrift.example")
	defer second.close()

	a := roomOf(t, first, `{"type":"room_join","name":"A"}`)
	b := roomOf(t, second, `{"type":"room_join","name":"B"}`)
	if a.Code != b.Code {
		t.Fatalf("two players asking for the open room should share one: %q vs %q", a.Code, b.Code)
	}
	if len(b.Peers) != 1 {
		t.Fatalf("the second player should see the first, got %+v", b.Peers)
	}
}

func TestARoomHoldsFourAndSaysSo(t *testing.T) {
	server, _ := newTestGateway(t, nil)
	host := dialWS(t, server.URL, "https://zendrift.example")
	defer host.close()
	code := roomOf(t, host, `{"type":"room_create","name":"host"}`).Code

	for i := 0; i < 3; i++ {
		sock := dialWS(t, server.URL, "https://zendrift.example")
		defer sock.close()
		roomOf(t, sock, `{"type":"room_join","room":"`+code+`","name":"p"}`)
	}

	fifth := dialWS(t, server.URL, "https://zendrift.example")
	defer fifth.close()
	fifth.send(t, `{"type":"room_join","room":"`+code+`","name":"late"}`)
	msg := fifth.readMessage(t)
	if msg.Type != "error" || !strings.Contains(msg.Error, "full") {
		t.Fatalf("the fifth player should be turned away, got %+v", msg)
	}
}

func TestJoiningAnUnknownRoomIsAnError(t *testing.T) {
	server, _ := newTestGateway(t, nil)
	sock := dialWS(t, server.URL, "https://zendrift.example")
	defer sock.close()

	sock.send(t, `{"type":"room_join","room":"ZZZZ","name":"x"}`)
	msg := sock.readMessage(t)
	if msg.Type != "error" || !strings.Contains(msg.Error, "No room") {
		t.Fatalf("expected 'No room with that code', got %+v", msg)
	}

	sock.send(t, `{"type":"room_join","room":"a b!","name":"x"}`)
	msg = sock.readMessage(t)
	if msg.Type != "error" {
		t.Fatalf("a malformed code is refused, got %+v", msg)
	}
}

func TestAMoveOutsideARoomIsHarmless(t *testing.T) {
	server, _ := newTestGateway(t, nil)
	sock := dialWS(t, server.URL, "https://zendrift.example")
	defer sock.close()

	sock.send(t, `{"type":"move","x":10,"y":20}`)
	sock.send(t, `{"type":"ping","t":7}`)
	msg := sock.readMessage(t)
	if msg.Type != "pong" || msg.T != 7 {
		t.Fatalf("a move with no room should be ignored, not answered; got %+v", msg)
	}
}

func TestRoomNamesAreTidied(t *testing.T) {
	if got := cleanPeerName("  Kiran\n\t"); got != "Kiran" {
		t.Fatalf("cleanPeerName trimmed to %q", got)
	}
	if got := cleanPeerName(""); got != "Wanderer" {
		t.Fatalf("an empty name becomes Wanderer, got %q", got)
	}
	long := cleanPeerName(strings.Repeat("x", 40))
	if len([]rune(long)) != 16 {
		t.Fatalf("a long name is capped at 16, got %d", len([]rune(long)))
	}
}

/* ------------------------------------------------------------- liveness */

// A free host pings the gateway to keep it awake. That ping must not fail
// because the database has not been wired up yet: /livez answers 200 on a
// gateway with no store, while /healthz stays honest about readiness.
func TestLivenessIgnoresTheDatabase(t *testing.T) {
	h := newHub(nil, quietLogger())
	router := newRouter(h, nil, quietLogger(), nil, 10)
	server := httptest.NewServer(router)
	defer server.Close()

	live, err := http.Get(server.URL + "/livez")
	if err != nil {
		t.Fatalf("livez: %v", err)
	}
	defer live.Body.Close()
	if live.StatusCode != http.StatusOK {
		t.Fatalf("livez status = %d, want 200", live.StatusCode)
	}
	var body map[string]any
	if err := json.NewDecoder(live.Body).Decode(&body); err != nil {
		t.Fatalf("livez body: %v", err)
	}
	if body["ok"] != true || body["coop"] != true {
		t.Fatalf("livez body = %v", body)
	}

	ready, err := http.Get(server.URL + "/healthz")
	if err != nil {
		t.Fatalf("healthz: %v", err)
	}
	defer ready.Body.Close()
	if ready.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("healthz without a database = %d, want 503", ready.StatusCode)
	}
}
