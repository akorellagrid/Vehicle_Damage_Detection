"""
backend/app/services/email_service.py

SendGrid email service — credentials and template IDs come from environment
variables (see .env.example), never from source. db.py's load_dotenv() call
populates os.environ from .env before this module is imported.

Deliberately has NO dependency on backend/app/db.py or models.py — user
lookups here go through their own lightweight psycopg2 connection straight
to Postgres (see _fetch_user_contact), not the app's SQLAlchemy engine/
session machinery. That keeps this module usable standalone with nothing
but a Postgres connection and a SendGrid key.

Two template types:

1. Password Reset  (RESET_TEMPLATE_ID)
   Handlebars variables: {{name}}, {{reset_url}}, {{expiry_minutes}}, {{company_name}}

2. Analysis Complete  (ANALYSIS_TEMPLATE_ID)
   Handlebars variables: {{name}}, {{job_id}}, {{claim_id}}, {{result_url}},
   {{damage_summary}}, {{company_name}}

   NOTE: this module only controls what DATA fills the template's variables —
   the template's own HTML/design lives in the SendGrid dashboard (Dynamic
   Templates) and must be edited there. Static text baked directly into a
   template (not a {{variable}}) can't be changed from here at all; the
   SENDGRID_API_KEY is intentionally restricted to mail.send only, so it
   can't read or edit template content via the API either.

HMAC token security (password reset):
  - Token = HMAC-SHA256(secret_key, user_id + ":" + expires_ts)
  - Link carries:  ?uid=<user_id>&exp=<unix_ts>&sig=<hex_digest>
  - Expires in RESET_TOKEN_EXPIRY_MINUTES (10 min)
  - One-time use enforced by the PasswordResetToken DB row
"""

from __future__ import annotations

import hashlib
import hmac
import logging
import os
import time

logger = logging.getLogger(__name__)

# ── SendGrid credentials (from environment — see .env.example) ────────────────
SENDGRID_API_KEY = os.environ.get("SENDGRID_API_KEY", "")
FROM_EMAIL        = os.environ.get("SENDGRID_FROM_EMAIL", "")
FROM_NAME         = os.environ.get("SENDGRID_FROM_NAME", "CrashLens")

# Product/company name — passed as {{company_name}} to every template.
COMPANY_NAME = os.environ.get("COMPANY_NAME", "CrashLens")

# SendGrid Dynamic Template IDs
RESET_TEMPLATE_ID    = os.environ.get("SENDGRID_RESET_TEMPLATE_ID", "")
ANALYSIS_TEMPLATE_ID = os.environ.get("SENDGRID_ANALYSIS_TEMPLATE_ID", "")

# ── HMAC token config ─────────────────────────────────────────────────────────
# This secret is used to sign reset-link tokens — must come from the
# environment (see .env.example: RESET_TOKEN_SECRET). A source-code default
# would let anyone forge reset tokens for any account; a per-process random
# fallback would invalidate every outstanding link on each server restart.
_secret_env = os.environ.get("RESET_TOKEN_SECRET", "")
if not _secret_env:
    logger.warning(
        "[email] RESET_TOKEN_SECRET is not set — password-reset links will not "
        "verify correctly across server restarts. Set it in .env."
    )
HMAC_SECRET = _secret_env.encode() or b"unset-reset-token-secret-set-RESET_TOKEN_SECRET-in-env"

# Reset link validity window
RESET_TOKEN_EXPIRY_MINUTES = 10
RESET_TOKEN_EXPIRY_SECONDS = RESET_TOKEN_EXPIRY_MINUTES * 60

# ── Direct Postgres lookup (Docker) ────────────────────────────────────────────
# Same DATABASE_URL the rest of the app uses (docker/docker-compose.yml maps
# Postgres to localhost:5433) — normalised from SQLAlchemy's "postgresql+
# psycopg2://" scheme to the plain "postgresql://" psycopg2.connect() expects.
_DATABASE_URL = os.environ.get(
    "DATABASE_URL", "postgresql://admin:secret@localhost:5433/damage_ai"
).replace("postgresql+psycopg2://", "postgresql://")


def _fetch_user_contact(
    user_id: str | None = None, phone: str | None = None,
) -> tuple[str | None, str | None]:
    """
    Look up (email, name) directly from the `users` table in Postgres — one
    throwaway connection, no ORM session. Returns (None, None) on any
    failure (missing row, connection error, etc.); callers treat that as
    "nothing to send to" and never raise.
    """
    if not user_id and not phone:
        return None, None

    try:
        import psycopg2  # type: ignore

        conn = psycopg2.connect(_DATABASE_URL)
        try:
            with conn.cursor() as cur:
                if user_id:
                    cur.execute("SELECT email, name FROM users WHERE id = %s", (user_id,))
                else:
                    cur.execute("SELECT email, name FROM users WHERE phone = %s", (phone,))
                row = cur.fetchone()
            return (row[0], row[1]) if row else (None, None)
        finally:
            conn.close()
    except Exception as exc:
        logger.error("[email] Could not look up user contact info: %s", exc)
        return None, None


# ── HMAC token helpers ────────────────────────────────────────────────────────

def generate_hmac_token(user_id: str) -> tuple[str, int]:
    """
    Create a signed, time-limited reset token.

    Returns:
        (token_string, expires_at_unix_ts)

    Token format (URL-safe, no padding issues):
        <user_id>:<expires_ts>:<hex_signature>

    The caller stores this token in the DB as a one-time use guard.
    """
    expires_ts = int(time.time()) + RESET_TOKEN_EXPIRY_SECONDS
    message    = f"{user_id}:{expires_ts}".encode()
    signature  = hmac.new(HMAC_SECRET, message, hashlib.sha256).hexdigest()
    token      = f"{user_id}:{expires_ts}:{signature}"
    return token, expires_ts


def verify_hmac_token(token: str) -> tuple[bool, str | None, str | None]:
    """
    Verify a reset token.

    Returns:
        (valid: bool, user_id: str | None, error_message: str | None)

    Checks:
        1. Token has the correct format.
        2. HMAC signature matches — prevents forgery.
        3. Token has not expired (10-minute window).
    """
    try:
        parts = token.split(":")
        if len(parts) != 3:
            return False, None, "Invalid reset link."

        user_id, expires_ts_str, provided_sig = parts
        expires_ts = int(expires_ts_str)
    except (ValueError, AttributeError):
        return False, None, "Invalid reset link."

    # 1. Check expiry first (cheaper than HMAC)
    if int(time.time()) > expires_ts:
        return False, None, "This reset link has expired. Please request a new one."

    # 2. Verify HMAC signature (constant-time comparison prevents timing attacks)
    message      = f"{user_id}:{expires_ts}".encode()
    expected_sig = hmac.new(HMAC_SECRET, message, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected_sig, provided_sig):
        return False, None, "Invalid reset link."

    return True, user_id, None


# ── Audit log (append-only JSONL, same convention as feedback_log.jsonl) ──────

def _write_email_log(
    email_type: str, to_email: str, success: bool,
    status_code: int | None = None, error: str | None = None,
) -> None:
    """
    Record every send attempt — console logs scroll away, this is the
    durable, reviewable trail. Best-effort: a logging failure must never
    break the actual email send, so this never raises.
    """
    try:
        import datetime
        import json

        from ..core import config

        entry = {
            "timestamp":   datetime.datetime.now(datetime.timezone.utc).isoformat(),
            "type":        email_type,
            "to_email":    to_email,
            "success":     success,
            "status_code": status_code,
            "error":       error,
        }
        config.EMAIL_LOG.parent.mkdir(parents=True, exist_ok=True)
        with open(config.EMAIL_LOG, "a") as f:
            f.write(json.dumps(entry) + "\n")
    except Exception as exc:
        logger.error("[email] Could not write to email log: %s", exc)


# ── Internal SendGrid helper ──────────────────────────────────────────────────

def _send(email_type: str, template_id: str, to_email: str, to_name: str, data: dict) -> bool:
    """
    Send a single dynamic-template email via SendGrid.
    Returns True on success, False on failure (never raises). Every outcome
    — success, missing config, or a SendGrid-side error — is written to
    EMAIL_LOG in addition to the usual logger calls.
    """
    if not SENDGRID_API_KEY or not FROM_EMAIL:
        logger.warning("[email] SendGrid credentials missing — skipping email to %s.", to_email)
        _write_email_log(email_type, to_email, False, error="SendGrid credentials missing")
        return False

    if not template_id:
        logger.warning("[email] Template ID is empty — skipping email to %s.", to_email)
        _write_email_log(email_type, to_email, False, error="Template ID is empty")
        return False

    try:
        from sendgrid import SendGridAPIClient          # type: ignore
        from sendgrid.helpers.mail import Mail         # type: ignore

        message = Mail(
            from_email=(FROM_EMAIL, FROM_NAME),
            to_emails=to_email,
        )
        message.template_id = template_id
        message.dynamic_template_data = data

        sg       = SendGridAPIClient(SENDGRID_API_KEY)
        response = sg.send(message)

        if response.status_code in (200, 201, 202):
            logger.info(
                "[email] Sent template %s to %s (HTTP %s)",
                template_id, to_email, response.status_code,
            )
            _write_email_log(email_type, to_email, True, status_code=response.status_code)
            return True

        logger.error(
            "[email] Unexpected HTTP %s when sending template %s to %s",
            response.status_code, template_id, to_email,
        )
        _write_email_log(email_type, to_email, False, status_code=response.status_code,
                          error=f"Unexpected HTTP {response.status_code}")
        return False

    except ImportError:
        logger.error("[email] sendgrid not installed. Run: pip install sendgrid")
        _write_email_log(email_type, to_email, False, error="sendgrid package not installed")
        return False
    except Exception as exc:
        logger.error("[email] Failed to send to %s: %s", to_email, exc)
        _write_email_log(email_type, to_email, False, error=str(exc))
        return False


# ── Public API ────────────────────────────────────────────────────────────────

def send_password_reset_email(
    to_email: str,
    to_name:  str,
    reset_url: str,
    expiry_minutes: int = RESET_TOKEN_EXPIRY_MINUTES,
) -> bool:
    """
    Send the password-reset email.

    Template variables:
        {{name}}           — user display name
        {{reset_url}}      — full URL with HMAC token embedded
        {{expiry_minutes}} — how long the link is valid (10)
        {{company_name}}   — "CrashLens" (override via COMPANY_NAME env var)
    """
    logger.info("[email] Sending password-reset email to %s", to_email)
    return _send(
        email_type="password_reset",
        template_id=RESET_TEMPLATE_ID,
        to_email=to_email,
        to_name=to_name,
        data={
            "name":           to_name,
            "reset_url":      reset_url,
            "expiry_minutes": expiry_minutes,
            "company_name":   COMPANY_NAME,
        },
    )


def send_analysis_complete_email(
    to_email:       str,
    to_name:        str,
    job_id:         str,
    result_url:     str,
    damage_summary: str = "",
    claim_id:       str = "",
) -> bool:
    """
    Notify the user that their AI damage analysis has finished.

    Template variables:
        {{name}}           — user display name
        {{job_id}}         — short job identifier for display
        {{claim_id}}       — the claim this assessment belongs to (may be empty)
        {{result_url}}     — deep-link back into the app
        {{damage_summary}} — human-readable one-liner (may be empty)
        {{company_name}}   — "CrashLens" (override via COMPANY_NAME env var)
    """
    logger.info("[email] Sending analysis-complete email to %s (job=%s)", to_email, job_id)
    return _send(
        email_type="analysis_complete",
        template_id=ANALYSIS_TEMPLATE_ID,
        to_email=to_email,
        to_name=to_name,
        data={
            "name":           to_name,
            "job_id":         job_id,
            "claim_id":       claim_id,
            "result_url":     result_url,
            "damage_summary": damage_summary,
            "company_name":   COMPANY_NAME,
        },
    )


def send_analysis_complete_email_for_user(
    user_id:        str,
    job_id:         str,
    result_url:     str,
    damage_summary: str = "",
    claim_id:       str | None = None,
) -> bool:
    """
    Same as send_analysis_complete_email, but looks the recipient up directly
    from Postgres (via _fetch_user_contact) instead of requiring the caller
    to already have a User row in hand. Returns False (no-op) if the account
    has no email on file.
    """
    email, name = _fetch_user_contact(user_id=user_id)
    if not email:
        logger.info("[email] No email on file for user %s — skipping analysis-complete email.", user_id)
        return False
    return send_analysis_complete_email(
        to_email=email,
        to_name=name or "User",
        job_id=job_id,
        result_url=result_url,
        damage_summary=damage_summary,
        claim_id=claim_id or "",
    )
