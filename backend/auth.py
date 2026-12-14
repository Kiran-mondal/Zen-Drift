"""Accounts and sessions.

Two ways in: Telegram (the signed initData the client already sends) and an
email address with a password. Both end in the same thing — a player id and a
session token the client keeps.

Passwords are never stored, only a scrypt hash with a per-account salt.
Session tokens are stored as a SHA-256 digest, so a copy of the database does
not hand anyone a working login.
"""

from __future__ import annotations

import hashlib
import hmac
import os
import re
import secrets
import time
from dataclasses import dataclass

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$")

# scrypt parameters: ~100ms on a small server, which is the point.
SCRYPT_N = 2 ** 14
SCRYPT_R = 8
SCRYPT_P = 1
KEY_LEN = 32

SESSION_DAYS = 30
MIN_PASSWORD = 8
MAX_PASSWORD = 200


class AuthError(ValueError):
    """A registration or login that must be refused."""


def normalise_email(raw: object) -> str:
    if not isinstance(raw, str):
        raise AuthError("Enter an email address")
    email = raw.strip().lower()
    if len(email) > 254 or not EMAIL_RE.match(email):
        raise AuthError("That does not look like an email address")
    return email


def check_password(raw: object) -> str:
    if not isinstance(raw, str):
        raise AuthError("Enter a password")
    if not MIN_PASSWORD <= len(raw) <= MAX_PASSWORD:
        raise AuthError(f"Password must be at least {MIN_PASSWORD} characters")
    return raw


def hash_password(password: str, *, salt: bytes | None = None) -> str:
    salt = salt or os.urandom(16)
    digest = hashlib.scrypt(
        password.encode(), salt=salt, n=SCRYPT_N, r=SCRYPT_R, p=SCRYPT_P, dklen=KEY_LEN
    )
    return f"scrypt${SCRYPT_N}${SCRYPT_R}${SCRYPT_P}${salt.hex()}${digest.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        scheme, n, r, p, salt_hex, digest_hex = stored.split("$")
        if scheme != "scrypt":
            return False
        digest = hashlib.scrypt(
            password.encode(),
            salt=bytes.fromhex(salt_hex),
            n=int(n),
            r=int(r),
            p=int(p),
            dklen=len(bytes.fromhex(digest_hex)),
        )
    except (ValueError, TypeError):
        return False
    return hmac.compare_digest(digest.hex(), digest_hex)


def new_token() -> str:
    return secrets.token_urlsafe(32)


def token_digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def new_player_id() -> str:
    """An account that is not a Telegram account gets its own id namespace."""
    return f"acc:{secrets.token_hex(16)}"


@dataclass
class Session:
    token: str
    player_id: str
    expires_at: float

    @property
    def expires_in(self) -> int:
        return max(0, int(self.expires_at - time.time()))


def session_window() -> float:
    return time.time() + SESSION_DAYS * 86400

# ---- identities at rest ------------------------------------------------------
# An email address is personal data and does not need to be readable to be useful:
# login only ever asks "is this address here", never "what is it". So what is stored
# is an HMAC of the normalised address under a server secret, and the lookup hashes
# the address the same way before asking. A copy of the database then holds no email
# addresses at all.
#
# An HMAC rather than a plain SHA-256, because an unsalted hash of an email address is
# reversible by trying the addresses you suspect.
IDENTITY_PREFIX = "h:"


def identity_secret() -> bytes:
    """The key that makes stored identities unguessable."""
    raw = (os.environ.get("IDENTITY_SECRET") or os.environ.get("SAVE_KEY_SECRET") or "").strip()
    return raw.encode() if raw else b""


def hash_identity(value: str) -> str:
    """The stored form of an email address or any other lookup identifier.

    With no secret configured this returns a readable marker rather than pretending:
    an unkeyed hash of an email is not protection, and a false sense of one is worse
    than none.
    """
    cleaned = (value or "").strip().lower()
    secret = identity_secret()
    if not secret:
        return IDENTITY_PREFIX + "plain:" + cleaned
    digest = hmac.new(secret, cleaned.encode(), hashlib.sha256).hexdigest()
    return IDENTITY_PREFIX + digest


def is_hashed_identity(value: str) -> bool:
    return isinstance(value, str) and value.startswith(IDENTITY_PREFIX)

def salted_identity(value: str) -> str:
    """The at-rest form of an email address: scrypt, with its own random salt.

    The salt is per row, so two people who use the same address - or one person who
    registers twice - produce different stored values, and a precomputed table of
    hashed addresses is useless against this database.

    A salted hash cannot be looked up, so the login still needs the deterministic
    HMAC key beside it. The key answers "is this address here"; this answers "and is
    it really this address" without the address ever being stored.
    """
    cleaned = (value or "").strip().lower()
    return hash_password(cleaned)


def verify_salted_identity(value: str, stored: str) -> bool:
    cleaned = (value or "").strip().lower()
    return verify_password(cleaned, stored)
