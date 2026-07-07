"""
Authentication helpers.

Passwords are hashed with PBKDF2-HMAC-SHA256 (stdlib `hashlib`, no extra deps).
Sessions are opaque bearer tokens stored in the `sessions` table. The
`current_user` dependency reads `Authorization: Bearer <token>` and resolves the
account, returning 401 if the token is missing, invalid, or expired.

User and admin sessions are strictly separate: an admin token is NOT accepted
on user endpoints (and vice versa — see auth_admin.py).
"""

import hashlib
import hmac
import secrets
from datetime import datetime, timedelta, timezone

from fastapi import Depends, Header, HTTPException, status #type: ignore
from sqlalchemy.orm import Session as DBSession #type: ignore

from .db import get_db
from .models import Session, User

_ITERATIONS = 120_000

# Server-side absolute session lifetime. An expired token is deleted and the
# client must sign in again. (Admin sessions use a shorter TTL — auth_admin.py.)
USER_SESSION_TTL = timedelta(days=7)


def session_expired(created_at: datetime | None, ttl: timedelta) -> bool:
    """True if a session row created at `created_at` has outlived `ttl`."""
    if created_at is None:
        return True
    if created_at.tzinfo is None:
        created_at = created_at.replace(tzinfo=timezone.utc)
    return datetime.now(timezone.utc) - created_at > ttl


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, _ITERATIONS)
    return f"pbkdf2_sha256${_ITERATIONS}${salt.hex()}${dk.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        algo, iters, salt_hex, hash_hex = stored.split("$")
        if algo != "pbkdf2_sha256":
            return False
        dk = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt_hex), int(iters))
        return hmac.compare_digest(dk.hex(), hash_hex)
    except (ValueError, AttributeError):
        return False


def new_token() -> str:
    return secrets.token_urlsafe(32)


def current_user(
    authorization: str | None = Header(default=None),
    db: DBSession = Depends(get_db),
) -> User:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Missing bearer token")
    token = authorization.split(" ", 1)[1].strip()
    session = db.get(Session, token)
    if not session:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid or expired token")
    if session_expired(session.created_at, USER_SESSION_TTL):
        db.delete(session)
        db.commit()
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Session expired — please sign in again")
    return session.user


def optional_user(
    authorization: str | None = Header(default=None),
    db: DBSession = Depends(get_db),
) -> User | None:
    """Like current_user but returns None instead of raising 401 when no token is provided."""
    if not authorization or not authorization.lower().startswith("bearer "):
        return None
    token = authorization.split(" ", 1)[1].strip()
    session = db.get(Session, token)
    if session:
        return session.user
    return None
