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
def persist_report_activity(job_id: str, result: AssessResult, session_id: str | None = None) -> None:
    """
    Upsert the AssessmentJob row with the finished report so it shows up on
    the admin dashboard. status is "pending_review" when escalated (updated
    again by update_job_status_activity once HITL resolves/expires), else
    "complete".

    When the job reaches "complete", a notification email is sent via
    SendGrid — email_service looks the recipient up itself (direct Postgres
    query, not this function's SQLAlchemy session), so this activity only
    needs to know the user_id.
    """
    from backend.app.core.config import load_config
    from backend.app.db import SessionLocal
    from backend.app.models import AssessmentJob
    from pipeline.claim_vectors import index_claim_vector, resolve_vehicle_info

    report = result.report
    status = "pending_review" if result.approval_decision == "ESCALATE_TO_HUMAN" else "complete"

    db = SessionLocal()
    try:
        row = db.get(AssessmentJob, job_id)
        if row is None:
            row = AssessmentJob(job_id=job_id)
            db.add(row)
        row.status = status
        row.approval_decision = result.approval_decision
        row.total_min = report.get("total_min")
        row.total_max = report.get("total_max")
        row.report = report
        row.session_id = session_id
        row.completed_at = datetime.now(timezone.utc)

        recipient_user_id = row.user_id
        recipient_claim_id = row.claim_id

        # Comparable-claims indexing (pgvector) — best-effort, never blocks or
        # fails this activity. See pipeline/claim_vectors.py.
        try:
            vehicle_make, vehicle_model = resolve_vehicle_info(
                db, user_id=row.user_id, vehicle_id=row.vehicle_id, claim_id=row.claim_id,
            )

            index_claim_vector(
                db,
                job_id=job_id,
                claim_id=row.claim_id,
                user_id=row.user_id,
                damage_part_map=report.get("damage_part_map", []),
                vehicle_make=vehicle_make,
                vehicle_model=vehicle_model,
                total_min=row.total_min,
                total_max=row.total_max,
                config=load_config(),
            )
        except Exception as exc:
            logger.warning(f"Job {job_id}: claim vector indexing skipped — {exc}")

        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()

    logger.info(
        f"Job {job_id}: report finalised — "
        f"approval={result.approval_decision} "
        f"total_min={report.get('total_min')} "
        f"total_max={report.get('total_max')} INR"
    )

    # Send analysis-complete notification whenever the report is finalised —
    # ESCALATE_TO_HUMAN ("pending_review") still means the AI finished and the
    # user has results to look at, just with a human review pending. Matches
    # assessment.py's single-image path, which already sends unconditionally.
    # (non-fatal if SendGrid isn't configured or the account has no email —
    # send_analysis_complete_email_for_user handles both, never raises.)
    if recipient_user_id:
        import os
        from backend.app.services.email_service import send_analysis_complete_email_for_user
        from backend.app.services.notification_prefs import get_channel_prefs
        from backend.app.services.push_service import send_analysis_complete_push_for_user
        from backend.app.services.sms_service import send_analysis_complete_sms_for_user

        frontend_url = os.getenv("FRONTEND_URL", "http://localhost:5173")
        total_min = report.get("total_min")
        total_max = report.get("total_max")
        cost_line = (
            f"Estimated repair cost: ₹{total_min:,} – ₹{total_max:,}"
            if total_min is not None and total_max is not None
            else "Analysis complete — open the app to view results."
        )
        summary = (
            f"{cost_line} (pending human review before final approval)"
            if status == "pending_review"
            else cost_line
        )
        result_url = f"{frontend_url}/users?page=reports"

        email_enabled, sms_enabled = get_channel_prefs(recipient_user_id)

        if email_enabled:
            send_analysis_complete_email_for_user(
                user_id=recipient_user_id,
                job_id=job_id[:8],
                result_url=result_url,
                damage_summary=summary,
                claim_id=recipient_claim_id,
            )

        # Browser push (Firebase) — self-gated: only sends if this user has
        # actually registered a device (see push_service.py), so no explicit
        # preference check needed here.
        send_analysis_complete_push_for_user(
            user_id=recipient_user_id,
            job_id=job_id[:8],
            result_url=result_url,
            damage_summary=summary,
            claim_id=recipient_claim_id,
        )

        if sms_enabled:
            send_analysis_complete_sms_for_user(
                user_id=recipient_user_id,
                job_id=job_id[:8],
                result_url=result_url,
                damage_summary=summary,
                claim_id=recipient_claim_id,
            )


@activity.defn(name="update_job_status")
def update_job_status_activity(
    job_id: str,
    status: str,
    report: dict[str, Any] | None = None,
    error: str | None = None,
) -> None:
    """
    Update the AssessmentJob row's terminal state — used for: early pipeline
    failures (get_image/init_conversation/finalize_report), HITL resolution
    (status=complete with human_decision merged into report), and HITL
    72h expiry (status=review_expired). No-op if the row doesn't exist.
    """
    from backend.app.db import SessionLocal
    from backend.app.models import AssessmentJob

    db = SessionLocal()
    try:
        row = db.get(AssessmentJob, job_id)
        if row is None:
            return
        row.status = status
        if report is not None:
            row.report = report
            row.approval_decision = report.get("approval_decision", row.approval_decision)
            row.total_min = report.get("total_min", row.total_min)
            row.total_max = report.get("total_max", row.total_max)
        if error is not None:
            row.error = error
        if status in ("complete", "failed", "review_expired"):
            row.completed_at = datetime.now(timezone.utc)
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()

    logger.info(f"Job {job_id}: status updated to {status}")
