"""
backend/app/services/sms_service.py

Twilio SMS — fires right after an AI assessment finishes, alongside (not
instead of) the existing email and push channels (see services/email_service.py,
services/push_service.py, and the persist_report_activity /
persist_multi_view_report_activity hooks that call all three).

Credentials come from TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN / TWILIO_FROM_NUMBER
(see .env.example). Never hardcoded, never committed.

Users register with a bare local phone number (no country code — see
backend/app/models.py::User.phone), but Twilio requires E.164 (+<country><number>).
SMS_DEFAULT_COUNTRY_CODE (default "+91") is prepended to any number that
doesn't already start with "+" — a best-effort default for this deployment,
not a real phone-verification system.

Fail-safe throughout, same contract as email_service/push_service: missing
credentials, a malformed number, or a Twilio API error just skip sending —
never raises, never fails the pipeline. No send log is kept, consistent with
this project's "don't persist notification history" stance.
"""

from __future__ import annotations

import logging
import os

logger = logging.getLogger(__name__)

_client = None
_init_attempted = False


def _get_twilio_client():
    """Lazily create the Twilio client once per process. Returns None (never
    raises) if credentials are missing or invalid."""
    global _client, _init_attempted
    if _client is not None:
        return _client
    if _init_attempted:
        return None
    _init_attempted = True

    account_sid = os.environ.get("TWILIO_ACCOUNT_SID", "")
    auth_token = os.environ.get("TWILIO_AUTH_TOKEN", "")
    if not account_sid or not auth_token:
        logger.warning(
            "[sms] TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN not set — SMS "
            "notifications disabled. See .env.example."
        )
        return None

    try:
        from twilio.rest import Client

        _client = Client(account_sid, auth_token)
        logger.info("[sms] Twilio client initialized.")
        return _client
    except Exception as exc:
        logger.error(f"[sms] Failed to initialize Twilio client: {exc}")
        return None


def _to_e164(phone: str) -> str | None:
    """Best-effort E.164 normalisation. Returns None if the number is clearly unusable."""
    digits = "".join(c for c in phone if c.isdigit() or c == "+")
    if not digits:
        return None
    if digits.startswith("+"):
        return digits
    default_cc = os.environ.get("SMS_DEFAULT_COUNTRY_CODE", "+91")
    return f"{default_cc}{digits}"


# Characters outside GSM-7 (₹, en/em dashes, curly quotes, ...) force the
# whole message into UCS-2 encoding, which cuts the per-segment character
# budget from 160 down to 70 — on a Twilio trial account (which also
# prepends its own "Sent from your Twilio trial account -" banner) that's
# enough to blow past the trial length cap entirely (error 30044, confirmed
# in testing). Keep SMS bodies plain ASCII and short.
_ASCII_REPLACEMENTS = {"₹": "Rs.", "–": "-", "—": "-", "’": "'", "‘": "'", "“": '"', "”": '"'}


def _sms_safe(text: str) -> str:
    for src, dst in _ASCII_REPLACEMENTS.items():
        text = text.replace(src, dst)
    return text.encode("ascii", "ignore").decode("ascii")


def send_analysis_complete_sms_for_user(
    user_id: str,
    job_id: str,
    result_url: str,
    damage_summary: str = "",
    claim_id: str | None = None,
) -> bool:
    """
    Text the user that their AI damage analysis has finished. Mirrors
    email_service.send_analysis_complete_email_for_user and push_service.
    send_analysis_complete_push_for_user — same trigger point, same "look
    the recipient up myself, never raise" contract.

    SMS bodies are kept short (no HTML, no long summaries) since carriers
    bill/split messages over ~160 characters.

    Returns True if Twilio accepted the message.
    """
    from ..db import SessionLocal
    from ..models import User

    client = _get_twilio_client()
    if client is None:
        return False

    from_number = os.environ.get("TWILIO_FROM_NUMBER", "")
    if not from_number:
        logger.warning("[sms] TWILIO_FROM_NUMBER not set — skipping SMS.")
        return False

    db = SessionLocal()
    try:
        user = db.get(User, user_id)
        if user is None or not user.phone:
            return False

        to_number = _to_e164(user.phone)
        if not to_number:
            logger.warning(f"[sms] Could not normalise phone number for user {user_id} — skipping.")
            return False

        claim_line = f" ({claim_id})" if claim_id else ""
        summary = _sms_safe(damage_summary).strip()
        # Trim the shared (email/push) summary down to something that still
        # fits a single GSM-7 segment alongside the rest of the message.
        if len(summary) > 70:
            summary = summary[:67] + "..."
        body = _sms_safe(f"CrashLens: analysis ready{claim_line}. {summary} {result_url}").strip()
        # Overall safety cap — Twilio trial accounts additionally prepend
        # their own "Sent from your Twilio trial account -" banner, which
        # eats further into whatever length limit they enforce.
        if len(body) > 140:
            body = body[:137] + "..."

        try:
            message = client.messages.create(from_=from_number, to=to_number, body=body)
            logger.info(f"[sms] Sent analysis-complete SMS to user {user_id} (sid={message.sid})")
            return True
        except Exception as exc:
            logger.warning(f"[sms] Failed to send SMS to user {user_id}: {exc}")
            return False
    except Exception as exc:
        logger.error(f"[sms] send_analysis_complete_sms_for_user failed: {exc}")
        return False
    finally:
        db.close()
