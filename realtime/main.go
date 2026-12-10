// ZenDrift — realtime gateway.
//
// The Python backend owns the HTTP API and the game files. This service owns
// the one thing HTTP is bad at: the in-game loop. Each player holds a single
// WebSocket, sends their finished run over it (no new connection, no TLS
// handshake), and every connected client gets the updated Hall of Legends
// pushed to it immediately.
//
// Zero dependencies beyond the vendored lib/pq, one static binary.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"runtime"
)

func envInt(key string, def int) int {
	if raw := os.Getenv(key); raw != "" {
		if value, err := strconv.Atoi(raw); err == nil && value > 0 {
			return value
		}
	}
	return def
}

func envList(key string) []string {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return nil
	}
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		if trimmed := strings.TrimSpace(part); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

func main() {
	logger := slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))

	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}

	var store Store
	if url := os.Getenv("DATABASE_URL"); url != "" {
		// Lazy: a database that is asleep at boot must not disable the gateway
		// for its whole lifetime.
		lazy := newLazyStore(url, logger)
		store = lazy
		defer lazy.Close()
	} else {
		logger.Warn("DATABASE_URL is not set — the gateway will not store scores")
	}

	h := newHub(store, logger)
	origins := envList("ALLOWED_ORIGINS")
	scoresPerMinute := envInt("SCORES_PER_MINUTE", 6)

	mux := newRouter(h, store, logger, origins, scoresPerMinute)

	server := &http.Server{
		Addr:              ":" + port,
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
		// No ReadTimeout/WriteTimeout: a WebSocket is a long-lived connection.
		IdleTimeout: 120 * time.Second,
	}

	go func() {
		logger.Info("ZenDrift realtime gateway listening", "addr", "ws://localhost:"+port+"/ws", "clients", h.count())
		if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Error("server stopped", "err", err)
			os.Exit(1)
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	<-stop

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = server.Shutdown(ctx)
	logger.Info("stopped")
}

// newRouter wires the gateway routes; the tests mount it on httptest.
func newRouter(h *hub, store Store, logger *slog.Logger, origins []string, scoresPerMinute int) http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /ws", func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrade(w, r, origins)
		if err != nil {
			logger.Warn("handshake refused", "err", err, "origin", r.Header.Get("Origin"))
			http.Error(w, "websocket upgrade required", http.StatusBadRequest)
			return
		}
		c := &client{
			ws:     conn,
			hub:    h,
			send:   make(chan []byte, 16),
			ip:     clientIP(r),
			scores: newLimiter(scoresPerMinute, time.Minute),
			// 30 moves a second is three times what a client sends, so a
			// honest player never touches it and a flood is cut off.
			moves:  newLimiter(30, time.Second),
			store:  store,
			log:    logger,
			origin: r.Header.Get("Origin"),
			id:     newPeerID(),
			name:   "Wanderer",
		}
		h.add(c)
		go c.writeLoop()
		c.readLoop()
	})

	// Liveness: is this process up and able to hold a room? It never touches
	// the database, so it answers 200 even before DATABASE_URL is set. The
	// keep-alive ping uses this one; /healthz below is readiness.
	mux.HandleFunc("GET /livez", func(w http.ResponseWriter, r *http.Request) {
		rooms, players := h.rooms.counts()
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":      true,
			"coop":    true,
			"clients": h.count(),
			"rooms":   rooms,
			"players": players,
		})
	})

	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		status := "ok"
		code := http.StatusOK
		db := false
		if store == nil {
			status, code = "no-database", http.StatusServiceUnavailable
		} else {
			ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
			err := store.Ping(ctx)
			cancel()
			if err != nil {
				status, code = "db-down", http.StatusServiceUnavailable
			} else {
				db = true
			}
		}
		rooms, players := h.rooms.counts()
		writeJSON(w, code, map[string]any{
			"ok":      code == http.StatusOK,
			"db":      db,
			"status":  status,
			"clients": h.count(),
			"rooms":   rooms,
			"players": players,
			"coop":    true,
		})
	})

	mux.HandleFunc("GET /api/version", func(w http.ResponseWriter, r *http.Request) {
		rooms, players := h.rooms.counts()
		writeJSON(w, http.StatusOK, map[string]any{
			"server":  "go-realtime",
			"go":      goVersion(),
			"clients": h.count(),
			"rooms":   rooms,
			"players": players,
			"coop":    true,
		})
	})

	return mux
}

func goVersion() string { return runtime.Version() }

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

// clientIP trusts the first hop of X-Forwarded-For, which is what every
// reverse proxy in front of this service writes.
func clientIP(r *http.Request) string {
	if forwarded := r.Header.Get("X-Forwarded-For"); forwarded != "" {
		if first, _, ok := strings.Cut(forwarded, ","); ok {
			return strings.TrimSpace(first)
		}
		return strings.TrimSpace(forwarded)
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}
