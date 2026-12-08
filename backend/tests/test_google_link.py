"""The Google callback: the door that answered 500 in production.

The route signs a player id into the OAuth state, then links the Google account to
that player when Google hands it back. It failed because hmac and hashlib were
never imported - a NameError the route could not survive.
"""

import pytest
from fastapi.testclient import TestClient

import backend.app as app_module
from backend.app import create_app, link_state
from backend.tests.test_api import FakeStore


@pytest.fixture
def wired(monkeypatch):
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "client.apps.googleusercontent.com")
    monkeypatch.setenv("GOOGLE_CLIENT_SECRET", "shh")

    async def fake_exchange(code, client_id, secret, redirect):
        return {"sub": "google-123", "email": "kiran@example.com"}

    monkeypatch.setattr(app_module, "google_exchange", fake_exchange)
    store = FakeStore()
    return TestClient(create_app(store=store, static_dir=None)), store


def test_the_link_state_round_trips_and_refuses_a_forged_one():
    state = link_state("tg:42", "shh")
    assert app_module.read_link_state(state, "shh") == "tg:42"
    assert app_module.read_link_state(state, "other") is None
    assert app_module.read_link_state("link.tg:1.deadbeef", "shh") is None


def test_connect_google_links_to_the_hero_already_playing(wired):
    client, store = wired
    state = link_state("tg:42", "shh")

    response = client.get(f"/api/auth/google/callback?code=abc&state={state}", follow_redirects=False)

    assert response.status_code == 302
    assert response.headers["location"] == "/?linked=google"
    assert store.identities["google:google-123"] == "tg:42"


def test_a_google_account_belonging_to_another_hero_is_refused(wired):
    client, store = wired
    store.identities["google:google-123"] = "tg:999"
    state = link_state("tg:42", "shh")

    response = client.get(f"/api/auth/google/callback?code=abc&state={state}", follow_redirects=False)

    assert response.status_code == 302
    assert response.headers["location"] == "/?link_error=taken"
    assert store.identities["google:google-123"] == "tg:999"   # untouched


def test_a_plain_sign_in_still_makes_a_session(wired):
    client, store = wired
    response = client.get("/api/auth/google/callback?code=abc", follow_redirects=False)

    assert response.status_code == 302
    assert "signin=" in response.headers["location"]


def test_a_google_account_without_an_email_still_signs_in(wired):
    """Google can answer without an email claim; that must not become a 500."""
    client, store = wired
    response = client.get("/api/auth/google/callback?code=abc", follow_redirects=False)
    assert response.status_code == 302
    assert "signin=" in response.headers["location"]


def test_a_malformed_email_claim_does_not_break_the_callback(wired, monkeypatch):
    import backend.app as app_module

    async def odd_exchange(code, client_id, secret, redirect):
        return {"sub": "google-777", "email": "not an email"}

    monkeypatch.setattr(app_module, "google_exchange", odd_exchange)
    client, store = wired

    response = client.get("/api/auth/google/callback?code=abc", follow_redirects=False)
    assert response.status_code == 302
    assert "signin=" in response.headers["location"]
