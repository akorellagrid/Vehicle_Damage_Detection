"""
Admin-specific authentication dependency.

Reads `Authorization: Bearer <token>` and resolves an AdminUsers account via
the adminsession table. Returns 401 if token is missing, invalid, expired, or
belongs to a regular (non-admin) session. Regular user tokens are never
accepted here, and admin tokens are never accepted by `auth.current_user` —
the two portals are strictly separate.
"""

from datetime import timedelta

from fastapi import Depends, Header, HTTPException, status
from sqlalchemy.orm import Session as DBSession

from .auth import session_expired
from .db import get_db
from .models import AdminSession, AdminUsers

# Admin sessions are shorter-lived than user sessions (see auth.py).
ADMIN_SESSION_TTL = timedelta(hours=8)


def current_admin(
    authorization: str | None = Header(default=None),
    db: DBSession = Depends(get_db),
) -> AdminUsers:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Missing admin bearer token")
    token = authorization.split(" ", 1)[1].strip()
    session = db.get(AdminSession, token)
    if not session:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid or expired admin token")
    if session_expired(session.created_at, ADMIN_SESSION_TTL):
        db.delete(session)
        db.commit()
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Admin session expired — please sign in again")
    return session.user
