# How ZenDrift is built

Three languages, each doing the job it is best at. This file explains the shape of the
project and why it is that shape — the game itself stays free of all of it.

## The split

```
browser ──► Python (FastAPI) ──► Postgres
   │             ▲  game files, REST, saves, leaderboard
   │             │
   └──► Go (WebSocket) ─────────► Postgres
        the in-game fast path: score in, leaderboard out
```

| Layer | Language | Why there |
|---|---|---|
| Game, rendering, input | JavaScript + Canvas | it has to run in the browser |
| API, static files, saves | Python / FastAPI | the comfortable place for endpoints and validation |
| In-game channel | Go | one socket per player, ~0.5 ms round trip |

The engine (`public/game/engine/`) has no DOM access, so the same rules run under Node in the
test suite. That is why a balance change can be proven before it reaches a player.

## A run, end to end

1. `GET /` → the FastAPI app serves `public/index.html`.
2. The page loads `main.js`, which imports the engine, the renderer, the socket client and
   the Telegram bridge.
3. `GET /api/config` says where the socket lives. No socket (serverless) → the client
   saves over REST instead; nothing else changes.
4. The player moves; `main.js` steps the engine and hands the state to `render.js`.
5. Every 15 seconds, on pause, on a level-up and when the tab is hidden, the run is written
   to `localStorage` and pushed to `PUT /api/save/<player id>`.
6. Winning posts to the Hall of Legends — over the socket when there is one, otherwise
   `POST /api/legends`.
7. Reopening the game restores the local save, or fetches the one for that player id.

## Player identity

| Where the game runs | Player id | What that means |
|---|---|---|
| Inside Telegram | `tg:<telegram user id>` | the same person resumes on any device they open the Mini App from |
| In a browser | `dev:<random id in localStorage>` | each browser keeps its own run |

There is no login. The id is the whole identity, which is why `initData` verification is
the next security step (see `SECURITY.md`).

## Data model

```sql
legends(id, device_id UNIQUE, hero_name, level, run_seconds, kills, created_at)
saves(player_id TEXT PRIMARY KEY, state JSONB, updated_at TIMESTAMPTZ)
```

`saves.state` is the engine's own `serialize()` output: position, stats, level, gold,
potions, chests opened, boss flag. The server never interprets it, so the engine can grow
without a migration.

## Decisions worth knowing

- **Two entrypoints, one app.** `api/index.py` (serverless) and `backend/main.py` (a
  process) both call `create_app()`. The API behaves the same on Vercel and on a server.
- **The gateway is optional.** `/api/config` reports `realtime: false` when there is no
  socket host; the client then never opens one. The game plays identically either way.
- **The WebSocket is written against RFC 6455 by hand** (~230 lines) so the Go binary has
  no dependency beyond the vendored `lib/pq`.
- **A dead database is a 503, not a 500.** Three-second connect timeout, two attempts, five
  seconds of cooldown, then fail fast — and recover on its own when the database returns.
- **The page shell is never cached.** `no-store` on the HTML (browser and CDN) so a deploy
  is visible immediately; assets keep a day of cache.
- **The asset query string is the release number** (`/main.js?v=2.7.0`). Assets are cached
  for a day, so bumping the query with every deploy is what stops a phone running last
  release's JavaScript against this release's HTML.
- **No build step.** No bundler, no transpiler, no `node_modules` in the browser path.

## Tests

| Suite | Command | Covers |
|---|---|---|
| Engine | `node --test test/` | combat, AI, levelling, boss, save/load, world generation |
| API | `python -m pytest backend/tests -q` | routes, validation, rate limits, saves, failure modes |
| Gateway | `go test ./realtime/...` | frame codec, handshake, broadcast, lazy store |
