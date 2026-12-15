# Security and data handling

What ZenDrift stores, what protects it, and what it deliberately does not do. Nothing in
this file is shown inside the game — the player never sees a banner, a cookie notice or a
login wall.

## What is stored

| Data | Where | Why |
|---|---|---|
| Run progress (level, HP, position, gold, kills, chests opened) | `saves` table, keyed by `tg:<telegram id>`, `acc:<account id>` or `dev:<random id>` | so a run survives a reload, and a Telegram user keeps it across devices |
| Hall of Legends entries (player name, level, run time, kills) | `legends` table | the public leaderboard |
| Email and a password hash (only if you make an account) | `accounts` table | signing in on a second device. The password is hashed (PBKDF2); the email is stored lower-cased and is never shown in the game |
| Session tokens | `sessions` table (SHA-256 of the token) | keeps you signed in; the raw token never leaves the browser |
| Daily usage counts | `telemetry_daily` table | see "Usage counts" below |
| Player name, device id, the chosen hero | the browser's `localStorage` | prefills the name field, keeps the layout |

There are three ways to be somebody: a Telegram user id when the game runs inside Telegram,
an email account, or a random device id in the browser. No phone number, no payment data,
no advertising identifier.

## What protects it

- **HTTPS everywhere.** Vercel terminates TLS; the client never talks plain HTTP.
- **Parameterised SQL.** Every query is parameterised (`psycopg` on the Python side,
  `lib/pq` on the Go side). No string-built SQL anywhere.
- **Input validation.** Player ids must match `^(tg|dev):[A-Za-z0-9_-]{1,64}$`; names are
  length-checked, control characters stripped and HTML-escaped; numbers are range-checked;
  request bodies are capped (8 KB for a leaderboard entry, 16 KB for a save).
- **Rate limits.** Per IP: 120 reads and 20 writes a minute on the API, 6 scores a minute
  per socket on the gateway.
- **Accounts are separated.** An `acc:` save is readable only with the session token it was
  created with: no token is 401, somebody else's token is 403. The same check guards profiles
  and saves. Passwords are hashed with PBKDF2-SHA256 and a per-account salt; the token is 32
  random bytes, stored only as its SHA-256 digest, and expires.
- **Saves are sealed at rest.** A saved run is written as AES-GCM, not readable JSON, with
  the key from `SAVE_KEY_SECRET` (stretched with SHA-256). Without that variable the key is
  derived from `DATABASE_URL` instead, which still seals the row but ties every save to one
  connection string: changing the database URL would make every existing save unreadable.
  Set `SAVE_KEY_SECRET` to a long random string and keep it.
- **Telegram identity is verified.** Inside Telegram every save request carries the
  signed `initData`; the server checks the HMAC-SHA256 signature with the bot token, reads
  the user id from *that* payload, and refuses a save that belongs to anyone else (401/403).
  Set `TELEGRAM_BOT_TOKEN` on the server to switch it on.
- **Security headers on every response.** A strict `Content-Security-Policy` (self, plus
  telegram.org for the SDK), `nosniff`, a referrer policy and a permissions policy that
  turns off camera, microphone and location.
- **Co-op rooms hold nothing personal.** A room stores a display name, a position and a
  facing for at most four sockets, in memory, and forgets them when the socket closes or the
  gateway restarts. Moves are capped at 30 a second per socket. Nothing about a room is
  written to the database.
- **No secrets in the client.** The only thing the browser is told is where the socket
  lives (`/api/config`). `DATABASE_URL` stays in the server environment.
- **Small surface.** No file uploads, no user-generated HTML. Two third-party scripts, both named
  in the CSP: Telegram's own SDK inside Telegram, and Microsoft Clarity on the game page
  (session analytics, its own cookies, no ad targeting). Nothing else loads, and the game runs
  with both blocked.
- **Recovery over failure.** If the database is unreachable the API answers 503 in
  milliseconds rather than hanging, and reconnects on its own.

## Usage counts (telemetry)

The game counts how it is used, without counting people. A small POST
(`/api/telemetry`) carries a **slice** of the sitting — everything since the last
report, flushed about once a minute and once more when the tab closes — so a long
session is not capped at its first minute and no minute is counted twice:

| Field | Example | Notes |
|---|---|---|
| `features` | `{"run_start": 3, "lobby_store": 1}` | how often each named feature was used |
| `sessionSeconds` | `61` | length of this slice, in seconds |
| `ttffMs` | `380` | time to the first frame |
| `loadFailures` / `networkErrors` | `0` / `2` | counts, not messages |
| `deviceClass` | `phone` | coarse: phone, tablet, laptop, desktop, narrow — sent once per visit |
| `version` | `v3.0.0` | which build |

The server adds each field into one row per day and metric (`telemetry_daily`). There is no
per-player row, no cookie, no identifier of any kind, and no IP stored — the rate limiter
keeps an IP in memory for a minute and then forgets it. A report that carries anything else
(an id, a name, a negative or oversized number) is refused with 400, and the body is capped
at 4 KB. The read side, `/api/telemetry/summary?days=7`, returns the daily totals and is
rate-limited like every other read.

## Known limits — stated plainly

1. **Verification is only as good as the token.** With `TELEGRAM_BOT_TOKEN` unset the
   server cannot verify anything and falls back to the id the page sends. Check
   `/api/version` → `telegramVerified: true` to confirm it is on.
2. **Browser saves are per-device and unauthenticated.** A `dev:` save is protected only by
   its random id, which is 32 hex characters. A `tg:` save always needs a valid signature; an
   `acc:` save always needs its session.
3. **The leaderboard is client-trusted.** A determined player can post an impossible run
   time. There is no server-side replay check.
4. **Rate limits are per instance.** On serverless they reset with a cold start; they stop
   accidents, not attacks.
5. **Deployment protection is off.** Old deployment URLs stay reachable until they are
   deleted in Vercel.

## Reporting a problem

Open an issue at <https://github.com/Kiran-mondal/Zen-Drift/issues> with the steps to
reproduce. Please do not test against the live site with automated tools; a local copy
behaves the same.
