"""ZenDrift — Python backend.

Owns the HTTP side of the game: the static files, the Hall of Legends REST API
and the runtime config the client needs to find the realtime gateway.

The in-game fast path lives in the Go gateway (realtime/); this service is the
one that survives a restart of that gateway, serves the game itself, and is the
source of truth for reads.
"""

from __future__ import annotations

import asyncio
import html
import json
import math
import base64
import mimetypes
import os
import re
import hashlib
import hmac
import secrets
import time
import unicodedata
from pathlib import Path
from datetime import datetime, timezone
from dataclasses import dataclass, field
from typing import Any, Iterable

from fastapi import FastAPI, Request
from starlette.responses import Response
from fastapi.responses import FileResponse, HTMLResponse, PlainTextResponse

from .auth import (
    AuthError,
    check_password,
    hash_identity,
    hash_password,
    new_player_id,
    new_token,
    normalise_email,
    salted_identity,
    verify_salted_identity,
    session_window,
    token_digest,
    verify_password,
)
from .names import NameTaken, clean_name
from .google_auth import GoogleAuthError, google_claims, google_exchange
from .telegram_bot import bot_send, handle_update
from .telegram import InitDataError, player_id_from, sign, verify_login_widget
from starlette.exceptions import HTTPException as StarletteHTTPException
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from fastapi.responses import RedirectResponse
from urllib.parse import quote, urlencode

class DatabaseUnavailable(RuntimeError):
    """The database cannot be reached right now — a 503, not a bug."""


MAX_BODY_BYTES = 8 * 1024
TELEMETRY_MAX_BYTES = 4 * 1024
TELEMETRY_READS_PER_MINUTE = 30
TOP_LIMIT = 10
# `public` is what players get; `beta` is the same code with the work in
# progress switched on. One variable decides which deployment is which.
CHANNEL = (os.getenv("CHANNEL") or "public").strip().lower()
SERVER_NAME = "python-fastapi"
# Who a save may belong to: a Telegram id, a device, an email account, a Google
# id. Anything else is not a player, and is refused before it reaches the store.
SAVE_ID_RULE = re.compile(r"^(tg|dev|acc|g):[A-Za-z0-9_-]{1,64}$")

VERSION = "3.0.0"

# Every deploy gets its own asset URL. Vercel sets the commit; locally fall back
# to the mtime of the main script so a restart also busts the cache.
def _build_id() -> str:
    sha = (os.getenv("VERCEL_GIT_COMMIT_SHA") or "").strip()
    if sha:
        return sha[:8]
    try:
        return str(int(Path(__file__).resolve().parent.parent.joinpath("public", "main.js").stat().st_mtime))[-8:]
    except OSError:
        return "dev"


BUILD_ID = _build_id()

STARTED_AT = time.time()


# --------------------------------------------------------------------------- #
# Validation — mirrors the Go gateway so both paths reject the same payloads.
# --------------------------------------------------------------------------- #

@dataclass(frozen=True)
class Entry:
    hero_name: str
    level: int
    run_seconds: int
    kills: int

    def as_dict(self) -> dict[str, Any]:
        return {
            "hero_name": self.hero_name,
            "level": self.level,
            "run_seconds": self.run_seconds,
            "kills": self.kills,
        }


def clean_hero_name(raw: Any) -> tuple[str | None, str]:
    """Trim, drop control characters, cap at 16, escape for storage."""
    if not isinstance(raw, str):
        return None, "Name must be 1-16 characters"
    cleaned = "".join(ch for ch in raw.strip() if unicodedata.category(ch) != "Cc")
    if not 1 <= len(cleaned) <= 16:
        return None, "Name must be 1-16 characters"
    return html.escape(cleaned), ""


def validate_entry(
    hero_name: Any, level: Any, run_seconds: Any, kills: Any
) -> tuple[Entry | None, str]:
    """Return (entry, "") or (None, reason). Same rules as the Go service."""
    if not isinstance(hero_name, str):
        return None, "Hero name must be 1-16 characters"

    cleaned = "".join(
        ch for ch in hero_name.strip() if unicodedata.category(ch) != "Cc"
    )
    if not 1 <= len(cleaned) <= 16:
        return None, "Hero name must be 1-16 characters"

    # bool is a subclass of int in Python; a JSON true must not count as 1.
    for value in (level, run_seconds, kills):
        if isinstance(value, bool) or not isinstance(value, int):
            return None, "Invalid payload structure"

    if not 1 <= level <= 99:
        return None, "Invalid level"
    if not 0 <= run_seconds <= 86400:
        return None, "Invalid run time"
    if not 0 <= kills <= 100000:
        return None, "Invalid kill count"

    return Entry(html.escape(cleaned), level, run_seconds, kills), ""


TELEMETRY_NAME = re.compile(r"^[a-z][a-z0-9_]{0,31}$")
DEVICE_CLASSES = {"phone", "tablet", "desktop", "laptop", "narrow"}
TELEMETRY_KEYS = {
    "features", "sessionSeconds", "ttffMs", "loadFailures", "networkErrors",
    "deviceClass", "version",
}


def validate_telemetry(payload: Any) -> tuple[list[tuple[str, int]] | None, str]:
    """Turn one small report into (metric, amount) rows — or say why not.

    Nothing here can identify a person: counts, durations and a device class.
    """
    if not isinstance(payload, dict):
        return None, "Invalid payload structure"
    if set(payload) - TELEMETRY_KEYS:
        return None, "Invalid payload structure"

    features = payload.get("features") or {}
    if not isinstance(features, dict) or len(features) > 24:
        return None, "Invalid payload structure"

    items: list[tuple[str, int]] = []
    for name, count in features.items():
        if not isinstance(name, str) or not TELEMETRY_NAME.match(name):
            return None, "Invalid payload structure"
        if isinstance(count, bool) or not isinstance(count, int) or not 0 <= count <= 100000:
            return None, "Invalid payload structure"
        if count:
            items.append((f"feature:{name}", count))

    def number(key: str, high: int) -> int | None:
        value = payload.get(key, 0)
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            return None
        if value < 0 or value > high:
            return None
        return int(value)

    for key, high in (("sessionSeconds", 86400), ("ttffMs", 120000),
                      ("loadFailures", 1000), ("networkErrors", 1000)):
        value = number(key, high)
        if value is None:
            return None, "Invalid payload structure"
        if value:
            items.append((key, value))

    device = payload.get("deviceClass")
    if device is not None:
        if not isinstance(device, str) or device not in DEVICE_CLASSES:
            return None, "Invalid payload structure"
        items.append((f"device:{device}", 1))

    version = payload.get("version")
    if version is not None and (not isinstance(version, str) or len(version) > 16):
        return None, "Invalid payload structure"

    if len(items) > 32:
        return None, "Invalid payload structure"
    return items, ""


# --------------------------------------------------------------------------- #
# Rate limiting — a fixed window per client IP, same shape as the Go limiter.
# --------------------------------------------------------------------------- #

@dataclass
class _Window:
    count: int
    reset: float


@dataclass
class Limiter:
    limit: int
    period: float
    hits: dict[str, _Window] = field(default_factory=dict)
    last_sweep: float = field(default_factory=time.monotonic)

    def allow(self, key: str) -> bool:
        now = time.monotonic()
        if now - self.last_sweep >= self.period:
            self.hits = {k: w for k, w in self.hits.items() if w.reset > now}
            self.last_sweep = now

        window = self.hits.get(key)
        if window is None or now >= window.reset:
            self.hits[key] = _Window(1, now + self.period)
            return True
        if window.count >= self.limit:
            return False
        window.count += 1
        return True


class CachedStore:
    """Wraps a store and remembers the top list briefly.

    The Hall of Legends is read on every title screen and after every run, but
    it only changes when somebody wins. A two-second cache turns the read path
    into a dictionary lookup, and a write invalidates it immediately, so nobody
    ever sees a stale list after their own run.
    """

    def __init__(self, store: Any, ttl: float = 2.0) -> None:
        self.store = store
        self.ttl = ttl
        self._rows: list[Entry] | None = None
        self._at = 0.0

    def __getattr__(self, name: str) -> Any:
        """Anything this wrapper does not cache is the store's own business.

        Without this, every new method on the store - identities, bot chats -
        raised AttributeError here and became a 500 for the player.
        """
        return getattr(self.store, name)

    def ping(self) -> None:
        self.store.ping()

    def top(self, limit: int = 10) -> list[Entry]:
        now = time.monotonic()
        if self._rows is not None and now - self._at < self.ttl:
            return self._rows[:limit]
        rows = self.store.top(limit)
        self._rows = rows
        self._at = now
        return rows

    def save(self, entry: Entry) -> int:
        new_id = self.store.save(entry)
        self._rows = None  # the next read goes to the database
        return new_id

    def load_save(self, player_id: str) -> dict | None:
        return self.store.load_save(player_id)

    def store_save(self, player_id: str, state: dict) -> None:
        self.store.store_save(player_id, state)

    # Telemetry is a write, never a read from cache.
    def bump_telemetry(self, day: Any, items: list[tuple[str, int]]) -> None:
        self.store.bump_telemetry(day, items)

    def telemetry_summary(self, days: int = 7) -> list[dict]:
        return self.store.telemetry_summary(days)

    def load_profile(self, player_id: str) -> dict | None:
        return self.store.load_profile(player_id)

    def create_profile(self, player_id: str, hero_name: str, gender: str) -> bool:
        return self.store.create_profile(player_id, hero_name, gender)

    def rename_profile(self, player_id: str, hero_name: str) -> bool:
        return self.store.rename_profile(player_id, hero_name)

    # Accounts and sessions go straight through: they must never be answered
    # from a cache. (Forgetting these is what made registration return 500.)
    def create_account(self, *args: Any, **kwargs: Any) -> bool:
        return self.store.create_account(*args, **kwargs)

    def account_by_identifier(self, identifier: str) -> dict | None:
        return self.store.account_by_identifier(identifier)

    def account_by_player(self, player_id: str) -> dict | None:
        return self.store.account_by_player(player_id)

    def create_session(self, *args: Any, **kwargs: Any) -> None:
        return self.store.create_session(*args, **kwargs)

    def session_player(self, token_hash: str) -> str | None:
        return self.store.session_player(token_hash)

    def delete_session(self, token_hash: str) -> None:
        return self.store.delete_session(token_hash)

    def close(self) -> None:
        self.store.close()


def client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()
    real_ip = request.headers.get("x-real-ip")
    if real_ip:
        return real_ip.strip()
    return request.client.host if request.client else "unknown"


# --------------------------------------------------------------------------- #
# App
# --------------------------------------------------------------------------- #

def google_redirect_uri(request: Any) -> str:
    """The exact URL Google must return to - it must match the console byte for byte."""
    base = (os.getenv("PUBLIC_GAME_URL") or "").strip().rstrip("/")
    if not base:
        base = str(request.base_url).rstrip("/")
    return f"{base}/api/auth/google/callback"


def link_state(player_id: str, secret: str) -> str:
    """A player id Google will hand back, signed so nobody can swap it."""
    body = f"link.{player_id}"
    mac = hmac.new(secret.encode("utf-8"), body.encode("utf-8"), hashlib.sha256).hexdigest()[:32]
    return f"{body}.{mac}"


def read_link_state(state: str, secret: str) -> str | None:
    """The player id inside a link state, or None if it was tampered with."""
    parts = (state or "").split(".")
    if len(parts) != 3 or parts[0] != "link":
        return None
    player_id, mac = parts[1], parts[2]
    want = hmac.new(secret.encode("utf-8"), f"link.{player_id}".encode("utf-8"), hashlib.sha256).hexdigest()[:32]
    return player_id if secrets.compare_digest(mac, want) else None


def resolve_player(current, identity: str, email: str | None = None) -> str | None:
    """Which player this sign-in belongs to.

    A player is not an email or a Telegram id; those are ways of proving who you
    are. So an identity already on file wins, then an account with the same
    email, and only when neither exists is a new player made.
    """
    known = current.identity_player(identity)
    if known:
        return known
    if email:
        try:
            address = normalise_email(email)
        except AuthError:
            # Google may hand back no address, or one this app would not accept.
            # That is not a reason to fail the sign-in: the identity still works.
            address = None
        if address:
            account = current.account_by_identifier(hash_identity(address))
            if account:
                current.link_identity(identity, account["player_id"])
                return account["player_id"]
    return None


def last_send() -> dict | None:
    """What the bot's last outbound call did - the reason a silent bot is silent."""
    from . import telegram_bot as _bot
    if _bot.LAST_OK is None:
        return None
    return {"ok": _bot.LAST_OK, "error": _bot.LAST_ERROR}


def bot_username(token: str) -> str | None:
    """Which bot this token belongs to, so a wrong token is visible at a glance."""
    if not token:
        return None
    cached = _BOT_NAME.get(token)
    if cached and time.time() - cached[1] < 60:
        return cached[0]
    try:
        import urllib.request

        with urllib.request.urlopen(
            f"https://api.telegram.org/bot{token}/getMe", timeout=4
        ) as response:
            data = json.loads(response.read().decode("utf-8"))
        name = (data.get("result") or {}).get("username")
        _BOT_NAME[token] = (name, time.time())
        return name
    except Exception:  # noqa: BLE001 - a diagnostic must never break the page
        return None


_BOT_NAME: dict[str, tuple[str | None, float]] = {}


def create_app(
    *,
    store: Any = None,
    static_dir: str | None = None,
    ws_url: str = "",
    read_per_minute: int = 120,
    write_per_minute: int = 20,
    realtime: bool = True,
    bot_token: str = "",
) -> FastAPI:
    app = FastAPI(
        title="ZenDrift API",
        version=VERSION,
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )

    app.state.store = store
    app.state.ws_url = ws_url
    app.state.realtime = realtime
    app.state.bot_token = (bot_token or "").strip().strip('"').strip("'").strip()
    app.state.reads = Limiter(read_per_minute, 60.0)
    app.state.writes = Limiter(write_per_minute, 60.0)
    app.state.telemetry = Limiter(TELEMETRY_READS_PER_MINUTE, 60.0)

    def store_of() -> Any:
        return app.state.store

    def json_error(status: int, message: str) -> JSONResponse:
        return JSONResponse({"error": message}, status_code=status)

    # ------------------------------------------------------------- API -----

    @app.middleware("http")
    async def security_headers(request: Request, call_next):
        response = await call_next(request)
        response.headers.setdefault("x-content-type-options", "nosniff")
        response.headers.setdefault("referrer-policy", "strict-origin-when-cross-origin")
        response.headers.setdefault("permissions-policy", "geolocation=(), microphone=(), camera=()")
        response.headers.setdefault(
            "content-security-policy",
            "default-src 'self'; "
            "script-src 'self' https://telegram.org https://www.clarity.ms 'unsafe-inline'; "
            "style-src 'self' 'unsafe-inline'; "
            "img-src 'self' data: blob: https://www.clarity.ms https://c.clarity.ms; "
            "font-src 'self' data:; "
            "connect-src 'self' ws: wss: blob: https://www.clarity.ms https://c.clarity.ms; "
            # Telegram Web opens a Mini App in an iframe, so the Telegram origins
            # must be allowed to frame this page. telegram.org itself is named
            # beside the wildcard: a wildcard does not match the bare domain.
            "frame-ancestors 'self' https://noval-network.vercel.app https://web.telegram.org https://telegram.org https://*.telegram.org; "
            # the Telegram login widget draws its button inside an iframe of its own.
            # Without frame-src that falls back to default-src 'self' and the
            # button is blocked - which is what a CSP console error was saying.
            "frame-src 'self' https://oauth.telegram.org https://telegram.org; "
            "base-uri 'none'; form-action 'none'; object-src 'none'",
        )
        return response

    # ---------------------------------------------------- agent-readable ---
    #
    # A coding agent asking for markdown gets the same facts a browser gets, in
    # the format it can read without a DOM. Never different content - that would
    # be cloaking. Vary: Accept on every negotiated route, or a cache will hand
    # markdown to a person or HTML to an agent.
    MARKDOWN_PAGES = {
        "/": "index",
        "/privacy": "privacy",
        "/terms": "terms",
    }

    def _markdown_for(path: str) -> str | None:
        name = MARKDOWN_PAGES.get(path)
        if not name:
            return None
        target = Path(__file__).resolve().parent.parent / "public" / "markdown" / f"{name}.md"
        try:
            return target.read_text(encoding="utf-8")
        except OSError:
            return None

    @app.middleware("http")
    async def markdown_negotiation(request: Request, call_next):
        wants_md = "text/markdown" in (request.headers.get("accept") or "")
        path = request.url.path
        if wants_md and request.method == "GET" and path in MARKDOWN_PAGES:
            body = _markdown_for(path)
            if body is not None:
                return PlainTextResponse(
                    body,
                    media_type="text/markdown; charset=utf-8",
                    headers={"vary": "Accept"},
                )
        response = await call_next(request)
        if path in MARKDOWN_PAGES:
            response.headers.setdefault("vary", "Accept")
        return response

    @app.get("/api/health")
    def health() -> JSONResponse:
        current = store_of()
        if current is None:
            return JSONResponse(
                {"ok": False, "db": False, "reason": "DATABASE_URL missing"},
                status_code=503,
            )
        try:
            current.ping()
        except Exception as exc:  # noqa: BLE001 - the reason goes to the client
            return JSONResponse(
                {"ok": False, "db": False, "reason": "database unreachable"}, status_code=503
            )
        return JSONResponse({"ok": True, "db": True})

    @app.get("/api/version")
    def version() -> JSONResponse:
        return JSONResponse(
            {
                "server": SERVER_NAME,
                "version": VERSION,
                "channel": CHANNEL,
                "uptime_seconds": round(time.time() - STARTED_AT, 1),
                "storage": "postgres" if store_of() is not None else "none",
                "build": BUILD_ID,
                "telegramVerified": bool(app.state.bot_token),
                "google": bool(os.getenv("GOOGLE_CLIENT_ID", "").strip()),
                "googleClientId": os.getenv("GOOGLE_CLIENT_ID", "").strip() or None,
            }
        )

    @app.get("/help")
    @app.get("/help/{slug}")
    def help_page(request: Request, slug: str | None = None) -> Any:
        """The help articles. Six plain pages, each one a question a player asked."""
        root = Path(__file__).resolve().parent.parent / "public"
        target = root / "help" / f"{slug}.html" if slug else root / "help.html"
        if not target.is_file():
            return json_error(404, "No such page")
        return HTMLResponse(target.read_text(encoding="utf-8"))

    @app.get("/privacy")
    @app.get("/terms")
    def legal_page(request: Request) -> Any:
        """The two pages Google asks for before it will show a consent screen."""
        name = request.url.path.strip("/")
        for base in (static_dir, Path(__file__).resolve().parent.parent / "public"):
            if not base:                     # no static dir configured: skip it
                continue
            candidate = Path(base) / f"{name}.html"
            if candidate.is_file():
                return HTMLResponse(candidate.read_text(encoding="utf-8"))
        return json_error(404, "Not found")

    @app.get("/api/asset-probe")
    def asset_probe(request: Request) -> JSONResponse:
        """Why a static file fails on this host: size, type, and the real error."""
        name = (request.query_params.get("file") or "main.js").lstrip("/")
        base = static_dir or (Path(__file__).resolve().parent.parent / "public")
        target = Path(base) / name
        out: dict[str, Any] = {
            "staticDir": str(static_dir) if static_dir else None,
            "base": str(base),
            "file": name,
            "exists": target.is_file(),
        }
        try:
            out["size"] = target.stat().st_size
        except Exception as exc:  # noqa: BLE001 - the answer is the point
            out["statError"] = f"{type(exc).__name__}: {exc}"
        try:
            import mimetypes
            out["guess"] = mimetypes.guess_type(name)[0]
            out["registered"] = mimetypes.types_map.get(Path(name).suffix, None)
        except Exception as exc:  # noqa: BLE001
            out["mimeError"] = f"{type(exc).__name__}: {exc}"
        try:
            data = target.read_bytes()
            out["read"] = len(data)
        except Exception as exc:  # noqa: BLE001
            out["readError"] = f"{type(exc).__name__}: {exc}"
        return JSONResponse(out)

    @app.get("/api/config")
    def config() -> JSONResponse:
        # wsUrl is where the Go gateway lives; `realtime` tells the client
        # whether to bother opening a socket at all (serverless cannot hold one).
        return JSONResponse(
            {
                "wsUrl": app.state.ws_url,
                "realtime": bool(app.state.realtime),
                "telegramVerified": bool(app.state.bot_token),
                "channel": CHANNEL,
                "google": bool(os.getenv("GOOGLE_CLIENT_ID", "").strip()),
                "googleClientId": os.getenv("GOOGLE_CLIENT_ID", "").strip() or None,
                "telegramToken": {
                    "present": bool(app.state.bot_token),
                    "looksValid": bool(re.fullmatch(r"\d{5,}:[A-Za-z0-9_-]{20,}", app.state.bot_token or "")),
                },
                "version": VERSION,
            }
        )

    @app.get("/api/legends")
    def list_legends(request: Request) -> JSONResponse:
        if not app.state.reads.allow(client_ip(request)):
            return json_error(429, "Rate limit exceeded.")
        current = store_of()
        if current is None:
            return JSONResponse([])
        try:
            rows = current.top(TOP_LIMIT)
        except DatabaseUnavailable:
            return json_error(503, "Hall of Legends is unreachable right now")
        except Exception:  # noqa: BLE001
            return json_error(500, "Internal server error")
        return JSONResponse([row.as_dict() for row in rows])

    @app.post("/api/legends")
    async def save_legend(request: Request) -> JSONResponse:
        if not app.state.writes.allow(client_ip(request)):
            return json_error(429, "Too many requests, please slow down.")
        current = store_of()
        if current is None:
            return json_error(503, "Hall of Legends is not configured")

        raw = await request.body()
        if len(raw) > MAX_BODY_BYTES:
            return json_error(413, "That run is too large to save")

        try:
            payload = await request.json()
        except Exception:  # noqa: BLE001 - malformed JSON
            return json_error(400, "Invalid payload structure")
        if not isinstance(payload, dict):
            return json_error(400, "Invalid payload structure")

        allowed = {"heroName", "level", "runSeconds", "kills"}
        if set(payload) - allowed:
            return json_error(400, "Invalid payload structure")

        entry, problem = validate_entry(
            payload.get("heroName"),
            payload.get("level"),
            payload.get("runSeconds"),
            payload.get("kills"),
        )
        if entry is None:
            return json_error(400, problem)

        try:
            new_id = current.save(entry)
        except DatabaseUnavailable:
            return json_error(503, "Hall of Legends is unreachable right now")
        except Exception:  # noqa: BLE001
            return json_error(500, "Internal server error")
        return JSONResponse({"success": True, "id": new_id})

    # ---- identity -------------------------------------------------------
    # Inside Telegram the player id comes from the signed initData, not from
    # the page: a client cannot claim to be somebody else.

    def verified_player(request: Request) -> str | None:
        """The verified `tg:<id>`, or None when verification is not configured."""
        if not app.state.bot_token:
            return None
        return player_id_from(request.headers.get("x-telegram-init-data", ""), app.state.bot_token)

    @app.post("/api/session")
    def session(request: Request) -> JSONResponse:
        if not app.state.bot_token:
            return JSONResponse({"verified": False, "playerId": None, "version": VERSION})
        if not app.state.writes.allow(client_ip(request)):
            return json_error(429, "Too many requests")
        try:
            player = player_id_from(request.headers.get("x-telegram-init-data", ""), app.state.bot_token)
        except InitDataError as exc:
            return json_error(401, "Telegram verification failed")
        return JSONResponse({"verified": True, "playerId": player, "version": VERSION})

    # ---- sign in -------------------------------------------------------
    # Two doors: an email and a password, or Telegram's signed payload. Both
    # hand back a session token; the player id it maps to never changes.

    def bearer_token(request: Request) -> str:
        raw = request.headers.get("authorization", "")
        return raw[7:].strip() if raw.lower().startswith("bearer ") else ""

    def issue_session(current: Any, player_id: str, status: int = 200) -> JSONResponse:
        token = new_token()
        expires = session_window()
        current.create_session(
            token_digest(token), player_id, datetime.fromtimestamp(expires, timezone.utc)
        )
        return JSONResponse(
            {"token": token, "playerId": player_id, "expiresIn": int(expires - time.time())},
            status_code=status,
        )

    @app.post("/api/auth/register")
    async def register(request: Request) -> JSONResponse:
        current = store_of()
        if current is None:
            return json_error(503, "Accounts are not configured")
        if not app.state.writes.allow(client_ip(request)):
            return json_error(429, "Too many requests")
        try:
            body = json.loads(await request.body() or b"{}")
        except Exception:  # noqa: BLE001
            return json_error(400, "Invalid JSON body")
        try:
            email = normalise_email(body.get("email"))
            password = check_password(body.get("password"))
        except AuthError:
            return json_error(400, "Invalid authentication payload")
        player_id = new_player_id()
        try:
            made = current.create_account(
                "email", hash_identity(email), hash_password(password), player_id,
                secrets.token_hex(12), salted_identity(email)
            )
        except DatabaseUnavailable:
            return json_error(503, "Accounts are unreachable right now")
        if not made:
            return json_error(409, "That email already has an account")
        current.link_identity(f"email:{hash_identity(email)}", player_id)
        return issue_session(current, player_id, status=201)

    @app.post("/api/auth/login")
    async def login(request: Request) -> JSONResponse:
        current = store_of()
        if current is None:
            return json_error(503, "Accounts are not configured")
        if not app.state.writes.allow(client_ip(request)):
            return json_error(429, "Too many requests")
        try:
            body = json.loads(await request.body() or b"{}")
        except Exception:  # noqa: BLE001
            return json_error(400, "Invalid JSON body")
        try:
            email = normalise_email(body.get("email"))
            password = check_password(body.get("password"))
        except AuthError:
            return json_error(400, "Invalid authentication payload")
        try:
            account = current.account_by_identifier(hash_identity(email))
        except DatabaseUnavailable:
            return json_error(503, "Accounts are unreachable right now")
        if not account or not account.get("password_hash") or not verify_password(password, account["password_hash"]):
            return json_error(401, "Wrong email or password")
        # the lookup key found the row; the salted hash confirms the address itself,
        # which the key alone cannot do once two rows could ever share a key
        if account.get("identifier_hash") and not verify_salted_identity(email, account["identifier_hash"]):
            return json_error(401, "Wrong email or password")
        current.link_identity(f"email:{hash_identity(email)}", account["player_id"])
        return issue_session(current, account["player_id"])

    @app.post("/api/report")
    async def submit_report(request: Request) -> JSONResponse:
        """A player tells the watcher what went wrong, and it reaches a person.

        Stored first, forwarded second: a report that could not be sent is still in
        the table, and /api/report/recent shows it. The reverse order loses reports
        exactly when the network is the thing that is broken.
        """
        current = store_of()
        if current is None:
            return json_error(503, "Reports are not configured")
        if not app.state.writes.allow(client_ip(request)):
            return json_error(429, "Too many requests")
        try:
            body = json.loads(await request.body() or b"{}")
        except Exception:  # noqa: BLE001
            return json_error(400, "Invalid JSON body")
        if not isinstance(body, dict):
            return json_error(400, "Invalid JSON body")

        kind = str(body.get("kind") or "").strip().lower()[:24]
        message = str(body.get("message") or "").strip()
        where = str(body.get("where") or "").strip()[:200] or None
        contact = str(body.get("contact") or "").strip()[:120] or None
        if kind not in {"bug", "stuck", "lost", "other"}:
            return json_error(400, "Unknown report kind")
        if len(message) < 10 or len(message) > 1200:
            return json_error(400, "Say a little more: 10 to 1200 characters")

        player_id = None
        token = bearer_token(request)
        if token:
            try:
                player_id = current.session_player(token_digest(token))
            except Exception:  # noqa: BLE001 - a report is welcome without an account
                player_id = None

        try:
            report_id = current.add_report(kind, message, where, player_id, contact)
        except DatabaseUnavailable:
            return json_error(503, "Reports are unreachable right now")

        # To the owner and nobody else. bot_chats() is every player who has ever
        # messaged the bot, and sending there would have handed one player's report -
        # with their id in it - to other players. A report is a private message to the
        # team, so it goes to exactly one chat, named in the environment.
        bot = app.state.bot_token
        owner_chat = (os.environ.get("REPORT_CHAT_ID") or os.environ.get("OWNER_CHAT_ID") or "").strip()
        sent = False
        if bot and owner_chat:
            text = (f"Report #{report_id} · {kind}\n"
                    f"{message}\n\n"
                    f"where: {where or '-'}\n"
                    f"player: {player_id or 'guest'}\n"
                    f"contact: {contact or '-'}")
            try:
                sent = bool(bot_send(bot, int(owner_chat), text))
            except Exception:  # noqa: BLE001 - the report is already stored
                sent = False
        return JSONResponse({"ok": True, "id": report_id, "forwarded": sent}, status_code=201)

    @app.get("/api/report/recent")
    async def recent_reports(request: Request) -> JSONResponse:
        """The watcher's ledger. Needs the owner key: reports can carry a player id."""
        key = (os.environ.get("OWNER_KEY") or "").strip()
        if not key:
            return json_error(503, "No owner key is set")
        given = request.headers.get("x-owner-key", "")
        if not secrets.compare_digest(given, key):
            return json_error(401, "Not the owner")
        current = store_of()
        if current is None:
            return json_error(503, "Reports are not configured")
        return JSONResponse({"reports": current.recent_reports(20)})

    @app.post("/telegram/webhook")
    @app.post("/api/telegram/webhook")
    async def telegram_webhook(request: Request) -> JSONResponse:
        """Telegram posts every update here: /start gets a Play button."""
        if not app.state.bot_token:
            return json_error(503, "The bot is not configured")

        # Telegram repeats the secret we set with the webhook; if one is
        # configured, anything without it is not Telegram.
        expected = (os.environ.get("TELEGRAM_WEBHOOK_SECRET") or "").strip()
        if expected:
            sent = request.headers.get("x-telegram-bot-api-secret-token", "")
            if not secrets.compare_digest(sent, expected):
                return json_error(401, "Not from Telegram")

        try:
            update = await request.json()
        except Exception:  # noqa: BLE001 - a malformed body must not 500
            return JSONResponse({"ok": True, "handled": False})

        message = (update.get("message") or {}) if isinstance(update, dict) else {}
        chat_id = (message.get("chat") or {}).get("id")
        if chat_id:
            try:
                current_store = store_of()
                if current_store is not None:
                    current_store.remember_bot_chat(int(chat_id))
            except Exception:  # noqa: BLE001 - a greeting is never worth a failure
                pass
        app.state.last_update = {
            "at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "chat": (message.get("chat") or {}).get("id"),
            "text": (message.get("text") or "")[:40],
        }

        game_url = (os.environ.get("PUBLIC_GAME_URL") or "https://zendrift.quarry.dpdns.org/").strip()
        try:
            result = handle_update(update, app.state.bot_token, game_url)
        except Exception:  # noqa: BLE001 - the webhook always answers
            return JSONResponse({"ok": True, "handled": False})
        return JSONResponse(result)

    @app.post("/api/auth/telegram")
    def telegram_login(request: Request) -> JSONResponse:
        current = store_of()
        if current is None:
            return json_error(503, "Accounts are not configured")
        if not app.state.bot_token:
            return json_error(503, "Telegram sign-in is not configured")
        if not app.state.writes.allow(client_ip(request)):
            return json_error(429, "Too many requests")
        try:
            player_id = player_id_from(request.headers.get("x-telegram-init-data", ""), app.state.bot_token)
        except InitDataError as exc:
            raw = request.headers.get("x-telegram-init-data", "")
            shape = {"at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "len": len(raw), "reason": str(exc)[:60]}

            # which fields arrived, and how far the hash we computed is from the
            # one Telegram sent: names and six characters, never a whole hash
            try:
                from urllib.parse import parse_qsl as _pairs
                pairs = _pairs(raw, keep_blank_values=True)
                shape["fields"] = sorted({k for k, _ in pairs})
                got = dict(pairs).get("hash", "")
                want = sign("\n".join(f"{k}={v}" for k, v in sorted(dict(pairs).items()) if k not in ("hash", "signature")), app.state.bot_token)
                shape["hashGot"] = got[:6]
                shape["hashWant"] = want[:6]
            except Exception:  # noqa: BLE001 - a diagnostic only
                pass
            for part in raw.split("&"):
                key, _, value = part.partition("=")
                if key in ("auth_date", "user") and value:
                    try:
                        if key == "auth_date":
                            shape["authDate"] = int(value)
                        else:
                            from urllib.parse import unquote
                            shape["user"] = json.loads(unquote(value)).get("id")
                    except Exception:  # noqa: BLE001 - a diagnostic only
                        pass
            app.state.last_init = shape
            return JSONResponse(
                {"error": "Telegram verification failed", "reason": str(exc)[:80]},
                status_code=401,
            )
        try:
            account = current.account_by_player(player_id)
            if account is None:
                current.create_account("telegram", player_id, None, player_id, secrets.token_hex(12))
            current.link_identity(player_id, player_id)   # tg:<id> is its own identity
        except DatabaseUnavailable:
            return json_error(503, "Accounts are unreachable right now")
        # a good payload clears the record of the last refused one, so /diag
        # never shows a stale failure next to a working sign-in
        app.state.last_init = None
        return issue_session(current, player_id)

    @app.post("/api/auth/telegram/widget")
    async def telegram_widget_login(request: Request) -> JSONResponse:
        """The Login Widget: what makes Telegram sign-in work in a browser."""
        current = store_of()
        if current is None:
            return json_error(503, "Accounts are not configured")
        if not app.state.bot_token:
            return json_error(503, "Telegram sign-in is not configured")
        if not app.state.writes.allow(client_ip(request)):
            return json_error(429, "Too many requests")
        try:
            payload = await request.json()
        except Exception:  # noqa: BLE001 - a malformed body is a bad request
            return json_error(400, "That login could not be read")
        if not isinstance(payload, dict):
            return json_error(400, "That login could not be read")
        try:
            player_id = verify_login_widget(payload, app.state.bot_token)
        except InitDataError as exc:
            raw = request.headers.get("x-telegram-init-data", "")
            shape = {"at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "len": len(raw), "reason": str(exc)[:60]}

            # which fields arrived, and how far the hash we computed is from the
            # one Telegram sent: names and six characters, never a whole hash
            try:
                from urllib.parse import parse_qsl as _pairs
                pairs = _pairs(raw, keep_blank_values=True)
                shape["fields"] = sorted({k for k, _ in pairs})
                got = dict(pairs).get("hash", "")
                want = sign("\n".join(f"{k}={v}" for k, v in sorted(dict(pairs).items()) if k not in ("hash", "signature")), app.state.bot_token)
                shape["hashGot"] = got[:6]
                shape["hashWant"] = want[:6]
            except Exception:  # noqa: BLE001 - a diagnostic only
                pass
            for part in raw.split("&"):
                key, _, value = part.partition("=")
                if key in ("auth_date", "user") and value:
                    try:
                        if key == "auth_date":
                            shape["authDate"] = int(value)
                        else:
                            from urllib.parse import unquote
                            shape["user"] = json.loads(unquote(value)).get("id")
                    except Exception:  # noqa: BLE001 - a diagnostic only
                        pass
            app.state.last_init = shape
            return JSONResponse(
                {"error": "Telegram verification failed", "reason": str(exc)[:80]},
                status_code=401,
            )
        try:
            account = current.account_by_player(player_id)
            if account is None:
                current.create_account("telegram", player_id, None, player_id, secrets.token_hex(12))
        except DatabaseUnavailable:
            return json_error(503, "Accounts are unreachable right now")
        # a good payload clears the record of the last refused one, so /diag
        # never shows a stale failure next to a working sign-in
        app.state.last_init = None
        return issue_session(current, player_id)

    @app.get("/api/auth/google/start")
    def _google_start(request: Request) -> Any:
        """The plain-link door: no third-party script, so nothing can block it."""
        client_id = (os.getenv("GOOGLE_CLIENT_ID") or "").strip()
        if not client_id:
            return json_error(503, "Google sign-in is not configured")
        redirect = google_redirect_uri(request)
        state = ""
        if request.query_params.get("link") == "1":
            secret = (os.getenv("GOOGLE_CLIENT_SECRET") or "").strip()
            player = request.query_params.get("player") or ""
            if not secret or not SAVE_ID.match(player or ""):
                return json_error(400, "That link request could not be read")
            state = link_state(player, secret)
        params = {
            "client_id": client_id,
            "redirect_uri": redirect,
            "response_type": "code",
            "scope": "openid email profile",
            "access_type": "online",
            "prompt": "select_account",
        }
        if state:
            params["state"] = state
        query = urlencode(params)
        return RedirectResponse(f"https://accounts.google.com/o/oauth2/v2/auth?{query}", status_code=302)

    @app.get("/api/auth/google/callback")
    async def _google_callback(request: Request) -> Any:
        """Google sends the player back here with a code; it becomes a session."""
        current = store_of()
        client_id = (os.getenv("GOOGLE_CLIENT_ID") or "").strip()
        secret = (os.getenv("GOOGLE_CLIENT_SECRET") or "").strip()
        if current is None or not client_id or not secret:
            return json_error(503, "Google sign-in is not configured")

        code = request.query_params.get("code") or ""
        if not code:
            return RedirectResponse("/?google_error=cancelled", status_code=302)

        try:
            claims = await google_exchange(code, client_id, secret, google_redirect_uri(request))
        except GoogleAuthError as exc:
            return RedirectResponse(f"/?google_error={quote(str(exc)[:60])}", status_code=302)

        # A link request: attach this Google account to the hero already playing,
        # instead of signing in as whoever owns the Google account.
        linking = read_link_state(request.query_params.get("state") or "", secret)
        if linking:
            identity = f"google:{claims['sub']}"
            owner = current.identity_player(identity)
            if owner and owner != linking:
                return RedirectResponse("/?link_error=taken", status_code=302)
            try:
                current.link_identity(identity, linking)
            except DatabaseUnavailable:
                return RedirectResponse("/?link_error=unreachable", status_code=302)
            return RedirectResponse("/?linked=google", status_code=302)

        try:
            player_id = resolve_player(current, f"google:{claims['sub']}", claims.get("email"))
            if player_id is None:
                player_id = f"g:{claims['sub']}"
            account = current.account_by_player(player_id)
            if account is None:
                current.create_account("google", player_id, None, player_id, secrets.token_hex(12))
            current.link_identity(f"google:{claims['sub']}", player_id)
            token = new_token()
            expires = session_window()
            current.create_session(token_digest(token), player_id, datetime.fromtimestamp(expires, timezone.utc))
        except DatabaseUnavailable:
            return RedirectResponse("/?google_error=unreachable", status_code=302)

        return RedirectResponse(f"/?signin={token}&player={player_id}", status_code=302)

    @app.get("/api/auth/google/start")
    def google_start(request: Request) -> Any:
        """The plain-link door, with its failure written down rather than shown."""
        try:
            return _google_start(request)
        except Exception as exc:  # noqa: BLE001 - a door that explains itself
            app.state.last_google = {
                "at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                "where": "start",
                "type": type(exc).__name__,
                "message": str(exc)[:200],
            }
            return json_error(500, "Google sign-in could not start")

    @app.get("/api/auth/google/callback")
    async def google_callback(request: Request) -> Any:
        """The return leg, with its failure written down rather than shown."""
        try:
            return await _google_callback(request)
        except Exception as exc:  # noqa: BLE001 - a door that explains itself
            app.state.last_google = {
                "at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                "where": "callback",
                "type": type(exc).__name__,
                "message": str(exc)[:200],
            }
            return RedirectResponse("/?google_error=server", status_code=302)

    @app.post("/api/telegram/broadcast")
    async def telegram_broadcast(request: Request) -> JSONResponse:
        """Send one announcement to every chat that has ever talked to the bot."""
        secret = (os.getenv("BROADCAST_SECRET") or "").strip()
        if not secret:
            return json_error(503, "Broadcasting is not configured")
        sent = request.headers.get("x-broadcast-secret", "")
        if not secrets.compare_digest(sent, secret):
            return json_error(401, "Not allowed")

        current = store_of()
        if current is None or not app.state.bot_token:
            return json_error(503, "The bot is not configured")

        try:
            body = await request.json()
        except Exception:  # noqa: BLE001 - a malformed body is a bad request
            return json_error(400, "That announcement could not be read")
        text = (body or {}).get("text") if isinstance(body, dict) else None
        if not isinstance(text, str) or not text.strip():
            return json_error(400, "An announcement needs text")

        try:
            chats = current.bot_chats()
        except Exception:  # noqa: BLE001 - storage trouble is a 503, not a 500
            return json_error(503, "The chat list is unreachable right now")

        delivered = 0
        failed = 0
        for chat_id in chats:
            ok = await asyncio.to_thread(bot_send, app.state.bot_token, chat_id, text.strip())
            if ok:
                delivered += 1
            else:
                failed += 1
            await asyncio.sleep(0.05)   # Telegram allows about thirty a second
        return JSONResponse({"ok": True, "delivered": delivered, "failed": failed, "chats": len(chats)})

    @app.post("/api/auth/google")
    async def google_login(request: Request) -> JSONResponse:
        """Sign in with a Google ID token, verified against Google itself."""
        current = store_of()
        if current is None:
            return json_error(503, "Accounts are not configured")
        client_id = (os.getenv("GOOGLE_CLIENT_ID") or "").strip()
        if not client_id:
            return json_error(503, "Google sign-in is not configured")
        if not app.state.writes.allow(client_ip(request)):
            return json_error(429, "Too many requests")

        try:
            body = await request.json()
        except Exception:  # noqa: BLE001 - a malformed body is a bad request
            return json_error(400, "That sign-in could not be read")
        credential = (body or {}).get("credential") if isinstance(body, dict) else None
        if not credential or not isinstance(credential, str):
            return json_error(400, "That sign-in could not be read")

        try:
            claims = await google_claims(credential, client_id)
        except GoogleAuthError as exc:
            return JSONResponse({"error": "Google verification failed", "reason": str(exc)[:80]}, status_code=401)

        try:
            player_id = resolve_player(current, f"google:{claims['sub']}", claims.get("email"))
            if player_id is None:
                player_id = f"g:{claims['sub']}"
            account = current.account_by_player(player_id)
            if account is None:
                current.create_account("google", player_id, None, player_id, secrets.token_hex(12))
            current.link_identity(f"google:{claims['sub']}", player_id)
        except DatabaseUnavailable:
            return json_error(503, "Accounts are unreachable right now")
        return issue_session(current, player_id)

    @app.get("/api/account/methods")
    def account_methods(request: Request) -> JSONResponse:
        """Which keys open this hero: google, telegram, email - connected or not."""
        token = bearer_token(request)
        current = store_of()
        if current is None:
            return json_error(503, "Accounts are not configured")
        if not token:
            return JSONResponse({"google": False, "telegram": False, "email": False,
                                 "playerId": None, "guest": True})
        try:
            player_id = current.session_player(token_digest(token))
        except DatabaseUnavailable:
            return json_error(503, "Accounts are unreachable right now")
        if not player_id:
            return JSONResponse({"google": False, "telegram": False, "email": False,
                                 "playerId": None, "guest": True})
        try:
            linked = current.identities_for(player_id)
        except Exception:  # noqa: BLE001 - an unlinked hero is still a hero
            linked = []
        kinds = {"google": False, "telegram": False, "email": False}
        for identity in linked:
            head = identity.split(":", 1)[0]
            if head in kinds:
                kinds[head] = True
        # the player id itself is a key too, even if it was never written down
        if player_id.startswith("tg:"):
            kinds["telegram"] = True
        elif player_id.startswith("g:"):
            kinds["google"] = True
        elif player_id.startswith("acc:"):
            kinds["email"] = True
        return JSONResponse({**kinds, "playerId": player_id, "guest": False})

    @app.get("/api/auth/me")
    def whoami(request: Request) -> JSONResponse:
        token = bearer_token(request)
        if not token:
            return json_error(401, "Sign in first")
        current = store_of()
        if current is None:
            return json_error(503, "Accounts are not configured")
        try:
            player_id = current.session_player(token_digest(token))
        except DatabaseUnavailable:
            return json_error(503, "Accounts are unreachable right now")
        if not player_id:
            return json_error(401, "That session has expired")
        return JSONResponse({"playerId": player_id})

    @app.post("/api/auth/logout")
    def logout(request: Request) -> JSONResponse:
        token = bearer_token(request)
        current = store_of()
        if token and current is not None:
            try:
                current.delete_session(token_digest(token))
            except Exception:  # noqa: BLE001 - logging out must never fail loudly
                pass
        return JSONResponse({"ok": True})

    # ---- account / character -------------------------------------------
    # One character per account. The name and the hero are set once; the name
    # can be changed again after a month, the hero cannot be changed at all.

    RENAME_COOLDOWN_DAYS = 30

    def profile_payload(player_id: str, profile: dict) -> dict:
        changed = profile.get("name_changed_at")
        if changed is None:
            can_rename, wait_days = True, 0
        else:
            elapsed = (datetime.now(timezone.utc) - changed).total_seconds()
            wait = RENAME_COOLDOWN_DAYS * 86400 - elapsed
            can_rename = wait <= 0
            wait_days = max(0, math.ceil(wait / 86400))
        return {
            "playerId": player_id,
            "exists": True,
            "name": profile["hero_name"],
            "gender": profile["gender"],
            "canRename": can_rename,
            "renameInDays": wait_days,
        }

    @app.get("/api/profile/{player_id}")
    def get_profile(player_id: str, request: Request) -> JSONResponse:
        if not SAVE_ID.match(player_id):
            return json_error(400, "Invalid player id")
        denied = check_owner(player_id, request)
        if denied is not None:
            return denied
        current = store_of()
        if current is None:
            return JSONResponse({"playerId": player_id, "exists": False, "offline": True})
        if not app.state.reads.allow(client_ip(request)):
            return json_error(429, "Too many requests")
        try:
            profile = current.load_profile(player_id)
        except DatabaseUnavailable:
            return json_error(503, "Profile storage is unreachable right now")
        if profile is None:
            return JSONResponse({"playerId": player_id, "exists": False})
        return JSONResponse(profile_payload(player_id, profile))

    @app.post("/api/profile/{player_id}")
    async def create_profile(player_id: str, request: Request) -> JSONResponse:
        if not SAVE_ID.match(player_id):
            return json_error(400, "Invalid player id")
        denied = check_owner(player_id, request)
        if denied is not None:
            return denied
        current = store_of()
        if current is None:
            return json_error(503, "Profiles are not configured")
        if not app.state.writes.allow(client_ip(request)):
            return json_error(429, "Too many requests")
        try:
            body = json.loads(await request.body() or b"{}")
        except Exception:  # noqa: BLE001
            return json_error(400, "Invalid JSON body")
        name, problem = clean_hero_name(body.get("name"))
        if problem:
            return json_error(400, problem)
        name = clean_name(name)
        if not name:
            return json_error(400, "A name is needed")
        gender = "f" if body.get("gender") == "f" else "m"
        try:
            created = current.create_profile(player_id, name, gender)
        except NameTaken:
            return json_error(409, "That name is already taken")
        except DatabaseUnavailable:
            return json_error(503, "Profile storage is unreachable right now")
        if not created:
            return json_error(409, "This account already has a character")
        return JSONResponse(
            {"playerId": player_id, "exists": True, "name": name, "gender": gender,
             "canRename": True, "renameInDays": 0},
            status_code=201,
        )

    @app.patch("/api/profile/{player_id}")
    async def rename_profile(player_id: str, request: Request) -> JSONResponse:
        if not SAVE_ID.match(player_id):
            return json_error(400, "Invalid player id")
        denied = check_owner(player_id, request)
        if denied is not None:
            return denied
        current = store_of()
        if current is None:
            return json_error(503, "Profiles are not configured")
        if not app.state.writes.allow(client_ip(request)):
            return json_error(429, "Too many requests")
        try:
            body = json.loads(await request.body() or b"{}")
        except Exception:  # noqa: BLE001
            return json_error(400, "Invalid JSON body")
        name, problem = clean_hero_name(body.get("name"))
        if problem:
            return json_error(400, problem)
        try:
            profile = current.load_profile(player_id)
            if profile is None:
                return json_error(404, "No character on this account yet")
            state = profile_payload(player_id, profile)
            if not state["canRename"]:
                return json_error(
                    429, f"Name can change again in {state['renameInDays']} day(s)"
                )
            current.rename_profile(player_id, name)
        except DatabaseUnavailable:
            return json_error(503, "Profile storage is unreachable right now")
        return JSONResponse(
            {"playerId": player_id, "exists": True, "name": name,
             "gender": profile["gender"], "canRename": False,
             "renameInDays": RENAME_COOLDOWN_DAYS}
        )

    # ---- progress saves ------------------------------------------------
    # One row per player. `tg:<telegram id>` inside Telegram, `dev:<uuid>` in a
    # browser, so the same person resumes on any device they sign in from.

    SAVE_ID = SAVE_ID_RULE
    MAX_SAVE_BYTES = 16 * 1024

    def check_owner(player_id: str, request: Request) -> JSONResponse | None:
        """Who may touch this save.

        - No bot token configured: verification is off, anyone may (local dev).
        - Token configured and a payload sent: the id must match the signed user.
        - Token configured and no payload: a `dev:` save is fine (an ordinary
          browser), but a `tg:` save needs proof — otherwise anyone could read
          another Telegram player's progress by guessing an id.
        """
        # An account that signed in with email proves itself with its session.
        if player_id.startswith("acc:"):
            token = bearer_token(request)
            if not token:
                return json_error(401, "Sign in first")
            current = store_of()
            if current is None:
                return json_error(503, "Accounts are not configured")
            try:
                owner = current.session_player(token_digest(token))
            except DatabaseUnavailable:
                return json_error(503, "Accounts are unreachable right now")
            if owner is None:
                # A token that maps to nobody is not a session: the client
                # should open the door again, not think it is someone else.
                return json_error(401, "That session has expired")
            if owner != player_id:
                return json_error(403, "That save belongs to another player")
            return None

        header = request.headers.get("x-telegram-init-data", "")
        if not app.state.bot_token:
            return None
        if not header:
            if player_id.startswith("dev:"):
                return None
            return json_error(401, "This save needs Telegram verification")
        try:
            owner = player_id_from(header, app.state.bot_token)
        except InitDataError as exc:
            return json_error(401, "Telegram verification failed")
        if owner != player_id:
            return json_error(403, "That save belongs to another player")
        return None

    @app.get("/api/save/{player_id}")
    def load_save(player_id: str, request: Request) -> JSONResponse:
        if not SAVE_ID.match(player_id):
            return json_error(400, "Invalid player id")
        denied = check_owner(player_id, request)
        if denied is not None:
            return denied
        current = store_of()
        if current is None:
            return json_error(503, "Saves are not configured")
        if not app.state.reads.allow(client_ip(request)):
            return json_error(429, "Too many requests")
        try:
            state = current.load_save(player_id)
        except DatabaseUnavailable:
            return json_error(503, "Save storage is unreachable right now")
        except Exception:  # noqa: BLE001
            return json_error(500, "Internal server error")
        if state is None:
            return json_error(404, "No save yet")
        return JSONResponse({"state": state})

    @app.put("/api/save/{player_id}")
    async def put_save(player_id: str, request: Request) -> JSONResponse:
        if not SAVE_ID.match(player_id):
            return json_error(400, "Invalid player id")
        denied = check_owner(player_id, request)
        if denied is not None:
            return denied
        current = store_of()
        if current is None:
            return json_error(503, "Saves are not configured")
        if not app.state.writes.allow(client_ip(request)):
            return json_error(429, "Too many requests")
        raw = await request.body()
        if len(raw) > MAX_SAVE_BYTES:
            return json_error(413, "Save is too large")
        try:
            payload = json.loads(raw or b"{}")
        except Exception:  # noqa: BLE001 - malformed JSON
            return json_error(400, "Invalid JSON body")
        state = payload.get("state") if isinstance(payload, dict) else None
        if not isinstance(state, dict):
            return json_error(400, "state must be an object")
        try:
            current.store_save(player_id, state)
        except DatabaseUnavailable:
            return json_error(503, "Save storage is unreachable right now")
        except Exception:  # noqa: BLE001
            return json_error(500, "Internal server error")
        return JSONResponse({"success": True})

    # ---- diagnostics ----------------------------------------------------
    # Which deployment is this, and did the token reach it? Names only, never
    # a value, so it is safe to leave in place.

    @app.get("/api/diag")
    def diag() -> JSONResponse:
        commit = (os.getenv("VERCEL_GIT_COMMIT_SHA") or "")[:7]
        telegram = sorted(k for k in os.environ if k.upper().startswith("TELEGRAM"))
        return JSONResponse(
            {
                "commit": commit or None,
                "vercelEnv": os.getenv("VERCEL_ENV") or None,
                "telegramNames": telegram,
                "telegramVerified": bool(app.state.bot_token),
                "channel": CHANNEL,
                "google": bool(os.getenv("GOOGLE_CLIENT_ID", "").strip()),
                "googleClientId": os.getenv("GOOGLE_CLIENT_ID", "").strip() or None,
                "botTokenPresent": bool(app.state.bot_token),
                "botTokenLooksValid": bool(
                    re.fullmatch(r"\d{5,}:[A-Za-z0-9_-]{20,}", app.state.bot_token or "")
                ),
                "botUsername": bot_username(app.state.bot_token),
                "broadcast": bool((os.getenv("BROADCAST_SECRET") or "").strip()),
                "googleError": getattr(app.state, "last_google", None),
                "lastUpdate": getattr(app.state, "last_update", None),
                "lastSend": last_send(),
                "lastInit": getattr(app.state, "last_init", None),
            }
        )

    # ---- telemetry ------------------------------------------------------
    # Counts only. One row per (day, metric); there is no per-player row and
    # nothing here can be traced back to a person. See SECURITY.md.

    @app.post("/api/telemetry")
    async def telemetry_ingest(request: Request) -> JSONResponse:
        if not app.state.telemetry.allow(client_ip(request)):
            return json_error(429, "Too many requests")
        raw = await request.body()
        if len(raw) > TELEMETRY_MAX_BYTES:
            return json_error(413, "Telemetry body is too large")
        try:
            payload = json.loads(raw or b"{}")
        except Exception:  # noqa: BLE001 - malformed JSON
            return json_error(400, "Invalid JSON body")
        items, problem = validate_telemetry(payload)
        if items is None:
            return json_error(400, problem)
        current = store_of()
        if current is None:
            return JSONResponse({"ok": True, "stored": False})
        try:
            current.bump_telemetry(datetime.now(timezone.utc).date(), items)
        except DatabaseUnavailable:
            return JSONResponse({"ok": True, "stored": False})
        except Exception:  # noqa: BLE001 - a lost count must not break a page
            return JSONResponse({"ok": True, "stored": False})
        return JSONResponse({"ok": True, "stored": True, "metrics": len(items)})

    @app.get("/api/telemetry/summary")
    def telemetry_summary(request: Request, days: int = 7) -> JSONResponse:
        if not app.state.reads.allow(client_ip(request)):
            return json_error(429, "Too many requests")
        wanted = max(1, min(31, days))
        current = store_of()
        if current is None:
            return JSONResponse({"days": wanted, "metrics": [], "totals": {}})
        try:
            rows = current.telemetry_summary(wanted)
        except DatabaseUnavailable:
            return json_error(503, "Telemetry is unreachable right now")
        totals: dict[str, int] = {}
        for row in rows:
            totals[row["name"]] = totals.get(row["name"], 0) + int(row["total"])
        return JSONResponse({"days": wanted, "metrics": rows, "totals": totals})

    @app.get("/api/asset-check")
    def asset_check() -> JSONResponse:
        """What the deployed function can actually see.

        The host returns 500 for /models/*.glb while the same files serve fine
        locally, and the runtime logs show nothing unusual. This reports the
        resolved path, what is in it, and the exact exception when reading one,
        so the failure stops being a guess.
        """
        root = static_dir or os.path.join(
            os.path.dirname(os.path.abspath(__file__)), "..", "public"
        )
        root = os.path.abspath(root)
        report: dict[str, Any] = {"root": root, "rootExists": os.path.isdir(root)}
        for folder in ("models", "vendor"):
            path = os.path.join(root, folder)
            entry: dict[str, Any] = {"exists": os.path.isdir(path)}
            try:
                names = sorted(os.listdir(path))[:6] if entry["exists"] else []
                entry["first"] = names
                entry["count"] = len(os.listdir(path)) if entry["exists"] else 0
            except Exception as exc:                       # noqa: BLE001
                entry["listError"] = f"{type(exc).__name__}: {exc}"
            report[folder] = entry

        probe = os.path.join(root, "models", "hero.glb")
        try:
            report["probe"] = {
                "path": probe,
                "exists": os.path.isfile(probe),
                "size": os.path.getsize(probe) if os.path.isfile(probe) else None,
            }
            with open(probe, "rb") as handle:
                report["probe"]["firstBytes"] = list(handle.read(4))
        except Exception as exc:                           # noqa: BLE001
            report["probeError"] = f"{type(exc).__name__}: {exc}"
        return JSONResponse(report)

    @app.get("/api/asset/{folder}/{name}")
    def asset_chunk(folder: str, name: str, i: int = 0) -> JSONResponse:
        """One slice of a file, base64, as JSON.

        The deployed host will not send these files whole: a 23 KB model answers
        500 while a 49 KB stylesheet answers 200, so the body size or its type
        trips something in the runtime. A JSON string of 24 KB always goes
        through, so the client asks for the file in slices and puts it back
        together. Slower than a static file, and it works.
        """
        if folder not in ("models", "vendor"):
            return json_error(404, "Not found")
        root = static_dir or os.path.join(
            os.path.dirname(os.path.abspath(__file__)), "..", "public"
        )
        base = os.path.abspath(os.path.join(root, folder))
        target = os.path.abspath(os.path.join(base, name))
        if not target.startswith(base + os.sep) or not os.path.isfile(target):
            return json_error(404, "Not found")
        with open(target, "rb") as handle:
            data = handle.read()
        size = 24 * 1024
        total = max(1, (len(data) + size - 1) // size)
        if i < 0 or i >= total:
            return json_error(400, "No such slice")
        part = data[i * size:(i + 1) * size]
        return JSONResponse({
            "i": i,
            "total": total,
            "size": len(data),
            "b64": base64.b64encode(part).decode("ascii"),
        })

    @app.get("/api/{rest:path}")
    def unknown_api(rest: str) -> JSONResponse:
        return json_error(404, "Not found")

    # ---------------------------------------------------------- static -----

    directory = static_dir or os.path.join(
        os.path.dirname(os.path.abspath(__file__)), "..", "public"
    )

    # Binary assets get a route of their own, before the catch-all mount.
    #
    # The deployed host has been returning 500 for .glb and .js files served
    # through the static mount while serving .css and .svg from the same folder
    # fine. A FileResponse with the media type set here does not go through that
    # path at all, so the models arrive even if the mount keeps misbehaving.
    ASSET_TYPES = {
        ".glb": "application/octet-stream",
        ".gltf": "model/gltf+json",
        ".png": "application/octet-stream",
        ".jpg": "image/jpeg",
        ".webp": "image/webp",
        ".svg": "image/svg+xml",
        ".js": "application/javascript; charset=utf-8",
        ".mjs": "application/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".txt": "text/plain; charset=utf-8",
        ".md": "text/plain; charset=utf-8",
    }

    @app.get("/models/{name:path}")
    def model_file(name: str) -> Any:
        return _asset_response(directory, "models", name)

    @app.get("/vendor/{name:path}")
    def vendor_file(name: str) -> Any:
        return _asset_response(directory, "vendor", name)

    def _asset_response(root: str, folder: str, name: str) -> Any:
        base = os.path.abspath(os.path.join(root, folder))
        target = os.path.abspath(os.path.join(base, name))
        # no traversal out of the asset folder, however the path is written
        if not target.startswith(base + os.sep) or not os.path.isfile(target):
            raise StarletteHTTPException(status_code=404)
        ext = os.path.splitext(target)[1].lower()
        media = ASSET_TYPES.get(ext, "application/octet-stream")
        # in memory, not streamed: the host 500s on streamed bodies
        with open(target, "rb") as handle:
            body = handle.read()
        return Response(
            body,
            media_type=media,
            headers={"cache-control": "public, max-age=604800"},
        )

    if os.path.isdir(directory):
        app.mount("/", GameStatic(directory=directory, html=True), name="game")

    return app


class GameStatic(StaticFiles):
    """Static files with cache headers that suit a game build.

    The page shell is never cached. Its asset URLs carry the deploy id, so a new
    deploy asks the browser for new files — and each file can then be cached for
    a year without a stale copy ever being possible. That mismatch (fresh HTML,
    day-old JavaScript) is what makes buttons look dead.
    """

    async def get_response(self, path: str, scope: Any) -> Any:  # type: ignore[override]
        shell = path in ("", ".", "index.html")
        if shell:
            index = Path(self.directory) / "index.html"
            try:
                html = index.read_text(encoding="utf-8")
            except OSError:
                raise StarletteHTTPException(status_code=404) from None
            if BUILD_ID:
                html = re.sub(r"\?v=[0-9A-Za-z._-]+", f"?v={BUILD_ID}", html)
                html = re.sub(
                    r'(<meta name="zendrift-build" content=")[^"]*(")',
                    rf"\g<1>{BUILD_ID}\g<2>",
                    html,
                )
            response = HTMLResponse(html, headers={"content-type": "text/html; charset=utf-8"})
        else:
            # Read the file into memory and answer with a plain Response.
            #
            # StaticFiles and FileResponse both STREAM the body through a
            # background task, and the deployed host returns 500 for every
            # streamed file above about 50 KB - while the same file answers 200
            # here, and /api/asset-check on the host proves the file is present,
            # 118 KB, starting with the glTF magic. A whole body in one response
            # has no streaming to fail.
            try:
                target = Path(self.directory) / path
                if not target.is_file():
                    raise StarletteHTTPException(status_code=404)
                data = target.read_bytes()
                response = Response(
                    data,
                    media_type=mimetypes.guess_type(str(target))[0] or "application/octet-stream",
                )
            except StarletteHTTPException as exc:
                # A deep link with no file extension boots the game instead of 404.
                if exc.status_code == 404 and "." not in path.rsplit("/", 1)[-1]:
                    return await self.get_response("index.html", scope)
                raise

        if shell:
            response.headers["cache-control"] = "no-cache, no-store, must-revalidate"
            response.headers["cdn-cache-control"] = "no-store"
            response.headers["vercel-cdn-cache-control"] = "no-store"
        elif path.endswith((".js", ".mjs", ".css")):
            # Modules import each other by plain path (/engine/game.js), and the
            # browser has no build id to compare there. A year-long immutable
            # copy of a module is exactly how a fresh main.js ends up talking to
            # an old game.js - which is a page where every button is dead.
            # Revalidate instead: the file has an ETag, so this costs a 304.
            response.headers["cache-control"] = "no-cache, must-revalidate"
            # Some hosts and proxies refuse a bare "text/javascript"; the
            # application/javascript form with a charset is understood everywhere.
            if path.endswith((".js", ".mjs")):
                response.headers["content-type"] = "application/javascript; charset=utf-8"
        else:
            # Images, fonts, the GIF: the HTML that points at them is never
            # cached, so a stale picture is impossible.
            response.headers["cache-control"] = "public, max-age=604800"
        response.headers["x-content-type-options"] = "nosniff"
        return response
