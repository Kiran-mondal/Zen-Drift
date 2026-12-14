"""One player, however you sign in.

An email is not an account; it is a way of proving who you are. The same person
signing in with Google after making an email account must land on the same hero.
"""

from backend.app import resolve_player


class FakeStore:
    def __init__(self, identities=None, accounts=None):
        self.identities = identities or {}
        self.accounts = accounts or {}
        self.linked = []

    def identity_player(self, identity):
        return self.identities.get(identity)

    def account_by_identifier(self, identifier):
        return self.accounts.get(identifier)

    def link_identity(self, identity, player_id):
        self.linked.append((identity, player_id))


def test_a_known_identity_comes_back_as_the_same_player():
    store = FakeStore(identities={"google:123": "g:123"})
    assert resolve_player(store, "google:123", "a@b.com") == "g:123"


def test_an_email_account_is_found_and_the_new_identity_is_linked():
    # The accounts table stores identifiers hashed (db.py hashes on write and
    # backfills old rows), so the lookup key here is hash_identity of the
    # normalised address, not the address itself.
    from backend.auth import hash_identity

    key = hash_identity("kiran@example.com")
    store = FakeStore(accounts={key: {"player_id": "acc:7"}})
    assert resolve_player(store, "google:999", "Kiran@Example.com") == "acc:7"
    assert store.linked == [("google:999", "acc:7")]


def test_an_unknown_identity_creates_nothing_here():
    store = FakeStore()
    assert resolve_player(store, "google:555", "new@example.com") is None
    assert store.linked == []


def test_a_telegram_id_is_its_own_identity():
    store = FakeStore(identities={"tg:42": "tg:42"})
    assert resolve_player(store, "tg:42") == "tg:42"


def test_a_google_player_id_is_a_valid_save_id():
    """A hero made with Google saves like any other; g: was missing from the rule."""
    from backend.app import SAVE_ID_RULE as SAVE_ID

    for good in ("tg:12345", "dev:abc_DEF-1", "acc:deadbeef", "g:1042452321835"):
        assert SAVE_ID.match(good), good
    for bad in ("g:", "tg:", "javascript:alert(1)", "g:../../etc"):
        assert not SAVE_ID.match(bad), bad


def test_the_lazy_wrapper_delegates_instead_of_querying():
    """LazyStore has no pool of its own; every call must go through _call.

    The identity methods were once pasted into LazyStore, where they called
    self._ensure_schema() and self._pool - neither of which exists - so every
    Google sign-in died with AttributeError in production while the tests, which
    use a fake store, stayed green.
    """
    from backend.db import LazyStore

    class Inner:
        def __init__(self):
            self.calls = []

        def identity_player(self, identity):
            self.calls.append(("identity_player", identity))
            return "tg:1"

        def identities_for(self, player_id):
            self.calls.append(("identities_for", player_id))
            return ["tg:1"]

        def link_identity(self, identity, player_id):
            self.calls.append(("link_identity", identity, player_id))

        def remember_bot_chat(self, chat_id):
            self.calls.append(("remember_bot_chat", chat_id))

        def bot_chats(self):
            self.calls.append(("bot_chats",))
            return [7]

    lazy = LazyStore("postgresql://unused")
    inner = Inner()
    lazy._store = inner

    assert lazy.identity_player("google:1") == "tg:1"
    assert lazy.identities_for("tg:1") == ["tg:1"]
    lazy.link_identity("google:1", "tg:1")
    lazy.remember_bot_chat(7)
    assert lazy.bot_chats() == [7]
    assert ("link_identity", "google:1", "tg:1") in inner.calls
