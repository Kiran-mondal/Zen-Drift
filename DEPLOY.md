# Deploying ZenDrift

Two pieces, and only the first is required:

| Piece | Language | Role |
|---|---|---|
| backend | Python · FastAPI | serves the game, the REST API, the read cache |
| realtime gateway | Go | WebSocket: scores, the leaderboard, and co-op rooms (optional) |

## Vercel (what this repo is set up for)

The repo deploys as-is. `vercel.json` sends every path to `api/index.py`, which is the same
FastAPI app as a serverless function, with `public/` and `backend/` bundled into it.

1. Import the repository in Vercel (framework preset: **Other**).
2. Set `DATABASE_URL` in **Settings → Environment Variables**.
3. Deploy. Check `/api/health` → `{"ok":true,"db":true}`.

That is the whole setup. Two things to know:

- **No live push on Vercel.** Serverless cannot hold a WebSocket, so `/api/config` reports
  `realtime: false`, the client never opens a socket, and every score saves over
  `POST /api/legends`. Nothing is lost; it just is not instant.
- The `vercel.json` shape is the legacy `builds` + `routes` form on purpose — the modern
  `functions` + `rewrites` config failed to build on this project.

## Adding the realtime gateway

Any small host that keeps a process alive (Railway, Render, Fly, a VPS) can run the Go
service. Then point the backend at it:

```bash
# on the host
go build -trimpath -ldflags="-s -w" -o zendrift-realtime ./realtime
PORT=8080 DATABASE_URL="postgresql://…?sslmode=require" ALLOWED_ORIGINS=https://your-domain ./zendrift-realtime
```

Then in Vercel set `WS_PUBLIC_URL=wss://rt.your-domain/ws` and redeploy. `/api/config` starts
returning `realtime: true` and the client switches over with no code change.

The gateway needs the same `DATABASE_URL` as the backend — it writes the scores the backend
reads.

## Co-op: two to four players in one world

Co-op runs on the same gateway as the leaderboard, so a room needs no extra
service. A room holds **four** players; one room is always open, so two
strangers can find each other without swapping a code. A browser keeps one
socket for the Hall of Legends and one for the room, both to the same gateway.

### What the client does

- The lobby's **Co-op** tab makes a room (a four-letter code), joins a code, or
  joins the open room.
- The room hands out a **world seed**. Every player in it generates the same
  terrain from that seed, so two heroes in a room really are in one world and a
  position means the same thing on both screens. Outside a room each run keeps
  its own seed, as before.
- In a run the client sends `move` at **10 Hz**: `x`, `y`, `facing` and `anim`
  (`idle`, `walk`, `attack`).
- Other players are drawn with their name above their head and eased between
  updates, so a 10 Hz feed looks smooth.
- A dropped socket removes the peer from the room and from the screen.
- With no gateway configured (`/api/config` → `realtime: false`) every co-op
  call is a no-op: the game plays exactly as it does alone.
- A free host that has been asleep refuses the socket until it wakes. The client
  keeps retrying for about **ninety seconds** and says "Waking the co-op host"
  while it waits, so the first player after a quiet spell still gets in instead
  of being told co-op is broken.

### Deploy the gateway on Render's free tier

Render's free web service is enough; the binary is small and needs no buildpack
beyond Go. **There is no Dockerfile in this repository and none is needed.**

1. **New → Web Service**, connect this repository.
2. Runtime **Go**, build command `go build -trimpath -ldflags="-s -w" -o zendrift-realtime ./realtime`,
   start command `./zendrift-realtime`.
3. Environment:
   - `DATABASE_URL` — the same Postgres as the backend.
   - `ALLOWED_ORIGINS` — `https://zendrift.quarry.dpdns.org,https://noval-network.vercel.app`
   - `SCORES_PER_MINUTE` — `6` (default).
4. Deploy, then check `https://<service>.onrender.com/healthz` →
   `{"ok":true,"db":true,"coop":true}`. `/healthz` is readiness: it answers
   **503** with `{"status":"no-database"}` until `DATABASE_URL` is set. `/livez`
   is liveness and answers **200** as soon as the process is up, so that is the
   one to point a monitor or a pinger at.
5. In Vercel set **`WS_PUBLIC_URL=wss://<service>.onrender.com/ws`** and
   **`REALTIME_ENABLED=true`**, then redeploy. `/api/config` now reports
   `realtime: true` and the client opens the socket.

`lib/pq` is vendored, so the build needs no module proxy and no `go.sum`.

### Keep it awake

A free Render service sleeps after 15 minutes of quiet. Add the **`/livez`** URL
(for example `https://zendrift-gateway.onrender.com/livez`) as a repository
secret named **`WS_HEALTH_URL`** (Settings → Secrets and variables → Actions) and
`.github/workflows/keepalive.yml` pings it every ten minutes. Until that secret
exists the workflow does nothing and says so. The full story — what GitHub's
scheduler really delivers, and the external pinger that covers the rest — is in
[Keeping the free gateway awake](#keeping-the-free-gateway-awake) at the end of
this file.

## Everything on one server

```bash
# gateway
go build -o zendrift-realtime ./realtime
PORT=8001 DATABASE_URL=… ALLOWED_ORIGINS=https://your-domain ./zendrift-realtime &

# backend + game
pip install -r backend/requirements.txt
PORT=8000 DATABASE_URL=… WS_PUBLIC_URL=wss://your-domain/ws python -m backend.main &
```

Put nginx or Caddy in front for TLS, with `/ws` proxied to the gateway and everything else to
the backend. Telegram Mini Apps require HTTPS.

## Environment variables

| Name | Service | Default | Meaning |
|---|---|---|---|
| `DATABASE_URL` | both | — | Postgres. `sslmode` defaults to `require`; a local server needs `?sslmode=disable`. |
| `SAVE_KEY_SECRET` | backend | — | Seals every saved run with AES-GCM. Any long random string (64 hex characters is ideal). Without it the key is derived from `DATABASE_URL`, which still seals the rows but makes every save unreadable the day that connection string changes — set it once and keep it. |
| `PORT` | each | 8000 / 8080 | HTTP port. A host injects its own. |
| `WS_PUBLIC_URL` | backend | empty | Socket URL handed to the client. Empty = same origin `/ws`. |
| `CACHE_SECONDS` | backend | `2` | Leaderboard read cache. `0` disables. |
| `READ_PER_MINUTE` | backend | `120` | Leaderboard reads per IP. |
| `WRITE_PER_MINUTE` | backend | `20` | REST score posts per IP. |
| `STATIC_DIR` | backend | `public/` | Where the game files live. |
| `REALTIME_ENABLED` | Vercel | `false` | Set `true` once `WS_PUBLIC_URL` points at a live gateway. On the standalone server it defaults to "on when `WS_PUBLIC_URL` is set", so a Python-only deployment never asks the browser for a socket that is not there. |
| `ALLOWED_ORIGINS` | gateway | `*` | Comma-separated origins allowed to open a socket. Name yours in production. |
| `SCORES_PER_MINUTE` | gateway | `6` | Scores per socket per minute. |
| `WS_HEALTH_URL` | GitHub secret | — | The gateway's `/livez`, pinged every ten minutes by the keep-alive workflow. |

## Checking a deployment by hand

`scripts/smoke.mjs` drives the real page in a headless Chromium at 1100x720 and
at 390x844 — sign up, lobby, run, fight, both abilities, heal, the bag, equipping,
the desert and the cave, save and reload — and fails on the first broken step or
console error. It is the fastest answer to "a button does nothing":

```bash
npm run smoke                      # against http://127.0.0.1:8000
node scripts/smoke.mjs https://your-domain.example
```

It needs `puppeteer-core` and a Chromium; point `PUPPETEER_EXECUTABLE_PATH` at
one if the default is not there. The game itself has no dependency on it.

When a player reports dead buttons, compare the build id first: the footer shows
it, `/api/version` returns it as `build`, and both should match the commit on
`main`. A page whose footer names an older build is being served a stale shell
from a proxy, not running old code of yours.

## Notes

- The `legends` and `telemetry_daily` tables are created on first use by the backend; there is no migration step.
- Co-op rooms live in memory on the gateway: restarting it empties them, and the
  clients simply show nobody else until they rejoin.
- If the database is down, the API answers **503** in milliseconds (5 s cooldown between
  reconnect attempts) instead of hanging, and recovers on its own when it comes back.
- The gateway shuts down gracefully on `SIGTERM`; the client reconnects with backoff.
- `lib/pq` is vendored in `third_party/`, so the Go build needs no module proxy.

## Keeping the free gateway awake

A free Render web service stops after **15 minutes without traffic**, and the next
player then waits 30–60 seconds for it to wake. While somebody is connected to the
socket the service counts as busy, so this only bites the first player after a quiet
spell.

The repository carries a scheduled workflow that fixes this for nothing:

1. Deploy the gateway (see above) and note its health URL, for example
   `https://zendrift-gateway.onrender.com/healthz`.
2. GitHub → **Settings → Secrets and variables → Actions → New repository secret**
   → name `WS_HEALTH_URL`, value that URL.
3. Nothing else. `.github/workflows/keepalive.yml` calls it every ten minutes, so
   the service never sees fifteen idle minutes.

Two limits worth knowing, and the first one is bigger than it sounds. GitHub runs
scheduled jobs on a best-effort basis, and it throttles a frequent schedule hard on a
quiet repository: this job asks for every ten minutes and in practice ran about
**twice a day** between 7 and 10 December 2026. A ping every twelve hours does not stop
a fifteen-minute sleep, so treat the workflow as a backstop. It also disables a
schedule in a public repository after 60 days without commits — any push restarts it.

For real coverage use a free external pinger such as cron-job.org: one job on the
`/livez` URL every 10 minutes does what the workflow was meant to do, and it does not
depend on GitHub's scheduler. Keep the workflow as well; it costs nothing.

Only when you want zero cold starts is a paid plan needed (Render Starter). Docker
makes no difference to the sleep policy either way.

## The three harnesses, and what each one proves

| Command | What it drives | Needs |
|---|---|---|
| `npm run smoke` | the real page in a headless Chromium at 1100x720 **and** 390x844: sign up, lobby, run, move, fight, Whirl, Nova, heal, both companions (the fox on desktop, the pup on the phone, each walked with the hero), bag, equip, desert, cave, save and reload, account panel | the backend, a database, a Chromium |
| `npm run verify-api` | every endpoint, then the guards: `/api/diag` verification on, a `tg:` save without initData is 401 and with another id 403, an `acc:` save without its session is 401 and with another session 403, CSP `frame-ancestors`, body caps, rate limits | the backend, a database, `TELEGRAM_BOT_TOKEN` set to any well-formed token |
| `npm run coop` | four browsers in one gateway: create, join by code, the same world seed, one hero's movement on the other's screen, a closed tab leaving cleanly, and two more who both take the open room and meet there | the backend, the gateway, `WS_PUBLIC_URL` pointing at it |

`verify-api` signs its own `initData` with the token it was given, so it works
without a real bot: it is checking the signature path, not Telegram.

Run all three before calling a deploy good. The smoke test names the build id it
loaded, so a stale shell shows up as a build mismatch rather than a mystery.
