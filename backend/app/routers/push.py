"""Push-notification token registration routes — scoped to the authenticated user."""

from fastapi import APIRouter, Body, Depends
from sqlalchemy.orm import Session as DBSession

from ..auth import current_user
from ..db import get_db
from ..models import User
from ..services.push_service import register_token, unregister_token

router = APIRouter(prefix="/push", tags=["push"])


@router.post("/register")
def register(body: dict = Body(...), db: DBSession = Depends(get_db), user: User = Depends(current_user)):
    token = body.get("token")
    if not token:
        return {"ok": False}
    register_token(db, user_id=user.id, token=token)
    return {"ok": True}


@router.delete("/register")
def unregister(body: dict = Body(...), db: DBSession = Depends(get_db), user: User = Depends(current_user)):
    token = body.get("token")
    if token:
        unregister_token(db, token=token)
    return {"ok": True}
