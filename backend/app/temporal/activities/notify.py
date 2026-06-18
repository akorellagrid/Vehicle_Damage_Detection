"""
notify_activity — escalation reminder for unreviewed HITL sessions.

MVP: logs the reminder. No email/SMS/push (notification service is post-MVP per
CLAUDE.md). The activity exists so the workflow structure is correct and the
post-MVP implementation is a drop-in replacement.
"""

from __future__ import annotations

import logging

from temporalio import activity

from ..shared import NotifyInput

logger = logging.getLogger(__name__)


@activity.defn(name="notify_reviewer")
def notify_activity(inp: NotifyInput) -> None:
    """
    Remind the review team that a HITL session is overdue.
    Post-MVP: send email / Slack / push via the notification service.
    """
    logger.warning(
        f"HITL escalation reminder #{inp.attempt} | job_id={inp.job_id} | {inp.message}"
    )
