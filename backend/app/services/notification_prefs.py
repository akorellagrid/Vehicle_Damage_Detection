"""
backend/app/services/notification_prefs.py

Per-user delivery-channel preferences for analysis-complete notifications —
read from the same UserSettings row the Settings page's "Delivery Channels"
toggles write to (see frontend/src/app/lib/settingsStore.ts::AppSettings).

Push has no boolean here: it's self-gating — a token only exists in
push_tokens if the user has actually granted browser permission and enabled
it in Settings, so there's nothing extra to check server-side (see
push_service.py).
"""

from __future__ import annotations

import logging

logger = logging.getLogger(__name__)


def get_channel_prefs(user_id: str) -> tuple[bool, bool]:
    """
    Returns (email_enabled, sms_enabled) for this user.

    Missing settings row or missing keys default to (True, False) — matches
    AppSettings' DEFAULT_SETTINGS on the frontend, so a user who's never
    opened Settings still gets the same behavior as before these toggles
    existed (email on, SMS opt-in). Never raises: any DB error falls back
    to the same default rather than silently dropping the notification.
    """
    from ..db import SessionLocal
    from ..models import UserSettings

    db = SessionLocal()
    try:
        row = db.get(UserSettings, user_id)
        data = row.data if row else {}
        return bool(data.get("channelEmail", True)), bool(data.get("channelSms", False))
    except Exception as exc:
        logger.warning(f"[notification_prefs] Failed to read channel prefs for user {user_id}: {exc}")
        return True, False
    finally:
        db.close()
