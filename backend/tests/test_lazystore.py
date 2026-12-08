"""LazyStore must delegate, never reach for a pool it does not have.

A copy-paste of the pool code into LazyStore is what made email sign-up answer
500 on the serverless host: `link_identity` called `self._ensure_schema()` on an
object that has no schema and no pool. These tests pin the delegation down.
"""

from __future__ import annotations

import inspect

from backend.db import LazyStore

# Every method a caller may use, with arguments that are harmless.
CALLS = {
    "identity_player": ("email:a@b.c",),
    "identities_for": ("acc:abc",),
    "link_identity": ("email:a@b.c", "acc:abc"),
    "remember_bot_chat": (123,),
    "bot_chats": (),
    "ping": (),
    "top": (10,),
    "create_account": ("email", "a@b.c", "hash", "acc:abc", "acct"),
    "account_by_identifier": ("a@b.c",),
    "account_by_player": ("acc:abc",),
    "create_session": ("digest", "acc:abc", None),
    "session_player": ("digest",),
    "delete_session": ("digest",),
    "load_profile": ("acc:abc",),
    "create_profile": ("acc:abc", "Hero", "m"),
    "rename_profile": ("acc:abc", "Hero"),
    "load_save": ("acc:abc",),
    "store_save": ("acc:abc", {"seed": 1}),
    "bump_telemetry": (None, []),
    "telemetry_summary": (7,),
}


class Recorder:
    """Stands in for the real store and writes down what it was asked."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, tuple]] = []

    def __getattr__(self, name):
        def call(*args, **kwargs):
            self.calls.append((name, args))
            return None

        return call


def test_every_method_delegates_to_the_inner_store():
    store = LazyStore("postgresql://ignored/db")
    recorder = Recorder()
    store._store = recorder          # skip the connect: the delegate is the point

    for name, args in CALLS.items():
        getattr(store, name)(*args)

    called = [name for name, _ in recorder.calls]
    for name in CALLS:
        assert name in called, f"{name} never reached the store"
    # the arguments travel unchanged
    assert ("link_identity", ("email:a@b.c", "acc:abc")) in recorder.calls
    assert ("rename_profile", ("acc:abc", "Hero")) in recorder.calls


def test_lazystore_never_touches_a_pool_or_a_schema():
    source = inspect.getsource(LazyStore)
    for forbidden in ("self._pool", "self._ensure_schema", "self._dsn =="):
        assert forbidden not in source, f"LazyStore reaches for {forbidden}"


def test_lazystore_covers_the_real_store():
    from backend.db import PostgresStore

    public = {
        name
        for name, _ in inspect.getmembers(PostgresStore, predicate=inspect.isfunction)
        if not name.startswith("_")
    }
    lazy = {
        name
        for name, _ in inspect.getmembers(LazyStore, predicate=inspect.isfunction)
        if not name.startswith("_")
    }
    missing = public - lazy
    assert not missing, f"LazyStore is missing {sorted(missing)}"
