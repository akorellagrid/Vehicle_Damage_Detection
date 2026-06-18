"""
Admin-specific authentication dependency.

Reads `Authorization: Bearer <token>` and resolves an AdminUsers account via
the adminsession table. Returns 401 if token is missing, invalid, or belongs
to a regular (non-admin) session.
"""

from fastapi import Depends, Header, HTTPException, status
from sqlalchemy.orm import Session as DBSession

from .db import get_db
from .models import AdminSession, AdminUsers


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
    return session.user
