"""
Persistence activities — idempotent DB writes for pipeline outputs.

persist_images_activity
    Save annotated/masked/merged images to claim_images. Idempotent: checks for
    existing rows before inserting (safe to retry after a crash).
    Also creates the in-memory state.sessions entry for HITL so the existing
    session-editing routes continue to work without changes.

persist_report_activity
    No-op for MVP — the report lives in Temporal's own persistence within the
    72h retention window. Log the completion for observability.
    Post-MVP: write to a dedicated `assessment_results` table for longer retention.
"""

from __future__ import annotations

import logging
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from temporalio import activity

from ..shared import AssessResult

logger = logging.getLogger(__name__)


@activity.defn(name="persist_images")
def persist_images_activity(job_id: str, result: AssessResult) -> str | None:
    """
    Write annotated/masked/merged images to claim_images (idempotent).
    Create a state.sessions entry when approval is ESCALATE_TO_HUMAN.

    Returns the session_id (== job_id) when a HITL session is created, else None.
    Per the plan: session_id = job_id so image/session endpoints work without a
    separate lookup table.
    """
    from backend.app import state
    from backend.app.db import SessionLocal
    from backend.app.models import ClaimImage
    from pipeline.schema import FinalDamageReport, SessionState

    report = result.report
    image_slots = [
        ("annotated", report.get("annotated_image_path")),
        ("masked",    report.get("masked_image_path")),
        ("merged",    report.get("merged_image_path")),
    ]

    db = SessionLocal()
    try:
        saved: list[str] = []
        for img_type, path in image_slots:
            if not path:
                continue
            p = Path(path)
            if not p.exists():
                continue
            # Idempotency: skip if already persisted (retry scenario).
            if db.query(ClaimImage).filter(
                ClaimImage.job_id == job_id,
                ClaimImage.image_type == img_type,
            ).first():
                p.unlink(missing_ok=True)
                continue
            db.add(ClaimImage(
                job_id=job_id,
                image_type=img_type,
                mime_type="image/jpeg",
                data=p.read_bytes(),
            ))
            p.unlink(missing_ok=True)
            saved.append(img_type)

        db.commit()
        if saved:
            logger.info(f"Job {job_id}: images persisted — {saved}")
    except Exception as exc:
        db.rollback()
        logger.warning(f"Job {job_id}: image persist failed — {exc}")
        raise
    finally:
        db.close()

    # Create the HITL session when needed. session_id == job_id (plan §3).
    session_id: str | None = None
    if result.approval_decision == "ESCALATE_TO_HUMAN":
        session_id = job_id
        state.sessions[session_id] = SessionState(
            session_id=session_id,
            status="pending_review",
            report=FinalDamageReport(**report),
            created_at=datetime.now(timezone.utc).isoformat(),
            claim_id=report.get("claim_id") or None,
            job_id=job_id,
        )
        logger.info(f"Job {job_id}: HITL session created (session_id=job_id={job_id})")

    return session_id


@activity.defn(name="persist_report")
def persist_report_activity(job_id: str, result: AssessResult) -> None:
    """
    MVP: log completion only. The report lives in Temporal state for 72h.
    Post-MVP: INSERT INTO assessment_results (job_id, report_json, created_at).
    """
    logger.info(
        f"Job {job_id}: report finalised — "
        f"approval={result.approval_decision} "
        f"total_min={result.report.get('total_min')} "
        f"total_max={result.report.get('total_max')} INR"
    )
