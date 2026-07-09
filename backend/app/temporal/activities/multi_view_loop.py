"""
Multi-view activities — one activity per uploaded view (front/left/right/rear).

Each view's ENTIRE VLM tool-calling pass (reasoning, zoom_region, run_damage_detection,
etc.) runs inside ONE activity by calling pipeline.orchestrator.run() directly — unlike
ClaimAssessmentWorkflow, which exposes every tool call as its own activity. Each view
already runs an independent multi-iteration orchestrator pass with its own iteration
budget, so one Temporal activity (one timeline bar) per view is the right granularity;
exploding every tool call across every view into its own activity would multiply the
workflow history for no operational benefit.

Activity graph per job
───────────────────────
  get_view_images            ← read every original__{view} row from DB → temp files
  run_view × n_views          ← one full orchestrator.run() per view
  finalize_multi_view_report  ← pipeline.multi_view.build_multi_view_report()
  persist_view_images         ← per-view annotated/masked/merged → DB (namespaced)
  persist_multi_view_report   ← AssessmentJob row (admin dashboard source of truth)
"""

from __future__ import annotations

import logging
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from temporalio import activity

from ..shared import AssessResult

logger = logging.getLogger(__name__)


# ── Activity 1: load every uploaded view image from DB ────────────────────────

@activity.defn(name="get_view_images")
def get_view_images_activity(job_id: str) -> dict[str, str]:
    """
    Read every view image for this job from claim_images (namespaced
    "original__{view}", e.g. "original__front") → temp files. Falls back to
    the bare "original" type (as view "front") for jobs that never got
    namespaced rows, so a single legacy image still processes as 1 view.
    """
    from backend.app.db import SessionLocal
    from backend.app.models import ClaimImage

    db = SessionLocal()
    try:
        rows = (
            db.query(ClaimImage)
            .filter(ClaimImage.job_id == job_id, ClaimImage.image_type.like("original__%"))
            .all()
        )
        if rows:
            named_rows = [(r.image_type.split("__", 1)[1], r) for r in rows]
        else:
            row = (
                db.query(ClaimImage)
                .filter(ClaimImage.job_id == job_id, ClaimImage.image_type == "original")
                .first()
            )
            named_rows = [("front", row)] if row else []

        if not named_rows:
            raise FileNotFoundError(f"No view images found for job {job_id}")

        tmp_dir = Path(tempfile.gettempdir())
        view_paths: dict[str, str] = {}
        for view_name, row in named_rows:
            path = tmp_dir / f"vda_{job_id}_{view_name}.jpg"
            path.write_bytes(bytes(row.data))
            view_paths[view_name] = str(path)
    finally:
        db.close()

    logger.info(f"Job {job_id}: {len(view_paths)} view image(s) loaded — {list(view_paths.keys())}")
    return view_paths


def _refetch_view_image(job_id: str, view_name: str, fallback_path: str) -> str:
    """
    Re-read this view's original bytes from claim_images and rewrite the temp
    file — used when run_view_activity finds get_view_images_activity's temp
    file already gone. Mirrors get_view_images_activity's own row lookup
    (namespaced "original__{view}", falling back to the bare legacy "original"
    row for view "front").
    """
    from backend.app.db import SessionLocal
    from backend.app.models import ClaimImage

    db = SessionLocal()
    try:
        row = (
            db.query(ClaimImage)
            .filter(ClaimImage.job_id == job_id, ClaimImage.image_type == f"original__{view_name}")
            .first()
        )
        if not row and view_name == "front":
            row = (
                db.query(ClaimImage)
                .filter(ClaimImage.job_id == job_id, ClaimImage.image_type == "original")
                .first()
            )
        if not row:
            raise FileNotFoundError(
                f"Job {job_id}: view '{view_name}' has no temp file and no claim_images row to recover it from."
            )
        path = Path(fallback_path)
        path.write_bytes(bytes(row.data))
        return str(path)
    finally:
        db.close()


# ── Activity 2: full orchestrator pass for one view ───────────────────────────

@activity.defn(name="run_view")
def run_view_activity(
    job_id: str, view_name: str, image_path: str, claim_id: str | None,
) -> dict[str, Any]:
    """One complete single-image pipeline run (VLM loop + tool calls + SAM2) for one view."""
    from backend.app.core import config as app_config
    from pipeline.orchestrator import run as orchestrator_run

    cfg = app_config.load_config()

    # Surface per-image tool progress in the Temporal UI. PiAgent invokes this on
    # every tool dispatch (run_damage_detection / zoom_region / detect_part), and
    # we forward a snapshot to activity.heartbeat() — visible under the running
    # activity's "Pending Activities → Last Heartbeat Details" in the Temporal UI,
    # so you can see which tool each view is currently on.
    #
    # run_view is a SYNC activity, so this callback runs in the activity's own
    # worker thread and activity.heartbeat() already has the activity context — no
    # async loop or spawned thread is needed (a spawned thread would NOT inherit
    # the heartbeat context and would silently no-op). It's best-effort: a
    # heartbeat failure is swallowed and never affects the analysis result.
    _tool_calls = {"n": 0}

    def _on_tool_call(tool: str, iteration: int, elapsed_s: float, summary: str, ok: bool) -> None:
        _tool_calls["n"] += 1
        try:
            activity.heartbeat({
                "view": view_name,
                "tool": tool,
                "iteration": iteration,
                "tool_calls": _tool_calls["n"],
                "elapsed_s": round(elapsed_s, 2),
                "ok": ok,
                "summary": (summary or "")[:200],
            })
        except Exception:
            pass

    def _log_cb(msg: str) -> None:
        from backend.app import state
        state.push_log(job_id, f"[{view_name}] {msg}")

    # get_view_images_activity and this activity can, in principle, land on
    # different worker processes (or the same process's temp dir can get swept
    # between the two) — the temp file is a local-disk handoff, not a durable
    # one. The original bytes are always safely in claim_images (persisted
    # before the workflow even started), so self-heal from there rather than
    # letting one missing file kill the whole view.
    if not Path(image_path).exists():
        logger.warning(
            f"Job {job_id}: view '{view_name}' temp file missing at {image_path} — "
            "re-fetching original bytes from claim_images."
        )
        image_path = _refetch_view_image(job_id, view_name, image_path)

    report = orchestrator_run(
        image_path,
        cfg,
        {"claim_id": claim_id} if claim_id else None,
        progress_callback=_on_tool_call,
        log_cb=_log_cb,
    )
    logger.info(
        f"Job {job_id}: view '{view_name}' done — "
        f"{len(report.get('damage_part_map', []))} damage item(s)"
    )

    # The input temp file (written by get_view_images_activity) is no longer
    # needed — the "original__{view}" row was already persisted to claim_images
    # before the workflow started (by the upload router or the admin re-run
    # endpoint), so persist_view_images_activity's later re-save attempt is a
    # harmless no-op against a missing path, not a data-loss risk.
    try:
        Path(image_path).unlink(missing_ok=True)
    except OSError:
        pass
    return report


# ── Activity 3: merge all per-view reports ────────────────────────────────────

@activity.defn(name="finalize_multi_view_report")
def finalize_multi_view_report_activity(
    job_id: str,
    per_view_reports: dict[str, dict],
    total_inference_s: float,
    claim_id: str | None,
    incident_description: str | None = None,
) -> dict[str, Any]:
    from backend.app.core import config as app_config
    from pipeline.multi_view import build_multi_view_report

    cfg = app_config.load_config()
    multi_report = build_multi_view_report(
        per_view_reports=per_view_reports,
        total_inference_s=total_inference_s,
        config=cfg,
        claim_id=claim_id,
        incident_description=incident_description,
    )
    logger.info(
        f"Job {job_id}: multi-view merge complete — "
        f"{len(multi_report.unified_damage_map)} unique item(s), "
        f"approval={multi_report.approval_decision}"
    )
    return multi_report.model_dump()


# ── Activity 4: persist per-view images (idempotent) ──────────────────────────

@activity.defn(name="persist_view_images")
def persist_view_images_activity(
    job_id: str,
    view_image_paths: dict[str, str],
    per_view_reports: dict[str, dict],
) -> None:
    """
    Namespaced per-view image persistence ("{type}__{view}") so the admin
    dashboard can show/correct every uploaded photo individually. The primary
    (first) view is ALSO saved under the bare canonical types for backward
    compatibility with code that has no per-view concept. Idempotent: skips
    types already saved, so a retried activity is safe.
    """
    from backend.app.db import SessionLocal
    from backend.app.models import ClaimImage

    primary_view = next(iter(view_image_paths))
    db = SessionLocal()
    try:
        saved: list[str] = []
        for view_name, img_path in view_image_paths.items():
            report = per_view_reports.get(view_name, {})
            slots = [
                ("original", img_path),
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
                namespaced_types = (
                    [img_type, f"{img_type}__{view_name}"]
                    if view_name == primary_view
                    else [f"{img_type}__{view_name}"]
                )
                for namespaced_type in namespaced_types:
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
            logger.info(f"Job {job_id}: view images persisted — {saved}")
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


# ── Activity 5: persist the AssessmentJob row ─────────────────────────────────

@activity.defn(name="persist_multi_view_report")
def persist_multi_view_report_activity(job_id: str, result: AssessResult) -> None:
    """
    Upsert the AssessmentJob row — admin dashboard's source of truth. status is
    "pending_review" when escalated (resolved by update_job_status_activity once
    HITL resolves/expires), else "complete" — mirrors persist_report_activity
    (single-image).

    Runs BEFORE the workflow's ESCALATE_TO_HUMAN branch / 24h HITL wait loop
    (see multi_view_assessment.py) — so the analysis-complete email fires
    immediately once the AI pipeline itself finishes, regardless of approval
    outcome, and is entirely independent of the 24h timer.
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
                damage_part_map=report.get("unified_damage_map", []),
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
        f"Job {job_id}: multi-view report finalised — approval={result.approval_decision} "
        f"total_min={report.get('total_min')} total_max={report.get('total_max')} INR"
    )

    # Send analysis-complete notification right now — never gated on approval
    # status or the HITL timer (non-fatal if SendGrid isn't configured or the
    # account has no email — send_analysis_complete_email_for_user handles
    # both, never raises).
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

        # Browser push (Firebase) — self-gated, mirrors persistence.py's
        # single-image path. See the comment there.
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
