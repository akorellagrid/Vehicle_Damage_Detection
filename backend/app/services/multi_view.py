"""
backend/app/services/multi_view.py

Background job runner for multi-view damage assessment.

Runs orchestrator.run() sequentially for each uploaded view (Ollama queues
requests anyway so parallelism buys nothing here), merges results via
pipeline.multi_view.build_multi_view_report(), and records the job outcome.
"""

import asyncio
import logging
import time
from pathlib import Path
from typing import Dict

from fastapi.concurrency import run_in_threadpool

from .. import state
from ..db import SessionLocal
from ..models import AssessmentJob, ClaimImage

logger = logging.getLogger(__name__)

MULTI_VIEW_TIMEOUT_S = 1440  # 24 min (4 views × 6 min each)


def _update_job_row(job_id: str, **fields) -> None:
    """
    Sync upsert of the AssessmentJob row — mirrors the Temporal persistence
    activities (persist_report_activity / update_job_status_activity) so
    multi-view jobs show up on the admin dashboard exactly like single-image
    ones, even though they never run inside a Temporal workflow. No-op if the
    row was never created (defensive only; the router always creates it).
    """
    db = SessionLocal()
    try:
        row = db.get(AssessmentJob, job_id)
        if row is None:
            return
        for key, value in fields.items():
            setattr(row, key, value)
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def _persist_all_view_images(
    job_id: str,
    view_paths: Dict[str, Path],
    per_view_reports: Dict[str, dict],
) -> None:
    """
    The admin job-image endpoint only knows the 4 canonical types (original /
    annotated / masked / merged) — it has no per-view concept. Persist EVERY
    view's images under namespaced types ("{type}__{view}", e.g.
    "original__front") so the admin dashboard can show and correct each
    uploaded photo individually, not just one representative view. The first
    (primary) view is ALSO saved under the bare canonical types for backward
    compatibility with code that has no per-view concept (e.g. Re-run AI's
    single-image fallback, the bare "original"/"annotated" fallback chain in
    GET /admin/jobs/{id}/image/{type}). Idempotent: skips types already saved.
    """
    primary_view = next(iter(view_paths))
    db = SessionLocal()
    try:
        saved: list[str] = []
        for view_name, img_path in view_paths.items():
            report = per_view_reports.get(view_name, {})
            slots = [
                ("original", str(img_path)),
                ("annotated", report.get("annotated_image_path")),
                ("masked", report.get("masked_image_path")),
                ("merged", report.get("merged_image_path")),
            ]
            for img_type, path in slots:
                if not path:
                    continue
                p = Path(path)
                if not p.exists():
                    continue
                data = p.read_bytes()
                for namespaced_type in (
                    [img_type, f"{img_type}__{view_name}"]
                    if view_name == primary_view
                    else [f"{img_type}__{view_name}"]
                ):
                    if db.query(ClaimImage).filter(
                        ClaimImage.job_id == job_id,
                        ClaimImage.image_type == namespaced_type,
                    ).first():
                        continue
                    db.add(ClaimImage(
                        job_id=job_id,
                        image_type=namespaced_type,
                        mime_type="image/jpeg",
                        data=data,
                    ))
                    saved.append(namespaced_type)
        db.commit()
        if saved:
            logger.info(f"Multi-view job {job_id}: view images persisted — {saved}")
    except Exception as exc:
        db.rollback()
        logger.warning(f"Multi-view job {job_id}: image persist failed — {exc}")
    finally:
        db.close()


async def run_multi_view_job(
    job_id: str,
    view_paths: Dict[str, Path],   # view_name → saved image path
    config: dict,
    claim_id: str | None,
    incident_description: str | None = None,
) -> None:
    """
    For each provided view: run the single-image orchestrator in the threadpool,
    then merge all results into a MultiViewDamageReport.
    """
    try:
        state.jobs[job_id]["status"] = "processing"
        import datetime, time as _time
        state.jobs[job_id]["started_at"] = datetime.datetime.now(
            datetime.timezone.utc
        ).isoformat()

        t_start = _time.monotonic()

        # Run orchestrator for each view sequentially (Ollama is single-threaded).
        from pipeline.orchestrator import run as orchestrator_run

        per_view_reports: Dict[str, dict] = {}
        for view_name, img_path in view_paths.items():
            logger.info(f"Multi-view job {job_id}: running view '{view_name}'")
            report = await asyncio.wait_for(
                run_in_threadpool(
                    orchestrator_run,
                    str(img_path.resolve()),
                    config,
                    {"claim_id": claim_id} if claim_id else None,
                ),
                timeout=MULTI_VIEW_TIMEOUT_S,
            )
            per_view_reports[view_name] = report
            logger.info(
                f"Multi-view job {job_id}: view '{view_name}' done — "
                f"{len(report.get('damage_part_map', []))} damage item(s)"
            )

        total_elapsed = round(_time.monotonic() - t_start, 2)

        # Merge into a MultiViewDamageReport.
        from pipeline.multi_view import build_multi_view_report
        multi_report = build_multi_view_report(
            per_view_reports=per_view_reports,
            total_inference_s=total_elapsed,
            config=config,
            claim_id=claim_id,
            incident_description=incident_description,
        )

        result = multi_report.model_dump()
        # DB row status mirrors the single-image Temporal path (persist_report_
        # activity): "pending_review" when escalated, so the admin dashboard
        # doesn't show "Complete" next to "Escalated" as if nothing further is
        # needed. state.jobs["status"] is a SEPARATE thing — it's what the
        # user-facing poller (assessDamageMulti in api.ts) reads from GET
        # /job/{id}, and that poller only recognizes "complete"/"failed" as
        # terminal. The Temporal single-image path handles this exact split by
        # normalizing "pending_review" → top-level "complete" with a nested
        # result.status (see GET /job/{id}'s Temporal branch) — multi-view has
        # no such translation layer, so state.jobs["status"] must stay
        # "complete" unconditionally here, or the poller spins until its
        # 20-minute timeout instead of ever finishing.
        db_status = "pending_review" if multi_report.approval_decision == "ESCALATE_TO_HUMAN" else "complete"
        state.jobs[job_id]["status"] = "complete"
        state.jobs[job_id]["result"] = result

        import datetime as _dt
        completed_at = _dt.datetime.now(_dt.timezone.utc)
        state.jobs[job_id]["completed_at"] = completed_at.isoformat()
        logger.info(
            f"Multi-view job {job_id} complete in {total_elapsed}s — "
            f"{len(multi_report.unified_damage_map)} unique damage items, "
            f"approval={multi_report.approval_decision}"
        )

        await run_in_threadpool(
            _persist_all_view_images,
            job_id,
            view_paths,
            per_view_reports,
        )

        await run_in_threadpool(
            _update_job_row,
            job_id,
            status=db_status,
            approval_decision=multi_report.approval_decision,
            total_min=multi_report.total_min,
            total_max=multi_report.total_max,
            report=result,
            completed_at=completed_at,
        )

    except asyncio.TimeoutError:
        logger.error(f"Multi-view job {job_id} timed out after {MULTI_VIEW_TIMEOUT_S}s")
        error = (
            f"Multi-view job timed out after {MULTI_VIEW_TIMEOUT_S}s. "
            "Try submitting fewer views or check Ollama availability."
        )
        state.jobs[job_id]["status"] = "failed"
        state.jobs[job_id]["error"] = error
        import datetime as _dt
        await run_in_threadpool(
            _update_job_row, job_id,
            status="failed", error=error,
            completed_at=_dt.datetime.now(_dt.timezone.utc),
        )
    except Exception as e:
        error = f"{type(e).__name__}: {e}"
        state.jobs[job_id]["status"] = "failed"
        state.jobs[job_id]["error"] = error
        logger.error(
            f"Multi-view job {job_id} failed: {e}", exc_info=True
        )
        import datetime as _dt
        await run_in_threadpool(
            _update_job_row, job_id,
            status="failed", error=error,
            completed_at=_dt.datetime.now(_dt.timezone.utc),
        )
