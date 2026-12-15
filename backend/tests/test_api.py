"""Tests for the Python backend.

Run with:  cd backend && python -m pytest -q
"""

from __future__ import annotations

import json
import os
import sys

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))

from backend.app import (  # noqa: E402
    DatabaseUnavailable,
    Entry,
    Limiter,
    create_app,
    validate_entry,
)
from backend.db import PROFILES_SCHEMA, normalize_dsn  # noqa: E402


# --------------------------------------------------------------------------- #
# Fake store — the tests never touch Postgres.
# --------------------------------------------------------------------------- #

class FakeStore:
    def __init__(self, rows=None, fail_on=None):
        self.saves = {}
        self.profiles = {}
        self.accounts = {}
        self.sessions = {}
        self.identities = {}
        self.rows = list(rows or [])
        self.fail_on = fail_on
        self.saved = []
        self.next_id = 0

    def create_account(self, kind, identifier, password_hash, player_id, account_id):
        if identifier in self.accounts:
            return False
        self.accounts[identifier] = {
            "id": account_id, "kind": kind, "identifier": identifier,
            "password_hash": password_hash, "player_id": player_id,
        }
        return True

    def account_by_identifier(self, identifier):
        return self.accounts.get(identifier)

    def identity_player(self, identity):
        return self.identities.get(identity)

    def link_identity(self, identity, player_id):
        self.identities[identity] = player_id

    def account_by_player(self, player_id):
        for acc in self.accounts.values():
            if acc["player_id"] == player_id:
                return acc
        return None

    def create_session(self, token_hash, player_id, expires_at):
        self.sessions[token_hash] = player_id

    def session_player(self, token_hash):
        return self.sessions.get(token_hash)

    def delete_session(self, token_hash):
        self.sessions.pop(token_hash, None)

    def load_profile(self, player_id):
        return self.profiles.get(player_id)

    def create_profile(self, player_id, hero_name, gender):
        if player_id in self.profiles:
            return False
        from datetime import datetime, timezone

        self.profiles[player_id] = {
            "hero_name": hero_name,
            "gender": gender,
            "created_at": datetime.now(timezone.utc),
            "name_changed_at": None,
        }
        return True

    def rename_profile(self, player_id, hero_name):
        from datetime import datetime, timezone

        row = self.profiles.get(player_id)
        if row is None:
            return False
        row["hero_name"] = hero_name
        row["name_changed_at"] = datetime.now(timezone.utc)
        return True

    def load_save(self, player_id):
        return self.saves.get(player_id)

    def store_save(self, player_id, state):
        self.saves[player_id] = state

    def bump_telemetry(self, day, items):
        if self.fail_on == "telemetry":
            raise RuntimeError("boom")
        self.telemetry = getattr(self, "telemetry", {})
        for name, amount in items:
            self.telemetry[name] = self.telemetry.get(name, 0) + amount

    def telemetry_summary(self, days=7):
        return [
            {"day": "2026-12-05", "name": name, "total": total}
            for name, total in getattr(self, "telemetry", {}).items()
        ]


    def ping(self):
        if self.fail_on == "ping":
            raise RuntimeError("db down")

    def top(self, limit=10):
        if self.fail_on == "top":
            raise RuntimeError("boom")
        return self.rows[:limit]

    def save(self, entry):
        if self.fail_on == "save":
            raise RuntimeError("boom")
        self.next_id += 1
        self.saved.append(entry)
        self.rows.append(entry)
        return self.next_id


@pytest.fixture
def static_dir(tmp_path):
    (tmp_path / "index.html").write_text("<!doctype html><title>ZenDrift</title>")
    (tmp_path / "style.css").write_text("body{margin:0}")
    (tmp_path / "engine").mkdir()
    (tmp_path / "engine" / "game.js").write_text("export const x = 1;")
    (tmp_path / "logo.svg").write_text("<svg xmlns='http://www.w3.org/2000/svg'/>")
    return str(tmp_path)


def make_client(store=None, static_dir=None, **kwargs):
    app = create_app(store=store, static_dir=static_dir, **kwargs)
    return TestClient(app)


# --------------------------------------------------------------------------- #
# Health
# --------------------------------------------------------------------------- #

def test_health_ok(static_dir):
    client = make_client(FakeStore(), static_dir)
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json() == {"ok": True, "db": True}


def test_health_without_database(static_dir):
    client = make_client(None, static_dir)
    response = client.get("/api/health")
    assert response.status_code == 503
    assert response.json()["db"] is False


def test_health_when_database_is_down(static_dir):
    client = make_client(FakeStore(fail_on="ping"), static_dir)
    assert client.get("/api/health").status_code == 503


# --------------------------------------------------------------------------- #
# Legends
# --------------------------------------------------------------------------- #

def test_list_legends(static_dir):
    store = FakeStore([Entry("Kiran", 6, 412, 37), Entry("Babai", 3, 620, 12)])
    response = make_client(store, static_dir).get("/api/legends")
    assert response.status_code == 200
    rows = response.json()
    assert len(rows) == 2
    assert rows[0] == {"hero_name": "Kiran", "level": 6, "run_seconds": 412, "kills": 37}


def test_list_legends_without_database_is_empty(static_dir):
    response = make_client(None, static_dir).get("/api/legends")
    assert response.status_code == 200
    assert response.json() == []


def test_save_legend(static_dir):
    store = FakeStore()
    response = make_client(store, static_dir).post(
        "/api/legends",
        json={"heroName": "Kiran", "level": 6, "runSeconds": 412, "kills": 37},
    )
    assert response.status_code == 200
    assert response.json()["success"] is True
    assert len(store.saved) == 1
    assert store.saved[0] == Entry("Kiran", 6, 412, 37)


def test_save_legend_escapes_markup(static_dir):
    store = FakeStore()
    make_client(store, static_dir).post(
        "/api/legends",
        json={"heroName": "<script>", "level": 2, "runSeconds": 10, "kills": 1},
    )
    assert store.saved[0].hero_name == "&lt;script&gt;"


@pytest.mark.parametrize(
    "payload",
    [
        {"level": 2, "runSeconds": 10, "kills": 1},
        {"heroName": "", "level": 2, "runSeconds": 10, "kills": 1},
        {"heroName": "this-name-is-way-too-long", "level": 2, "runSeconds": 10, "kills": 1},
        {"heroName": "A", "level": 0, "runSeconds": 10, "kills": 1},
        {"heroName": "A", "level": 100, "runSeconds": 10, "kills": 1},
        {"heroName": "A", "level": 2, "runSeconds": -1, "kills": 1},
        {"heroName": "A", "level": 2, "runSeconds": 99999, "kills": 1},
        {"heroName": "A", "level": 2, "runSeconds": 10, "kills": -1},
        {"heroName": "A", "level": 2.5, "runSeconds": 10, "kills": 1},
        {"heroName": "A", "level": True, "runSeconds": 10, "kills": 1},
        {"heroName": "A", "level": 2, "runSeconds": 10, "kills": 1, "cheat": True},
    ],
)
def test_save_legend_rejects_bad_payloads(static_dir, payload):
    store = FakeStore()
    response = make_client(store, static_dir).post("/api/legends", json=payload)
    assert response.status_code == 400, response.text
    assert store.saved == []


def test_save_legend_rejects_broken_json(static_dir):
    client = make_client(FakeStore(), static_dir)
    response = client.post(
        "/api/legends", content=b"nonsense", headers={"content-type": "application/json"}
    )
    assert response.status_code == 400


def test_save_legend_without_database(static_dir):
    response = make_client(None, static_dir).post(
        "/api/legends",
        json={"heroName": "A", "level": 2, "runSeconds": 10, "kills": 1},
    )
    assert response.status_code == 503


def test_rate_limit_stops_the_third_write(static_dir):
    client = make_client(FakeStore(), static_dir, write_per_minute=2)
    payload = {"heroName": "A", "level": 2, "runSeconds": 10, "kills": 1}
    assert client.post("/api/legends", json=payload).status_code == 200
    assert client.post("/api/legends", json=payload).status_code == 200
    assert client.post("/api/legends", json=payload).status_code == 429


# --------------------------------------------------------------------------- #
# Routing and static files
# --------------------------------------------------------------------------- #

def test_unknown_api_path_is_json_404(static_dir):
    response = make_client(FakeStore(), static_dir).get("/api/nope")
    assert response.status_code == 404
    assert response.headers["content-type"].startswith("application/json")


def test_config_exposes_the_websocket_url(static_dir):
    body = make_client(FakeStore(), static_dir, ws_url="wss://example.test/ws").get(
        "/api/config"
    ).json()
    assert body["wsUrl"] == "wss://example.test/ws"
    assert body["realtime"] is True


def test_config_reports_no_realtime_on_serverless(static_dir):
    body = make_client(FakeStore(), static_dir, realtime=False).get("/api/config").json()
    assert body["realtime"] is False


def test_version_reports_python(static_dir):
    body = make_client(FakeStore(), static_dir).get("/api/version").json()
    assert body["server"] == "python-fastapi"
    assert body["storage"] == "postgres"


def test_static_files(static_dir):
    client = make_client(FakeStore(), static_dir)

    index = client.get("/")
    assert index.status_code == 200
    assert "ZenDrift" in index.text
    assert "no-store" in index.headers["cache-control"]
    assert index.headers["vercel-cdn-cache-control"] == "no-store"

    # Modules are imported by plain path, with no build id in the URL, so they
    # must be revalidated rather than trusted for a year: a cached old module
    # next to a fresh main.js is a page where nothing works.
    css = client.get("/style.css")
    assert css.status_code == 200
    assert "no-cache" in css.headers["cache-control"]

    nested = client.get("/engine/game.js")
    assert nested.status_code == 200
    assert "no-cache" in nested.headers["cache-control"]

    # pictures may be cached: the HTML that points at them never is
    picture = client.get("/logo.svg")
    assert picture.status_code == 200
    assert picture.headers["cache-control"].startswith("public")
    assert "export const" in nested.text

    assert client.get("/missing.js").status_code == 404


def test_a_missing_page_is_a_real_404(static_dir):
    """The site is six real pages, not a shell that swallows every path.

    An unknown URL used to be answered with the welcome page and a 200, which
    made every dead link and mistyped address look like a working page.
    """
    response = make_client(FakeStore(), static_dir).get("/play/now")
    assert response.status_code == 404
    assert "not found" in response.text.lower()
    assert "no-store" in response.headers.get("cache-control", "")


def test_every_page_the_nav_links_to_exists(static_dir):
    """A link in the header must land on a page, not on the welcome page."""
    client = make_client(FakeStore(), static_dir)
    for path in ("/", "/world", "/inside", "/ranks", "/studio", "/help",
                 "/help/night", "/help/play-on-a-phone", "/play",
                 "/privacy", "/terms"):
        response = client.get(path)
        assert response.status_code == 200, path
        assert "text/html" in response.headers["content-type"], path
        assert "no-store" in response.headers.get("cache-control", ""), path


# --------------------------------------------------------------------------- #
# Units
# --------------------------------------------------------------------------- #

def test_validate_entry_units():
    entry, problem = validate_entry("  Kiran  ", 5, 300, 20)
    assert problem == "" and entry == Entry("Kiran", 5, 300, 20)

    entry, _ = validate_entry("<b>Kiran</b>", 5, 300, 20)
    assert entry.hero_name == "&lt;b&gt;Kiran&lt;/b&gt;"

    entry, _ = validate_entry("Ki\u0000ran", 5, 300, 20)
    assert entry.hero_name == "Kiran"

    assert validate_entry(None, 5, 300, 20)[0] is None
    assert validate_entry("A", "5", 300, 20)[0] is None


def test_limiter_window_resets():
    limiter = Limiter(limit=2, period=0.05)
    assert limiter.allow("ip") and limiter.allow("ip")
    assert not limiter.allow("ip")
    import time as _time

    _time.sleep(0.06)
    assert limiter.allow("ip")
    assert limiter.allow("other")


def test_profiles_schema_migrates_a_table_from_an_earlier_release():
    """A `profiles` table made before `name_key` existed must gain the column.

    CREATE TABLE IF NOT EXISTS leaves such a table untouched, and the index on
    `name_key` then fails with "column does not exist" — which took every
    account, save and profile call down with a 503. The migration has to run
    before anything that uses the column.
    """
    added = PROFILES_SCHEMA.index("ADD COLUMN IF NOT EXISTS name_key")
    assert added < PROFILES_SCHEMA.index("profiles_name_key")
    for column in ("gender", "created_at", "name_changed_at"):
        assert f"ADD COLUMN IF NOT EXISTS {column}" in PROFILES_SCHEMA, column


def test_normalize_dsn():
    assert normalize_dsn("postgres://u:p@h:5432/db") == "postgres://u:p@h:5432/db?sslmode=require"
    assert normalize_dsn("postgresql://u:p@h/db?sslmode=disable") == "postgresql://u:p@h/db?sslmode=disable"
    assert (
        normalize_dsn("postgres://u:p@h/db?uselibpqcompat=true&sslmode=disable")
        == "postgres://u:p@h/db?sslmode=disable"
    )
    assert normalize_dsn("host=localhost dbname=zen") == "host=localhost dbname=zen"
    with pytest.raises(ValueError):
        normalize_dsn("")


# --------------------------------------------------------------------------- #
# A database that is down is a 503, not a 500.
# --------------------------------------------------------------------------- #

class DownStore:
    def ping(self):
        raise DatabaseUnavailable("database unavailable")

    def top(self, limit=10):
        raise DatabaseUnavailable("database unavailable")

    def save(self, entry):
        raise DatabaseUnavailable("database unavailable")


def test_list_legends_503_when_database_is_unreachable(static_dir):
    response = make_client(DownStore(), static_dir).get("/api/legends")
    assert response.status_code == 503
    assert "unreachable" in response.json()["error"]


def test_save_legend_503_when_database_is_unreachable(static_dir):
    response = make_client(DownStore(), static_dir).post(
        "/api/legends", json={"heroName": "A", "level": 2, "runSeconds": 10, "kills": 1}
    )
    assert response.status_code == 503


def test_lazy_store_fails_fast_inside_the_cooldown(monkeypatch):
    from backend import db as dbmod

    attempts = {"n": 0}

    class Boom:
        def __init__(self, dsn, **kwargs):
            attempts["n"] += 1
            raise RuntimeError("cannot connect")

    monkeypatch.setattr(dbmod, "PostgresStore", Boom)
    store = dbmod.LazyStore("postgresql://user@127.0.0.1:1/none", cache_seconds=0, cooldown=60)

    with pytest.raises(DatabaseUnavailable):
        store.top(5)
    assert attempts["n"] == 1

    with pytest.raises(DatabaseUnavailable):
        store.top(5)
    assert attempts["n"] == 1, "a second call inside the cooldown must not reconnect"


# --------------------------------------------------------------------------- #
# Progress saves
# --------------------------------------------------------------------------- #

def test_save_round_trip(static_dir):
    client = make_client(FakeStore(), static_dir)
    state = {"level": 3, "hp": 70, "x": 120, "y": 300, "kills": 7}

    assert client.get("/api/save/tg:12345").status_code == 404

    put = client.put("/api/save/tg:12345", json={"state": state})
    assert put.status_code == 200 and put.json()["success"] is True

    got = client.get("/api/save/tg:12345")
    assert got.status_code == 200
    assert got.json()["state"] == state


def test_save_rejects_bad_ids(static_dir):
    client = make_client(FakeStore(), static_dir)
    for bad in ["nobody", "tg:", "xx:1", "tg:" + "a" * 80]:
        assert client.put(f"/api/save/{bad}", json={"state": {}}).status_code == 400


def test_save_rejects_bad_bodies(static_dir):
    client = make_client(FakeStore(), static_dir)
    assert client.put("/api/save/dev:abc", json={"state": "nope"}).status_code == 400
    assert client.put("/api/save/dev:abc", json={}).status_code == 400
    huge = {"state": {"blob": "x" * 20000}}
    assert client.put("/api/save/dev:abc", json=huge).status_code == 413


def test_save_without_a_database_is_503(static_dir):
    client = make_client(None, static_dir)
    assert client.get("/api/save/tg:1").status_code == 503
    assert client.put("/api/save/tg:1", json={"state": {}}).status_code == 503


# --------------------------------------------------------------------------- #
# Telegram verification guards the saves
# --------------------------------------------------------------------------- #

TOKEN = "123456:TEST-TOKEN"


def signed(user_id: int, token: str = TOKEN) -> str:
    """A payload Telegram would sign for this user."""
    import hashlib
    import hmac
    import json as _json
    import time as _time

    fields = {
        "auth_date": str(int(_time.time())),
        "query_id": "AAF",
        "user": _json.dumps({"id": user_id}, separators=(",", ":")),
    }
    secret = hmac.new(b"WebAppData", token.encode(), hashlib.sha256).digest()
    check = "\n".join(f"{k}={fields[k]}" for k in sorted(fields))
    digest = hmac.new(secret, check.encode(), hashlib.sha256).hexdigest()
    return "&".join(f"{k}={v}" for k, v in fields.items()) + f"&hash={digest}"


def test_session_reports_verification_is_off(static_dir):
    body = make_client(FakeStore(), static_dir).post("/api/session").json()
    assert body["verified"] is False and body["playerId"] is None


def test_session_verifies_a_real_payload(static_dir):
    client = make_client(FakeStore(), static_dir, bot_token=TOKEN)
    ok = client.post("/api/session", headers={"x-telegram-init-data": signed(42)})
    assert ok.status_code == 200
    assert ok.json() == {"verified": True, "playerId": "tg:42", "version": ok.json()["version"]}

    bad = client.post("/api/session", headers={"x-telegram-init-data": "auth_date=1&hash=deadbeef"})
    assert bad.status_code == 401


def test_saves_require_a_verified_payload_when_configured(static_dir):
    store = FakeStore()
    client = make_client(store, static_dir, bot_token=TOKEN)

    assert client.get("/api/save/tg:42").status_code == 401
    assert client.put("/api/save/tg:42", json={"state": {}}).status_code == 401
    # a browser player (dev:) is still fine without a Telegram payload
    assert client.put("/api/save/dev:abc", json={"state": {"level": 1}}).status_code == 200

    own = client.put(
        "/api/save/tg:42", json={"state": {"level": 2}}, headers={"x-telegram-init-data": signed(42)}
    )
    assert own.status_code == 200
    assert store.saves["tg:42"] == {"level": 2}


def test_a_player_cannot_touch_someone_elses_save(static_dir):
    client = make_client(FakeStore(), static_dir, bot_token=TOKEN)
    stolen = client.get("/api/save/tg:99", headers={"x-telegram-init-data": signed(42)})
    assert stolen.status_code == 403
    stolen_write = client.put(
        "/api/save/tg:99", json={"state": {"level": 99}}, headers={"x-telegram-init-data": signed(42)}
    )
    assert stolen_write.status_code == 403


def test_saves_stay_open_when_no_bot_token_is_configured(static_dir):
    client = make_client(FakeStore(), static_dir)
    assert client.put("/api/save/dev:abc", json={"state": {"level": 1}}).status_code == 200


def test_security_headers_are_present(static_dir):
    response = make_client(FakeStore(), static_dir).get("/api/health")
    assert response.headers["x-content-type-options"] == "nosniff"
    csp = response.headers["content-security-policy"]

    # Parse the policy into directives, then compare whole tokens. A substring
    # check on a header is exactly the pattern that lets a lookalike origin
    # through, so the test does it properly too.
    directives = {}
    for part in csp.split(";"):
        part = part.strip()
        if not part:
            continue
        name, _, rest = part.partition(" ")
        directives[name] = rest.split()

    assert directives.get("default-src") == ["'self'"]
    ancestors = directives.get("frame-ancestors", [])
    # the game is embedded on the Noval Network site, and inside Telegram
    assert "https://noval-network.vercel.app" in ancestors
    assert "https://web.telegram.org" in ancestors
    assert "'self'" in ancestors
    # X-Frame-Options would override the CSP and block the embed
    assert "x-frame-options" not in {k.lower() for k in response.headers}
    assert response.headers["referrer-policy"] == "strict-origin-when-cross-origin"


# --------------------------------------------------------------------------- #
# One character per account
# --------------------------------------------------------------------------- #

def test_a_new_account_has_no_character(static_dir):
    body = make_client(FakeStore(), static_dir).get("/api/profile/dev:abc").json()
    assert body["exists"] is False


def test_creating_a_character_and_reading_it_back(static_dir):
    client = make_client(FakeStore(), static_dir)

    created = client.post("/api/profile/dev:abc", json={"name": "Kiran", "gender": "f"})
    assert created.status_code == 201
    assert created.json()["gender"] == "f"

    again = client.post("/api/profile/dev:abc", json={"name": "Someone else"})
    assert again.status_code == 409, "a second character must be refused"

    profile = client.get("/api/profile/dev:abc").json()
    assert profile["exists"] is True
    assert profile["name"] == "Kiran"
    assert profile["gender"] == "f"
    assert profile["canRename"] is True


def test_a_name_can_change_once_a_month(static_dir):
    client = make_client(FakeStore(), static_dir)
    client.post("/api/profile/dev:abc", json={"name": "Kiran"})

    first = client.patch("/api/profile/dev:abc", json={"name": "Kiron"})
    assert first.status_code == 200
    assert first.json()["name"] == "Kiron"
    assert first.json()["canRename"] is False

    second = client.patch("/api/profile/dev:abc", json={"name": "Kiran again"})
    assert second.status_code == 429
    assert "day" in second.json()["error"]

    assert client.get("/api/profile/dev:abc").json()["name"] == "Kiron"


def test_profile_names_are_validated_and_escaped(static_dir):
    client = make_client(FakeStore(), static_dir)
    assert client.post("/api/profile/dev:abc", json={"name": ""}).status_code == 400
    assert client.post("/api/profile/dev:abc", json={"name": "x" * 40}).status_code == 400
    made = client.post("/api/profile/dev:abc", json={"name": "<b>Bo</b>"})
    assert made.status_code == 201
    assert made.json()["name"] == "&lt;b&gt;Bo&lt;/b&gt;"


def test_a_telegram_profile_needs_proof(static_dir):
    client = make_client(FakeStore(), static_dir, bot_token=TOKEN)
    assert client.get("/api/profile/tg:42").status_code == 401
    ok = client.get("/api/profile/tg:42", headers={"x-telegram-init-data": signed(42)})
    assert ok.status_code == 200


# --------------------------------------------------------------------------- #
# Signing in
# --------------------------------------------------------------------------- #

def test_register_then_login_then_whoami(static_dir):
    client = make_client(FakeStore(), static_dir)

    made = client.post("/api/auth/register", json={"email": "Kiran@Example.com", "password": "hunter2hunter"})
    assert made.status_code == 201
    body = made.json()
    assert body["playerId"].startswith("acc:")
    token = body["token"]

    me = client.get("/api/auth/me", headers={"authorization": f"Bearer {token}"})
    assert me.status_code == 200 and me.json()["playerId"] == body["playerId"]

    again = client.post("/api/auth/register", json={"email": "kiran@example.com", "password": "another one"})
    assert again.status_code == 409, "the same email cannot register twice"

    good = client.post("/api/auth/login", json={"email": "kiran@example.com", "password": "hunter2hunter"})
    assert good.status_code == 200
    bad = client.post("/api/auth/login", json={"email": "kiran@example.com", "password": "wrong password"})
    assert bad.status_code == 401


def test_registration_rejects_junk(static_dir):
    client = make_client(FakeStore(), static_dir)
    assert client.post("/api/auth/register", json={"email": "not-an-email", "password": "longenough"}).status_code == 400
    assert client.post("/api/auth/register", json={"email": "a@b.co", "password": "short"}).status_code == 400


def test_a_session_is_needed_to_touch_an_account_save(static_dir):
    store = FakeStore()
    client = make_client(store, static_dir)
    token = client.post(
        "/api/auth/register", json={"email": "a@b.co", "password": "longenough1"}
    ).json()
    player = token["playerId"]

    assert client.get(f"/api/save/{player}").status_code == 401, "no token, no save"

    ok = client.put(
        f"/api/save/{player}",
        json={"state": {"level": 4}},
        headers={"authorization": f"Bearer {token['token']}"},
    )
    assert ok.status_code == 200
    assert store.saves[player] == {"level": 4}

    other = client.post(
        "/api/auth/register", json={"email": "c@d.co", "password": "longenough2"}
    ).json()
    stolen = client.get(
        f"/api/save/{player}", headers={"authorization": f"Bearer {other['token']}"}
    )
    assert stolen.status_code == 403


def test_telegram_sign_in_registers_and_logs_in(static_dir):
    client = make_client(FakeStore(), static_dir, bot_token=TOKEN)

    first = client.post("/api/auth/telegram", headers={"x-telegram-init-data": signed(777)})
    assert first.status_code == 200
    assert first.json()["playerId"] == "tg:777"

    second = client.post("/api/auth/telegram", headers={"x-telegram-init-data": signed(777)})
    assert second.status_code == 200
    assert second.json()["playerId"] == "tg:777", "the same person gets the same id"

    refused = client.post("/api/auth/telegram", headers={"x-telegram-init-data": "auth_date=1&hash=x"})
    assert refused.status_code == 401


def test_logout_kills_the_session(static_dir):
    client = make_client(FakeStore(), static_dir)
    token = client.post(
        "/api/auth/register", json={"email": "e@f.co", "password": "longenough3"}
    ).json()["token"]
    headers = {"authorization": f"Bearer {token}"}
    assert client.get("/api/auth/me", headers=headers).status_code == 200
    assert client.post("/api/auth/logout", headers=headers).status_code == 200
    assert client.get("/api/auth/me", headers=headers).status_code == 401


# --------------------------------------------------------------------------- #
# Telemetry: counts, never people.
# --------------------------------------------------------------------------- #

def test_telemetry_accepts_a_small_report_and_folds_it_in(static_dir):
    store = FakeStore()
    client = make_client(store, static_dir)
    report = {
        "features": {"run_start": 2, "lobby_store": 1},
        "sessionSeconds": 93,
        "ttffMs": 410,
        "loadFailures": 0,
        "networkErrors": 1,
        "deviceClass": "phone",
        "version": "v3.0.0",
    }
    response = client.post("/api/telemetry", json=report)
    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is True and body["stored"] is True
    assert store.telemetry["feature:run_start"] == 2
    assert store.telemetry["device:phone"] == 1
    assert store.telemetry["sessionSeconds"] == 93
    assert store.telemetry["networkErrors"] == 1


def test_telemetry_summary_adds_the_days_up(static_dir):
    store = FakeStore()
    client = make_client(store, static_dir)
    client.post("/api/telemetry", json={"features": {"run_start": 2}, "deviceClass": "desktop"})
    client.post("/api/telemetry", json={"features": {"run_start": 3}, "deviceClass": "desktop"})
    summary = client.get("/api/telemetry/summary?days=7").json()
    assert summary["days"] == 7
    assert summary["totals"]["feature:run_start"] == 5
    assert summary["totals"]["device:desktop"] == 2


@pytest.mark.parametrize(
    "payload",
    [
        {"features": {"run_start": -1}},
        {"features": {"Bad Name": 1}},
        {"features": {"run_start": True}},
        {"features": "nope"},
        {"sessionSeconds": -5},
        {"sessionSeconds": 10**9},
        {"deviceClass": "toaster"},
        {"playerId": "tg:1"},
        {"features": {f"f{i}": 1 for i in range(30)}},
    ],
)
def test_telemetry_rejects_a_bad_report(static_dir, payload):
    response = make_client(FakeStore(), static_dir).post("/api/telemetry", json=payload)
    assert response.status_code == 400


def test_telemetry_body_is_capped(static_dir):
    big = '{"features": {"run_start": 1}, "version": "' + "x" * 5000 + '"}'
    response = make_client(FakeStore(), static_dir).post(
        "/api/telemetry", content=big, headers={"content-type": "application/json"}
    )
    assert response.status_code == 413


def test_telemetry_rate_limit_stops_a_flood(static_dir):
    client = make_client(FakeStore(), static_dir)
    codes = [
        client.post("/api/telemetry", json={"features": {"run_start": 1}}).status_code
        for _ in range(40)
    ]
    assert 429 in codes, "the flood is stopped"


def test_version_and_diag_name_the_build_and_the_token(static_dir):
    client = make_client(FakeStore(), static_dir, bot_token="123456:abcdefghijklmnopqrstuvwx")
    version = client.get("/api/version").json()
    assert version["version"] == "3.0.0"
    assert "build" in version
    assert version["telegramVerified"] is True
    diag = client.get("/api/diag").json()
    assert diag["telegramVerified"] is True
    assert "botTokenPresent" in diag


# --------------------------------------------------------------------------- #
# LazyStore is a delegator, and nothing else.
# --------------------------------------------------------------------------- #

def test_lazy_store_delegates_every_method(monkeypatch):
    from backend import db as dbmod

    calls = []

    class Fake:
        def __init__(self, dsn, **kwargs):
            self.dsn = dsn

        def __getattr__(self, name):
            def record(*args, **kwargs):
                calls.append((name, args))
                if name == "telemetry_summary":
                    return [{"day": "2026-12-05", "name": "x", "total": 1}]
                if name in ("load_profile", "load_save"):
                    return {"ok": name}
                return True
            return record

    monkeypatch.setattr(dbmod, "PostgresStore", Fake)
    store = dbmod.LazyStore("postgresql://u@h/db?sslmode=disable", cache_seconds=0)

    assert store.load_profile("dev:1") == {"ok": "load_profile"}
    assert store.load_save("dev:1") == {"ok": "load_save"}
    store.bump_telemetry(__import__("datetime").date.today(), [("feature:x", 1)])
    assert store.telemetry_summary(3)[0]["total"] == 1
    store.create_profile("dev:1", "Kiran", "m")
    store.top(5)
    names = [name for name, _ in calls]
    assert "bump_telemetry" in names and "telemetry_summary" in names
    assert not hasattr(dbmod.LazyStore, "_ensure_schema"), "the lazy store must not query by itself"
    assert not hasattr(dbmod.LazyStore, "_pool")


# --------------------------------------------------------------------------- #
# Body caps — one ceiling for every door, before anything is read
# --------------------------------------------------------------------------- #

def test_a_body_over_the_ceiling_is_refused_everywhere(static_dir):
    store = FakeStore()
    client = make_client(store, static_dir)
    huge = b"x" * (17 * 1024)
    for path in ("/api/auth/register", "/api/auth/login", "/api/telegram/webhook"):
        response = client.post(path, content=huge, headers={"content-type": "application/json"})
        assert response.status_code == 413, path


def test_a_chunked_body_with_no_content_length_is_still_capped(static_dir):
    store = FakeStore()
    client = make_client(store, static_dir)

    def chunks():
        for _ in range(40):
            yield b"y" * 1024

    response = client.post(
        "/api/auth/register",
        content=chunks(),
        headers={"content-type": "application/json", "transfer-encoding": "chunked"},
    )
    assert response.status_code == 413


def test_a_normal_save_still_gets_through(static_dir):
    store = FakeStore()
    client = make_client(store, static_dir)
    state = {"blob": "z" * (12 * 1024)}
    response = client.put("/api/save/dev:fits", json={"state": state})
    assert response.status_code == 200
    assert store.saves["dev:fits"] == state


# --------------------------------------------------------------------------- #
# The public asset probe must not be a way to look around the server.
# --------------------------------------------------------------------------- #

def test_asset_probe_refuses_to_walk_out_of_the_web_root(static_dir):
    client = make_client(FakeStore(), static_dir)
    for name in ["../backend/app.py", "..%2fbackend/app.py", "game/../../backend/app.py", "/../.env"]:
        r = client.get(f"/api/asset-probe?file={name}")
        assert r.status_code == 400, (name, r.status_code)


def test_asset_probe_answers_about_a_real_file_without_paths(static_dir):
    client = make_client(FakeStore(), static_dir)
    r = client.get("/api/asset-probe?file=style.css")
    assert r.status_code == 200
    body = r.json()
    assert body["exists"] is True and body["size"] > 0
    assert body["guess"] == "text/css"
    flat = json.dumps(body)
    assert "/var/" not in flat and "public/" not in flat, flat


def test_asset_probe_says_nothing_about_a_missing_file(static_dir):
    client = make_client(FakeStore(), static_dir)
    r = client.get("/api/asset-probe?file=not-there.js")
    assert r.status_code == 200
    body = r.json()
    assert body == {"file": "not-there.js", "exists": False}
