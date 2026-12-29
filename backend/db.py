"""Postgres access for the ZenDrift backend.

One connection pool, three statements. The schema is created on first use and
retried if the database was asleep (Neon suspends idle projects).
"""

from __future__ import annotations

from .names import NameTaken, clean_name, name_key
from .auth import hash_identity, is_hashed_identity

import logging
import threading
import time
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

import psycopg

from .crypto import open_sealed, seal
from psycopg.types.json import Jsonb
from psycopg_pool import ConnectionPool

from .app import CachedStore, DatabaseUnavailable, Entry

log = logging.getLogger("zendrift.db")

# Short on purpose: a request should never hang on a dead database.
CONNECT_TIMEOUT = 3.0
FAILURE_COOLDOWN = 5.0

SAVES_SCHEMA = """
CREATE TABLE IF NOT EXISTS saves (
    player_id  TEXT PRIMARY KEY,
    state      JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
"""

ACCOUNTS_SCHEMA = """
CREATE TABLE IF NOT EXISTS accounts (
    id            TEXT PRIMARY KEY,
    kind          TEXT NOT NULL,
    identifier    TEXT NOT NULL UNIQUE,
    identifier_hash TEXT,
    password_hash TEXT,
    player_id     TEXT NOT NULL UNIQUE,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    player_id  TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL
);
"""

PROFILES_SCHEMA = """
CREATE TABLE IF NOT EXISTS profiles (
    player_id       TEXT PRIMARY KEY,
    hero_name       TEXT NOT NULL,
    name_key        TEXT,
    gender          TEXT NOT NULL DEFAULT 'm',
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    name_changed_at TIMESTAMPTZ
);

-- A table made by an earlier release predates these columns, and
-- CREATE TABLE IF NOT EXISTS leaves it exactly as it was. Add them before
-- anything below depends on them: a missing name_key made the index (and so
-- every account, save and profile call) fail with "column does not exist".
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS name_key TEXT;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS gender TEXT NOT NULL DEFAULT 'm';
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS name_changed_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS profiles_name_key
    ON profiles (name_key)
    WHERE name_key IS NOT NULL;
"""

IDENTITIES_SCHEMA = """
CREATE TABLE IF NOT EXISTS identities (
    identity   TEXT PRIMARY KEY,
    player_id  TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS identities_player ON identities (player_id);
"""

BOT_CHATS_SCHEMA = """
CREATE TABLE IF NOT EXISTS bot_chats (
    chat_id    BIGINT PRIMARY KEY,
    first_seen TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen  TIMESTAMPTZ NOT NULL DEFAULT now()
);
"""

REPORTS_SCHEMA = """
CREATE TABLE IF NOT EXISTS reports (
    id         BIGSERIAL PRIMARY KEY,
    kind       TEXT NOT NULL,
    message    TEXT NOT NULL,
    where_at   TEXT,
    player_id  TEXT,
    contact    TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    sent       BOOLEAN NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS reports_recent ON reports (created_at DESC);
"""

TELEMETRY_SCHEMA = """
CREATE TABLE IF NOT EXISTS telemetry_daily (
    day   DATE NOT NULL,
    name  TEXT NOT NULL,
    total BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (day, name)
);
"""

SCHEMA = """
CREATE TABLE IF NOT EXISTS legends (
    id SERIAL PRIMARY KEY,
    hero_name VARCHAR(40) NOT NULL,
    level INTEGER NOT NULL,
    run_seconds INTEGER NOT NULL,
    kills INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
-- The Hall of Legends is read on every title screen and after every run, and it
-- is always the same question: the shortest runs first, the higher level breaking
-- a tie. Without this index that is a sort of the whole table on every read.
CREATE INDEX IF NOT EXISTS legends_board ON legends (run_seconds ASC, level DESC)
"""


def normalize_dsn(raw: str) -> str:
    """Keep libpq's parsing, but make the SSL default explicit.

    Hosted Postgres (Neon, Supabase, RDS) needs TLS; a local or Docker database
    usually does not, and says so with ?sslmode=disable.
    """
    raw = (raw or "").strip()
    if not raw:
        raise ValueError("empty DATABASE_URL")
    if not raw.startswith(("postgres://", "postgresql://")):
        return raw  # keyword/value DSN: leave it alone

    parts = urlsplit(raw)
    query = dict(parse_qsl(parts.query, keep_blank_values=True))
    query.pop("uselibpqcompat", None)  # a node-postgres flag, not a libpq one
    query.setdefault("sslmode", "require")
    return urlunsplit(
        (parts.scheme, parts.netloc, parts.path, urlencode(query), parts.fragment)
    )


class LazyStore:
    """Connects on first use, and reconnects if the database went away.

    Serverless platforms start a new instance with no warm connection, and a
    database can be asleep on the first request; failing at import time would
    poison the whole instance, so the connection is deferred and retried.

    Every method here is a thin delegate to `_call`: the real work lives in
    PostgresStore (and the read cache in front of it).
    """

    def __init__(
        self,
        dsn: str,
        *,
        cache_seconds: float = 2.0,
        cooldown: float = FAILURE_COOLDOWN,
    ) -> None:
        self._dsn = dsn
        self._cache_seconds = cache_seconds
        self._cooldown = cooldown
        self._store: PostgresStore | CachedStore | None = None
        self._retry_at = 0.0

    def _connect(self) -> "PostgresStore | CachedStore":
        if self._store is not None:
            return self._store
        if time.monotonic() < self._retry_at:
            # We tried moments ago and the database was down: fail fast instead
            # of making every request wait for the connect timeout.
            raise DatabaseUnavailable("database unavailable, retrying shortly")
        try:
            store: PostgresStore | CachedStore = PostgresStore(self._dsn)
        except Exception as exc:
            self._retry_at = time.monotonic() + self._cooldown
            raise DatabaseUnavailable(str(exc)) from exc
        if self._cache_seconds > 0:
            store = CachedStore(store, ttl=self._cache_seconds)
        self._store = store
        return store

    def _call(self, name: str, *args, retry: bool = True):
        try:
            return getattr(self._connect(), name)(*args)
        except DatabaseUnavailable:
            raise
        except Exception:
            # The connection went away: drop it and try once with a fresh one.
            # Writes are not retried, so a half-finished insert cannot double.
            self._store = None
            self._retry_at = 0.0
            if not retry:
                raise
            return getattr(self._connect(), name)(*args)

    def identity_player(self, identity: str) -> str | None:
        """The player this sign-in already belongs to, or None."""
        return self._call("identity_player", identity)

    def identities_for(self, player_id: str) -> list[str]:
        """Every way of signing in that belongs to this player."""
        return self._call("identities_for", player_id)

    def link_identity(self, identity: str, player_id: str) -> None:
        """Remember that this way of signing in is this player. Safe to repeat."""
        # A write is not retried: a half-finished link must not double.
        return self._call("link_identity", identity, player_id, retry=False)

    def remember_bot_chat(self, chat_id: int) -> None:
        return self._call("remember_bot_chat", chat_id, retry=False)

    def bot_chats(self) -> list[int]:
        return self._call("bot_chats")

    def ping(self) -> None:
        self._call("ping")

    def add_report(self, kind: str, message: str, where_at: str | None,
                   player_id: str | None, contact: str | None) -> int:
        return self._call("add_report", kind, message, where_at, player_id, contact, retry=False)

    def recent_reports(self, limit: int = 20) -> list[dict]:
        return self._call("recent_reports", limit)

    # ---- legends -------------------------------------------------------
    def top(self, limit: int = 10) -> list[Entry]:
        return self._call("top", limit)

    def save(self, entry: Entry) -> int:
        return self._call("save", entry, retry=False)

    # ---- accounts and sessions -----------------------------------------
    def create_account(self, kind: str, identifier: str, password_hash: str | None,
                       player_id: str, account_id: str,
                       identifier_hash: str | None = None) -> bool:
        return self._call("create_account", kind, identifier, password_hash, player_id,
                          account_id, identifier_hash)

    def account_by_identifier(self, identifier: str) -> dict | None:
        return self._call("account_by_identifier", identifier)

    def account_by_player(self, player_id: str) -> dict | None:
        return self._call("account_by_player", player_id)

    def create_session(self, token_hash: str, player_id: str, expires_at) -> None:
        return self._call("create_session", token_hash, player_id, expires_at)

    def session_player(self, token_hash: str) -> str | None:
        return self._call("session_player", token_hash)

    def delete_session(self, token_hash: str) -> None:
        return self._call("delete_session", token_hash)

    # ---- profiles ------------------------------------------------------
    def load_profile(self, player_id: str) -> dict | None:
        return self._call("load_profile", player_id)

    def create_profile(self, player_id: str, hero_name: str, gender: str) -> bool:
        return self._call("create_profile", player_id, hero_name, gender)

    def rename_profile(self, player_id: str, hero_name: str) -> bool:
        # NameTaken comes back from the store untouched; a write is not retried.
        return self._call("rename_profile", player_id, hero_name, retry=False)

    def load_save(self, player_id: str) -> dict | None:
        return self._call("load_save", player_id)

    def store_save(self, player_id: str, state: dict) -> None:
        return self._call("store_save", player_id, state, retry=False)

    # ---- telemetry -----------------------------------------------------
    def bump_telemetry(self, day: Any, items: list[tuple[str, int]]) -> None:
        return self._call("bump_telemetry", day, items, retry=False)

    def telemetry_summary(self, days: int = 7) -> list[dict]:
        return self._call("telemetry_summary", days)

    def close(self) -> None:
        if self._store is not None:
            try:
                self._store.close()
            finally:
                self._store = None


class PostgresStore:
    def __init__(self, dsn: str, *, max_size: int = 5) -> None:
        self._dsn = normalize_dsn(dsn)
        self._max_size = max_size
        self._pool: ConnectionPool | None = None
        self._schema_lock = threading.Lock()
        self._schema_ready = False
        self._connect()

    # -- lifecycle -------------------------------------------------------- #

    def _connect(self) -> None:
        """Open a pool, retrying with a *new* pool each time.

        A closed psycopg pool cannot be reopened ("pool has already been
        opened/closed and cannot be reused"), so every attempt builds one.
        """
        last: Exception | None = None
        for attempt in range(1, 3):
            pool = ConnectionPool(
                self._dsn,
                min_size=1,
                max_size=self._max_size,
                open=False,
                timeout=CONNECT_TIMEOUT,
            )
            try:
                pool.open()
                with pool.connection(timeout=CONNECT_TIMEOUT) as conn:
                    conn.execute("SELECT 1")
                self._pool = pool
                self._ensure_schema()
                return
            except Exception as exc:  # noqa: BLE001 - retried below
                last = exc
                log.warning("database attempt %d failed: %s", attempt, exc)
                try:
                    pool.close()
                except Exception:  # noqa: BLE001 - already closed
                    pass
                time.sleep(0.3 * attempt)
        raise RuntimeError(f"could not reach the database: {last}")

    def close(self) -> None:
        if self._pool is not None:
            self._pool.close()
            self._pool = None

    def _ensure_schema(self) -> None:
        with self._schema_lock:
            if self._schema_ready:
                return
            with self._pool.connection(timeout=CONNECT_TIMEOUT) as conn:
                conn.execute(SCHEMA)
                conn.execute(SAVES_SCHEMA)
                conn.execute(PROFILES_SCHEMA)
                conn.execute(ACCOUNTS_SCHEMA)
                conn.execute(
                    "ALTER TABLE accounts ADD COLUMN IF NOT EXISTS identifier_hash TEXT"
                )
                conn.execute(TELEMETRY_SCHEMA)
                conn.execute(BOT_CHATS_SCHEMA)
                conn.execute(IDENTITIES_SCHEMA)
                conn.execute(REPORTS_SCHEMA)
                # email addresses were stored in the clear before this. Hash the
                # ones that still are, so a copy of the database stops handing
                # anyone a list of customers.
                for row in conn.execute(
                    "SELECT id, identifier FROM accounts WHERE identifier NOT LIKE 'h:%%'"
                ).fetchall():
                    conn.execute(
                        "UPDATE accounts SET identifier = %s WHERE id = %s",
                        (hash_identity(row[1]), row[0]),
                    )
                for row in conn.execute(
                    "SELECT identity FROM identities WHERE identity LIKE 'email:%%' "
                    "AND identity NOT LIKE 'email:h:%%'"
                ).fetchall():
                    plain = row[0][len("email:"):]
                    conn.execute(
                        "UPDATE identities SET identity = %s WHERE identity = %s",
                        (f"email:{hash_identity(plain)}", row[0]),
                    )

                # older rows predate the key; fill them in, and settle any
                # collision the old table allowed before the index can watch it
                rows = conn.execute(
                    "SELECT player_id, hero_name FROM profiles WHERE name_key IS NULL"
                ).fetchall()
                taken = {
                    r[0]
                    for r in conn.execute(
                        "SELECT name_key FROM profiles WHERE name_key IS NOT NULL"
                    ).fetchall()
                }
                for player_id, hero_name in rows:
                    key = name_key(hero_name)
                    shown = hero_name
                    n = 2
                    while key in taken:
                        shown = f"{clean_name(hero_name)} {n}"
                        key = name_key(shown)
                        n += 1
                    taken.add(key)
                    conn.execute(
                        "UPDATE profiles SET hero_name = %s, name_key = %s WHERE player_id = %s",
                        (shown, key, player_id),
                    )
                conn.commit()
            self._schema_ready = True

    # -- queries ---------------------------------------------------------- #

    def identity_player(self, identity: str) -> str | None:
        """The player this sign-in already belongs to, or None."""
        self._ensure_schema()
        with self._pool.connection(timeout=CONNECT_TIMEOUT) as conn:
            row = conn.execute(
                "SELECT player_id FROM identities WHERE identity = %s", (identity,)
            ).fetchone()
        return row[0] if row else None

    def identities_for(self, player_id: str) -> list[str]:
        """Every way of signing in that belongs to this player."""
        self._ensure_schema()
        with self._pool.connection(timeout=CONNECT_TIMEOUT) as conn:
            rows = conn.execute(
                "SELECT identity FROM identities WHERE player_id = %s ORDER BY created_at",
                (player_id,),
            ).fetchall()
        return [r[0] for r in rows]

    def link_identity(self, identity: str, player_id: str) -> None:
        """Remember that this way of signing in is this player. Safe to repeat."""
        self._ensure_schema()
        try:
            with self._pool.connection(timeout=CONNECT_TIMEOUT) as conn:
                conn.execute(
                    """
                    INSERT INTO identities (identity, player_id) VALUES (%s, %s)
                    ON CONFLICT (identity) DO UPDATE SET player_id = EXCLUDED.player_id
                    """,
                    (identity, player_id),
                )
        except Exception:  # noqa: BLE001 - a missed link must not block a sign-in
            log.warning("could not link identity %s", identity)

    def add_report(self, kind: str, message: str, where_at: str | None,
                   player_id: str | None, contact: str | None) -> int:
        """A player's problem, kept even when the network drops the notification."""
        self._ensure_schema()
        with self._pool.connection(timeout=CONNECT_TIMEOUT) as conn:
            row = conn.execute(
                """
                INSERT INTO reports (kind, message, where_at, player_id, contact)
                VALUES (%s, %s, %s, %s, %s) RETURNING id
                """,
                (kind, message, where_at, player_id, contact),
            ).fetchone()
        return int(row[0])

    def recent_reports(self, limit: int = 20) -> list[dict]:
        self._ensure_schema()
        with self._pool.connection(timeout=CONNECT_TIMEOUT) as conn:
            rows = conn.execute(
                """
                SELECT id, kind, message, where_at, player_id, contact, created_at, sent
                FROM reports ORDER BY created_at DESC LIMIT %s
                """,
                (max(1, min(200, limit)),),
            ).fetchall()
        return [
            {"id": r[0], "kind": r[1], "message": r[2], "where": r[3],
             "playerId": r[4], "contact": r[5],
             "createdAt": r[6].isoformat(timespec="seconds") if r[6] else None,
             "sent": r[7]}
            for r in rows
        ]

    def remember_bot_chat(self, chat_id: int) -> None:
        self._ensure_schema()
        try:
            with self._pool.connection(timeout=CONNECT_TIMEOUT) as conn:
                conn.execute(
                    """
                    INSERT INTO bot_chats (chat_id) VALUES (%s)
                    ON CONFLICT (chat_id) DO UPDATE SET last_seen = now()
                    """,
                    (chat_id,),
                )
        except Exception:  # noqa: BLE001 - a missed greeting must not break the reply
            log.warning("could not remember bot chat %s", chat_id)

    def bot_chats(self) -> list[int]:
        self._ensure_schema()
        with self._pool.connection(timeout=CONNECT_TIMEOUT) as conn:
            rows = conn.execute("SELECT chat_id FROM bot_chats ORDER BY first_seen").fetchall()
        return [int(r[0]) for r in rows]

    def ping(self) -> None:
        with self._pool.connection(timeout=CONNECT_TIMEOUT) as conn:
            conn.execute("SELECT 1")
        self._ensure_schema()

    # ---- accounts and sessions -----------------------------------------
    def create_account(self, kind: str, identifier: str, password_hash: str | None,
                       player_id: str, account_id: str,
                       identifier_hash: str | None = None) -> bool:
        self._ensure_schema()
        with self._pool.connection(timeout=CONNECT_TIMEOUT) as conn:
            row = conn.execute(
                """
                INSERT INTO accounts (id, kind, identifier, identifier_hash,
                                      password_hash, player_id)
                VALUES (%s, %s, %s, %s, %s, %s)
                ON CONFLICT (identifier) DO NOTHING
                RETURNING id
                """,
                (account_id, kind, identifier, identifier_hash, password_hash, player_id),
            ).fetchone()
        return row is not None

    def account_by_identifier(self, identifier: str) -> dict | None:
        """The login lookup, as a server-side prepared statement.

        `prepare=True` makes PostgreSQL parse, plan and cache this query once, with
        the identifier bound as a parameter - the value can never be read as SQL, so
        `' OR '1'='1` stays a strange email address and nothing more.

        A connection pooler in transaction mode (pgbouncer, and some managed
        Postgres proxies) cannot keep a prepared statement across transactions and
        raises instead. The parameterised call is exactly as safe, so it is used as
        the fallback rather than failing the login.
        """
        self._ensure_schema()
        sql = ("SELECT id, kind, identifier, password_hash, player_id, identifier_hash "
               "FROM accounts WHERE identifier = %s")
        try:
            with self._pool.connection(timeout=CONNECT_TIMEOUT) as conn:
                row = conn.execute(sql, (identifier,), prepare=True).fetchone()
        except psycopg.Error:
            # a failed statement poisons that transaction, so the retry gets a fresh
            # connection rather than reusing the one that just errored
            with self._pool.connection(timeout=CONNECT_TIMEOUT) as conn:
                row = conn.execute(sql, (identifier,)).fetchone()
        if not row:
            return None
        return {"id": row[0], "kind": row[1], "identifier": row[2],
                "password_hash": row[3], "player_id": row[4],
                "identifier_hash": row[5] if len(row) > 5 else None}

    def account_by_player(self, player_id: str) -> dict | None:
        self._ensure_schema()
        with self._pool.connection(timeout=CONNECT_TIMEOUT) as conn:
            row = conn.execute(
                "SELECT id, kind, identifier, player_id FROM accounts WHERE player_id = %s",
                (player_id,),
            ).fetchone()
        if not row:
            return None
        return {"id": row[0], "kind": row[1], "identifier": row[2], "player_id": row[3]}

    def create_session(self, token_hash: str, player_id: str, expires_at) -> None:
        self._ensure_schema()
        with self._pool.connection(timeout=CONNECT_TIMEOUT) as conn:
            conn.execute(
                """
                INSERT INTO sessions (token_hash, player_id, expires_at)
                VALUES (%s, %s, %s)
                ON CONFLICT (token_hash) DO NOTHING
                """,
                (token_hash, player_id, expires_at),
            )

    def session_player(self, token_hash: str) -> str | None:
        self._ensure_schema()
        with self._pool.connection(timeout=CONNECT_TIMEOUT) as conn:
            row = conn.execute(
                "SELECT player_id FROM sessions WHERE token_hash = %s AND expires_at > now()",
                (token_hash,),
            ).fetchone()
        return row[0] if row else None

    def delete_session(self, token_hash: str) -> None:
        self._ensure_schema()
        with self._pool.connection(timeout=CONNECT_TIMEOUT) as conn:
            conn.execute("DELETE FROM sessions WHERE token_hash = %s", (token_hash,))

    def load_profile(self, player_id: str) -> dict | None:
        self._ensure_schema()
        with self._pool.connection(timeout=CONNECT_TIMEOUT) as conn:
            row = conn.execute(
                """
                SELECT hero_name, gender, created_at, name_changed_at
                FROM profiles WHERE player_id = %s
                """,
                (player_id,),
            ).fetchone()
        if not row:
            return None
        return {
            "hero_name": row[0],
            "gender": row[1],
            "created_at": row[2],
            "name_changed_at": row[3],
        }

    def create_profile(self, player_id: str, hero_name: str, gender: str) -> bool:
        self._ensure_schema()
        key = name_key(hero_name)
        try:
            with self._pool.connection(timeout=CONNECT_TIMEOUT) as conn:
                row = conn.execute(
                    """
                    INSERT INTO profiles (player_id, hero_name, name_key, gender)
                    VALUES (%s, %s, %s, %s)
                    ON CONFLICT (player_id) DO NOTHING
                    RETURNING player_id
                    """,
                    (player_id, hero_name, key, gender),
                ).fetchone()
        except Exception as exc:  # noqa: BLE001 - the index is the only guard
            if 'profiles_name_key' in str(exc) or 'duplicate key' in str(exc):
                raise NameTaken(hero_name) from None
            raise
        return row is not None

    def rename_profile(self, player_id: str, hero_name: str) -> bool:
        self._ensure_schema()
        key = name_key(hero_name)
        try:
            with self._pool.connection(timeout=CONNECT_TIMEOUT) as conn:
                row = conn.execute(
                    """
                    UPDATE profiles
                    SET hero_name = %s, name_key = %s, name_changed_at = now()
                    WHERE player_id = %s
                    RETURNING player_id
                    """,
                    (hero_name, key, player_id),
                ).fetchone()
        except Exception as exc:  # noqa: BLE001 - the index is the only guard
            if 'profiles_name_key' in str(exc) or 'duplicate key' in str(exc):
                raise NameTaken(hero_name) from None
            raise
        return row is not None

    def load_save(self, player_id: str) -> dict | None:
        self._ensure_schema()
        with self._pool.connection(timeout=CONNECT_TIMEOUT) as conn:
            row = conn.execute(
                "SELECT state FROM saves WHERE player_id = %s", (player_id,)
            ).fetchone()
        return open_sealed(row[0]) if row else None

    def store_save(self, player_id: str, state: dict) -> None:
        self._ensure_schema()
        with self._pool.connection(timeout=CONNECT_TIMEOUT) as conn:
            conn.execute(
                """
                INSERT INTO saves (player_id, state, updated_at)
                VALUES (%s, %s, now())
                ON CONFLICT (player_id)
                DO UPDATE SET state = EXCLUDED.state, updated_at = now()
                """,
                (player_id, Jsonb(seal(state))),
            )

    # ---- telemetry -------------------------------------------------------
    # One row per (day, metric). Nothing identifies a player: the client sends
    # counts only, and the server adds them up.
    def bump_telemetry(self, day: Any, items: list[tuple[str, int]]) -> None:
        if not items:
            return
        self._ensure_schema()
        with self._pool.connection(timeout=CONNECT_TIMEOUT) as conn:
            with conn.cursor() as cur:
                cur.executemany(
                    """
                    INSERT INTO telemetry_daily (day, name, total)
                    VALUES (%s, %s, %s)
                    ON CONFLICT (day, name)
                    DO UPDATE SET total = telemetry_daily.total + EXCLUDED.total
                    """,
                    [(day, name, amount) for name, amount in items],
                )
            conn.commit()

    def telemetry_summary(self, days: int = 7) -> list[dict]:
        self._ensure_schema()
        with self._pool.connection(timeout=CONNECT_TIMEOUT) as conn:
            rows = conn.execute(
                """
                SELECT day, name, total
                  FROM telemetry_daily
                 WHERE day >= CURRENT_DATE - (%s::int - 1)
                 ORDER BY day DESC, total DESC
                """,
                (max(1, min(31, days)),),
            ).fetchall()
        return [{"day": str(row[0]), "name": row[1], "total": int(row[2])} for row in rows]

    def top(self, limit: int = 10) -> list[Entry]:
        self._ensure_schema()
        with self._pool.connection(timeout=CONNECT_TIMEOUT) as conn:
            rows = conn.execute(
                """
                SELECT hero_name, level, run_seconds, kills
                  FROM legends
                 ORDER BY run_seconds ASC, level DESC
                 LIMIT %s
                """,
                (limit,),
            ).fetchall()
        return [Entry(*row) for row in rows]

    def save(self, entry: Entry) -> int:
        self._ensure_schema()
        with self._pool.connection(timeout=CONNECT_TIMEOUT) as conn:
            row = conn.execute(
                """
                INSERT INTO legends (hero_name, level, run_seconds, kills)
                VALUES (%s, %s, %s, %s)
                RETURNING id
                """,
                (entry.hero_name, entry.level, entry.run_seconds, entry.kills),
            ).fetchone()
            conn.commit()
        return int(row[0])
