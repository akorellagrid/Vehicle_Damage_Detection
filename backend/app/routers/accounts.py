"""Authentication routes: signup, login, logout, current-user lookup, and
password reset via phone → email (HMAC-signed, 10-minute expiry)."""

from __future__ import annotations

import logging
import os
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session as DBSession

from ..auth import current_user, hash_password, new_token, verify_password
from ..db import get_db
from ..models import PasswordResetToken, Session, User
from ..schemas import AuthOut, ForgotPasswordIn, LoginIn, PublicUser, ResetPasswordIn, SignupIn
from ..services.email_service import (
    RESET_TOKEN_EXPIRY_MINUTES,
    generate_hmac_token,
    verify_hmac_token,
    send_password_reset_email,
)

logger    = logging.getLogger(__name__)
router    = APIRouter(prefix="/auth", tags=["auth"])
FRONTEND_URL = os.getenv("FRONTEND_URL", "http://localhost:5173")


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _issue_token(db: DBSession, user: User) -> str:
    token = new_token()
    db.add(Session(token=token, user_id=user.id))
    db.commit()
    return token


def _public_user(user: User) -> PublicUser:
    return PublicUser(name=user.name, phone=user.phone, email=user.email)


# ── Signup ────────────────────────────────────────────────────────────────────

@router.post("/signup", response_model=AuthOut)
def signup(body: SignupIn, db: DBSession = Depends(get_db)):
    name  = body.name.strip()
    phone = body.phone.strip()
    email = body.email.strip().lower() if body.email else None

    if not name:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Please enter your full name.")
    if not phone:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Please enter your phone number.")
    if len(body.password) < 4:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Password must be at least 4 characters.")

    if db.query(User).filter(User.phone == phone).first():
        raise HTTPException(status.HTTP_409_CONFLICT, "An account with this phone number already exists.")
    if email and db.query(User).filter(User.email == email).first():
        raise HTTPException(status.HTTP_409_CONFLICT, "An account with this email already exists.")

    user = User(name=name, phone=phone, email=email, password_hash=hash_password(body.password))
    db.add(user)
    db.commit()
    db.refresh(user)
    token = _issue_token(db, user)
    return AuthOut(token=token, user=_public_user(user))


# ── Login ─────────────────────────────────────────────────────────────────────

@router.post("/login", response_model=AuthOut)
def login(body: LoginIn, db: DBSession = Depends(get_db)):
    phone = body.phone.strip()
    user  = db.query(User).filter(User.phone == phone).first()
    if not user:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "No account found with this phone number.")
    if not verify_password(body.password, user.password_hash):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Incorrect password.")
    token = _issue_token(db, user)
    return AuthOut(token=token, user=_public_user(user))


# ── Logout ────────────────────────────────────────────────────────────────────

@router.post("/logout")
def logout(db: DBSession = Depends(get_db), user: User = Depends(current_user)):
    db.query(Session).filter(Session.user_id == user.id).delete()
    db.commit()
    return {"ok": True}


# ── Current user ──────────────────────────────────────────────────────────────

@router.get("/me", response_model=PublicUser)
def me(user: User = Depends(current_user)):
    return _public_user(user)


@router.patch("/me", response_model=PublicUser)
def update_me(body: dict, db: DBSession = Depends(get_db), user: User = Depends(current_user)):
    # body.get(key, default) only falls back to `default` when the key is
    # ABSENT — a present-but-null value (e.g. clearing the email field) is
    # returned as None, and str(None) is the 4-char string "None". Normalise
    # explicitly instead of relying on the dict default for that case.
    name  = str(body.get("name")  or user.name).strip()
    phone = str(body.get("phone") or user.phone).strip()
    email = (str(body["email"]).strip().lower() or None) if "email" in body else user.email

    if not name:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Please enter your full name.")
    if not phone:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Please enter your phone number.")
    if phone != user.phone and db.query(User).filter(User.phone == phone).first():
        raise HTTPException(status.HTTP_409_CONFLICT, "Another account already uses this phone number.")
    if email and email != user.email and db.query(User).filter(User.email == email).first():
        raise HTTPException(status.HTTP_409_CONFLICT, "Another account already uses this email address.")

    user.name  = name
    user.phone = phone
    user.email = email
    db.commit()
    return _public_user(user)


# ── Change password (authenticated) ──────────────────────────────────────────

@router.post("/change-password")
def change_password(body: dict, db: DBSession = Depends(get_db), user: User = Depends(current_user)):
    current = str(body.get("currentPassword", ""))
    new     = str(body.get("newPassword", ""))
    if len(new) < 4:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "New password must be at least 4 characters.")
    if not verify_password(current, user.password_hash):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Current password is incorrect.")
    user.password_hash = hash_password(new)
    db.commit()
    return {"ok": True}


# ── Forgot password (lookup by phone, email the reset link) ──────────────────

@router.post("/forgot-password")
def forgot_password(body: ForgotPasswordIn, db: DBSession = Depends(get_db)):
    """
    Accepts the user's registered phone number.
    Looks up the email address on the account and sends a HMAC-signed,
    10-minute password-reset link to that address.

    Always returns 200 regardless of whether the phone is registered — this
    prevents user-enumeration attacks.
    """
    phone = body.phone.strip()
    user  = db.query(User).filter(User.phone == phone).first()

    if user:
        if not user.email:
            # Account exists but has no email — silently skip.
            # The UI still shows the generic "check your inbox" message.
            logger.warning(
                "[forgot-password] user %s has no email address on file — cannot send reset link.",
                user.id,
            )
        else:
            # Invalidate any outstanding unused tokens for this user
            db.query(PasswordResetToken).filter(
                PasswordResetToken.user_id == user.id,
                PasswordResetToken.used_at.is_(None),
            ).delete()

            # Generate HMAC-signed token (10 min expiry)
            hmac_token, expires_ts = generate_hmac_token(user.id)

            # Persist as one-time-use guard in DB
            from datetime import timezone as _tz
            import datetime as _dt
            expires_at = _dt.datetime.fromtimestamp(expires_ts, tz=_tz.utc)
            db.add(PasswordResetToken(
                token      = hmac_token,
                user_id    = user.id,
                expires_at = expires_at,
            ))
            db.commit()

            reset_url = f"{FRONTEND_URL}/reset-password?token={hmac_token}"
            send_password_reset_email(
                to_email       = user.email,
                to_name        = user.name,
                reset_url      = reset_url,
                expiry_minutes = RESET_TOKEN_EXPIRY_MINUTES,
            )
            logger.info("[forgot-password] Reset link sent to %s (user=%s)", user.email, user.id)

    # Generic response — never reveal whether phone is registered
    return {
        "ok":      True,
        "message": "If an account with that phone number exists and has an email on file, a reset link has been sent.",
    }


# ── Reset password (consume HMAC token) ──────────────────────────────────────

@router.post("/reset-password")
def reset_password(body: ResetPasswordIn, db: DBSession = Depends(get_db)):
    """
    Validates the HMAC-signed token, then sets the new password.

    Checks (in order):
      1. Token format is correct.
      2. HMAC signature matches (prevents forged tokens).
      3. Token has not expired (10-minute window verified by HMAC).
      4. Token exists in DB and has not been used (one-time use).
    """
    if len(body.new_password) < 4:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Password must be at least 4 characters.")

    # 1-3: HMAC verification (signature + expiry)
    valid, user_id, err = verify_hmac_token(body.token)
    if not valid:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, err or "Invalid or expired reset link.")

    # 4: One-time use — check DB row
    row = db.query(PasswordResetToken).filter(
        PasswordResetToken.token == body.token,
    ).first()

    if not row:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Invalid or expired reset link.")
    if row.used_at is not None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "This reset link has already been used.")

    user = db.get(User, row.user_id)
    if not user:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Invalid reset link.")

    # Update password + mark token used + invalidate all sessions
    user.password_hash = hash_password(body.new_password)
    row.used_at        = _now()
    db.query(Session).filter(Session.user_id == user.id).delete()
    db.commit()

    logger.info("[reset-password] Password updated for user %s", user.id)
    return {"ok": True, "message": "Password updated successfully. Please log in with your new password."}
