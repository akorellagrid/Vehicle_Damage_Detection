"""
backend/app/services/push_service.py

Firebase Cloud Messaging (browser push) — fires right after an AI
assessment finishes, alongside (not instead of) the existing SendGrid
email (see services/email_service.py and the persist_report_activity /
persist_multi_view_report_activity hooks that call both).

Credentials come from FIREBASE_SERVICE_ACCOUNT_JSON (the full service-account
JSON from Firebase Console → Project Settings → Service Accounts → Generate
new private key, pasted as one line — see .env.example). Never hardcoded,
never committed.

Fail-safe throughout, same contract as email_service: missing credentials,
an unreachable FCM, or a user with no registered device just skip sending —
never raises, never fails the pipeline. push_tokens holds only what's needed
to send (one row per browser registration) — no log of past sends is kept,
consistent with this project's "don't persist notification history" stance.
"""

from __future__ import annotations

import json
import logging
import os

logger = logging.getLogger(__name__)

_app = None
_init_attempted = False


def _get_firebase_app():
    """Lazily initialise the Firebase Admin app once per process. Returns
    None (never raises) if credentials are missing or invalid."""
    global _app, _init_attempted
    if _app is not None:
        return _app
    if _init_attempted:
        return None
    _init_attempted = True

    raw = os.environ.get("FIREBASE_SERVICE_ACCOUNT_JSON", "")
    if not raw:
        logger.warning(
            "[push] FIREBASE_SERVICE_ACCOUNT_JSON is not set — push notifications "
            "disabled. See .env.example."
        )
        return None

    try:
        import firebase_admin
        from firebase_admin import credentials

        cred = credentials.Certificate(json.loads(raw))
        _app = firebase_admin.initialize_app(cred)
        logger.info("[push] Firebase Admin initialized.")
        return _app
    except Exception as exc:
        logger.error(f"[push] Failed to initialize Firebase Admin: {exc}")
        return None


# ── Token registration (called from routers/push.py) ───────────────────────

def register_token(db, user_id: str, token: str) -> None:
    """Upsert a browser's FCM token under this user. Idempotent."""
    from ..models import PushToken

    row = db.get(PushToken, token)
    if row is None:
        db.add(PushToken(token=token, user_id=user_id))
    else:
        row.user_id = user_id  # re-registered under a different account (shared browser)
    db.commit()


def unregister_token(db, token: str) -> None:
    """Remove a token — called when the user disables push in Settings."""
    from ..models import PushToken

    db.query(PushToken).filter(PushToken.token == token).delete()
    db.commit()


# ── Sending ───────────────────────────────────────────────────────────────

def _send_to_tokens(title: str, body: str, tokens: list[str], data: dict) -> tuple[int, list[str]]:
    """
    Send one push per token. Returns (sent_count, invalid_tokens) — invalid_
    tokens is the subset FCM reports as unregistered, which the caller
    deletes so push_tokens self-cleans instead of accumulating dead browser
    registrations forever. sent_count only counts pushes FCM actually
    accepted — NOT tokens.length minus invalid, since a token can also fail
    for reasons that are neither "sent" nor "invalid" (e.g. quota, transient
    network error), and Firebase Admin not being configured at all must
    count as zero sent, not "everything except the invalid ones."
    """
    app = _get_firebase_app()
    if app is None or not tokens:
        return 0, []

    from firebase_admin import messaging

    sent = 0
    invalid: list[str] = []
    for token in tokens:
        try:
            messaging.send(
                messaging.Message(
                    notification=messaging.Notification(title=title, body=body),
                    data={k: str(v) for k, v in data.items()},
                    token=token,
                ),
                app=app,
            )
            sent += 1
        except messaging.UnregisteredError:
            invalid.append(token)
        except Exception as exc:
            logger.warning(f"[push] Failed to send to token {token[:12]}...: {exc}")
    return sent, invalid


def send_analysis_complete_push_for_user(
    user_id: str,
    job_id: str,
    result_url: str,
    damage_summary: str = "",
    claim_id: str | None = None,
) -> bool:
    """
    Notify every browser this user has registered for push that their AI
    damage analysis has finished. Mirrors email_service's
    send_analysis_complete_email_for_user — same trigger point, same
    "look the recipient up myself, never raise" contract.

    Returns True if at least one device accepted the push.
    """
    from ..db import SessionLocal
    from ..models import PushToken

    db = SessionLocal()
    try:
        tokens = [r.token for r in db.query(PushToken).filter(PushToken.user_id == user_id).all()]
        if not tokens:
            return False

        data = {"job_id": job_id, "url": result_url}
        if claim_id:
            data["claim_id"] = claim_id

        sent, invalid = _send_to_tokens(
            title="Analysis Complete",
            body=damage_summary or "Your AI damage analysis is ready to view.",
            tokens=tokens,
            data=data,
        )
        if invalid:
            db.query(PushToken).filter(PushToken.token.in_(invalid)).delete(synchronize_session=False)
            db.commit()
            logger.info(f"[push] Removed {len(invalid)} invalid token(s) for user {user_id}")

        if sent:
            logger.info(f"[push] Sent analysis-complete push to {sent} device(s) for user {user_id}")
        return sent > 0
    except Exception as exc:
        logger.error(f"[push] send_analysis_complete_push_for_user failed: {exc}")
        return False
    finally:
        db.close()
