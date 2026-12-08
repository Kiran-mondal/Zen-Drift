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
    store = FakeStore(accounts={"kiran@example.com": {"player_id": "acc:7"}})
    assert resolve_player(store, "google:999", "Kiran@Example.com") == "acc:7"
    assert store.linked == [("google:999", "acc:7")]


def test_an_unknown_identity_creates_nothing_here():
    store = FakeStore()
    assert resolve_player(store, "google:555", "new@example.com") is None
    assert store.linked == []


def test_a_telegram_id_is_its_own_identity():
    store = FakeStore(identities={"tg:42": "tg:42"})
    assert resolve_player(store, "tg:42") == "tg:42"
