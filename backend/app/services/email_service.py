"""
backend/app/services/email_service.py

SendGrid email service — credentials and template IDs are hardcoded here
so every developer who clones the repo can send emails without any extra setup.

Two template types:

1. Password Reset  (RESET_TEMPLATE_ID)
   Handlebars variables: {{name}}, {{reset_url}}, {{expiry_minutes}}

2. Analysis Complete  (ANALYSIS_TEMPLATE_ID)
   Handlebars variables: {{name}}, {{job_id}}, {{result_url}}, {{damage_summary}}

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
import time

logger = logging.getLogger(__name__)

# ── SendGrid credentials (intentionally in source so the team can share them) ─
SENDGRID_API_KEY   = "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"
FROM_EMAIL         = "vehdetection@gmail.com"
FROM_NAME          = "VehicleDamage AI"

# SendGrid Dynamic Template IDs
RESET_TEMPLATE_ID    = "d-fb25f9426ddb46a0b69ae117e975b4fa"
ANALYSIS_TEMPLATE_ID = "d-9a7f610b6d0943369372b1dc744dfbf6"

# ── HMAC token config ─────────────────────────────────────────────────────────
# This secret is used to sign reset-link tokens.  Change it to a long random
# string in production (any change will invalidate all outstanding links).
HMAC_SECRET = b"veh-dmg-reset-secret-key-2024"

# Reset link validity window
RESET_TOKEN_EXPIRY_MINUTES = 10
RESET_TOKEN_EXPIRY_SECONDS = RESET_TOKEN_EXPIRY_MINUTES * 60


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


# ── Internal SendGrid helper ──────────────────────────────────────────────────

def _send(template_id: str, to_email: str, to_name: str, data: dict) -> bool:
    """
    Send a single dynamic-template email via SendGrid.
    Returns True on success, False on failure (never raises).
    """
    if not SENDGRID_API_KEY or not FROM_EMAIL:
        logger.warning("[email] SendGrid credentials missing — skipping email to %s.", to_email)
        return False

    if not template_id:
        logger.warning("[email] Template ID is empty — skipping email to %s.", to_email)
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
            return True

        logger.error(
            "[email] Unexpected HTTP %s when sending template %s to %s",
            response.status_code, template_id, to_email,
        )
        return False

    except ImportError:
        logger.error("[email] sendgrid not installed. Run: pip install sendgrid")
        return False
    except Exception as exc:
        logger.error("[email] Failed to send to %s: %s", to_email, exc)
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
    """
    logger.info("[email] Sending password-reset email to %s", to_email)
    return _send(
        template_id=RESET_TEMPLATE_ID,
        to_email=to_email,
        to_name=to_name,
        data={
            "name":           to_name,
            "reset_url":      reset_url,
            "expiry_minutes": expiry_minutes,
        },
    )


def send_analysis_complete_email(
    to_email:       str,
    to_name:        str,
    job_id:         str,
    result_url:     str,
    damage_summary: str = "",
) -> bool:
    """
    Notify the user that their AI damage analysis has finished.

    Template variables:
        {{name}}           — user display name
        {{job_id}}         — short job identifier for display
        {{result_url}}     — deep-link back into the app
        {{damage_summary}} — human-readable one-liner (may be empty)
    """
    logger.info("[email] Sending analysis-complete email to %s (job=%s)", to_email, job_id)
    return _send(
        template_id=ANALYSIS_TEMPLATE_ID,
        to_email=to_email,
        to_name=to_name,
        data={
            "name":           to_name,
            "job_id":         job_id,
            "result_url":     result_url,
            "damage_summary": damage_summary,
        },
    )
