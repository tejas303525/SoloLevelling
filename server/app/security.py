import hashlib
import secrets
from datetime import datetime, timedelta, timezone

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError

from .config import settings

_ph = PasswordHasher()  # Argon2id with library defaults
# Used to spend the same time when a username doesn't exist (no user enumeration by timing).
_DUMMY_HASH = _ph.hash(secrets.token_urlsafe(16))
ALGO = "HS256"


def hash_password(pw: str) -> str:
    return _ph.hash(pw)


def verify_password(pw: str, hashed: str | None) -> bool:
    try:
        return _ph.verify(hashed or _DUMMY_HASH, pw) and hashed is not None
    except (VerificationError, InvalidHashError):
        return False


def needs_rehash(hashed: str) -> bool:
    return _ph.check_needs_rehash(hashed)


def sha256(s: str) -> str:
    return hashlib.sha256(s.encode()).hexdigest()


def new_code(nbytes: int = 12) -> str:
    """Random one-time code, safe to show to a person (no ambiguous characters)."""
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    return "-".join("".join(secrets.choice(alphabet) for _ in range(4)) for _ in range(nbytes // 4))


def new_refresh_token() -> str:
    return secrets.token_urlsafe(32)


def make_access_token(user_id: str, role: str, token_version: int) -> str:
    t = datetime.now(timezone.utc)
    payload = {"sub": user_id, "role": role, "tv": token_version, "typ": "access",
               "iat": t, "exp": t + timedelta(minutes=settings.access_ttl_min)}
    return jwt.encode(payload, settings.jwt_secret, algorithm=ALGO)


def decode_access_token(token: str) -> dict:
    data = jwt.decode(token, settings.jwt_secret, algorithms=[ALGO],
                      options={"require": ["exp", "iat", "sub"]})
    if data.get("typ") != "access":
        raise jwt.InvalidTokenError("wrong token type")
    return data
