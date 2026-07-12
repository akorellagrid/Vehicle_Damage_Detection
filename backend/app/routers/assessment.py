"""
Assessment intake and job polling.

  POST /assess              — persist original image to DB, start ClaimAssessmentWorkflow
  GET  /job/{id}            — query Temporal for status / result
  GET  /job/{id}/iterations — per-tool-call iteration log for the UI

Job lifecycle (Temporal-backed)
────────────────────────────────
POST /assess → start_workflow(job_id) → Temporal persists state
GET  /job/id → handle.query(get_result) → WorkflowState

state.jobs is no longer the source of truth. All status comes from Temporal queries.
The TEMPORAL_ENABLED=false fallback runs the legacy asyncio.create_task path for
local development without Docker.
"""

import asyncio
import logging
import os
import uuid
from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool
from sqlalchemy.orm import Session as DBSession

from .. import state
from ..auth import optional_user
from ..core import config
from ..db import get_db, SessionLocal
from ..models import ClaimImage, AssessmentJob, FraudFlag, PlateOcrResult, User, Vehicle
from ..services.assessment import run_assessment_job

logger = logging.getLogger(__name__)
router = APIRouter(tags=["assessment"])


def _temporal_enabled() -> bool:
    return os.environ.get("TEMPORAL_ENABLED", "true").lower() not in ("false", "0", "no")


# ── POST /assess ──────────────────────────────────────────────────────────────

@router.post("/assess")
async def assess_damage(
    image: UploadFile = File(...),
    claim_id: str = Form(default=None),
    vehicle_id: str = Form(default=None),
    incident_description: str = Form(default=None),
    db: DBSession = Depends(get_db),
    user: User | None = Depends(optional_user),
):
    if image.content_type not in config.ALLOWED_IMAGE_TYPES:
        raise HTTPException(
            status_code=415,
            detail=(
                f"Unsupported file type: '{image.content_type}'. "
                f"Accepted: {', '.join(config.ALLOWED_IMAGE_TYPES)}"
            ),
        )

    image_bytes = await image.read()
    mime_type = image.content_type or "image/jpeg"
    suffix = Path(image.filename).suffix if image.filename else ".jpg"
    job_id = uuid.uuid4().hex

    # Persist original image to DB immediately — the activity reads it from here.
    # Done before the workflow starts so the activity never races against this write.
    def _save_original():
        db.add(ClaimImage(
            job_id=job_id,
            image_type="original",
            mime_type=mime_type,
            data=image_bytes,
        ))
        # Row created here so the job is visible on the admin dashboard the
        # instant it starts; the workflow's persistence activities update it
        # as the run progresses (finalize, HITL resolve/expire, or failure).
        db.add(AssessmentJob(
            job_id=job_id,
            user_id=user.id if user else None,
            claim_id=claim_id,
            vehicle_id=vehicle_id,
            status="processing",
        ))
        db.commit()

    await run_in_threadpool(_save_original)
    logger.info(f"Job {job_id}: original image saved ({len(image_bytes):,} bytes)")

    # ── Plate OCR check (best-effort, non-blocking) ────────────────────────────
    # Run automatically whenever a vehicle_id is linked to the assessment.
    # Compares the number plate detected in the uploaded image against the
    # registration number the user entered during vehicle registration.
    # Failures are logged but never block the assessment pipeline.
    if vehicle_id:
        asyncio.create_task(
            _run_plate_check(
                job_id=job_id,
                image_bytes=image_bytes,
                vehicle_id=vehicle_id,
                user_id=user.id if user else None,
            )
        )

    if _temporal_enabled():
        await _start_workflow(job_id, claim_id, vehicle_id, incident_description)
    else:
        # Fallback: legacy asyncio path (no Temporal needed). Persist the upload to a
        # PERMANENT path (not a temp file) — GEPA re-reads the original image later as
        # ground truth to score prompt candidates, so it must stay valid after the job.
        try:
            cfg = config.load_config()
        except FileNotFoundError as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc
        config.NEW_UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
        save_path = config.NEW_UPLOAD_DIR / f"{job_id}{suffix}"
        try:
            save_path.write_bytes(image_bytes)
        except Exception as exc:
            logger.error(f"Failed to save upload: {exc}")
            raise HTTPException(status_code=500, detail="Failed to prepare image for processing.")
        state.jobs[job_id] = {
            "status": "queued",
            "created_at": datetime.now(timezone.utc).isoformat(),
            # No "_tmp_path": the permanent upload is intentionally kept so GEPA can read
            # it later as ground truth. (force_human_review collection mode.)
        }
        asyncio.create_task(
            run_assessment_job(job_id, save_path, cfg, claim_id, vehicle_id,
                               incident_description=incident_description,
                               user_id=user.id if user else None)
        )
        logger.info(
            f"Job queued: {job_id} | original image saved to DB ({len(image_bytes):,} bytes)"
        )

    return {"job_id": job_id, "status": "processing"}


async def _run_plate_check(
    job_id: str,
    image_bytes: bytes,
    vehicle_id: str,
    user_id: str | None,
) -> None:
    """
    Background task: detect the number plate in the uploaded damage image and
    compare it to the registration plate the user entered at vehicle signup.

    Behaviour:
      • No plate detected in image  → silently skip (nothing written to DB)
      • Plate detected, no stored plate for vehicle → write NO_RC row
      • Plate detected, matches stored plate → write MATCH, log "number plate verified"
      • Plate detected, doesn't match → write MISMATCH, log "number plate not verified",
        create a FraudFlag (PLATE_MISMATCH) for admin review

    Runs in a threadpool — never blocks Temporal or the asyncio event loop.
    """
    def _sync_plate_check() -> None:
        from ..services.ocr_service import run_plate_ocr, verify_plate_against_text

        db = SessionLocal()
        try:
            # ── Run plate OCR ──────────────────────────────────────────────────
            plate_result = run_plate_ocr(image_bytes)
            detected     = plate_result.get("best_plate", "")

            if not detected:
                # No plate found in the image — silently skip
                logger.info("[PlateCheck] job=%s: no plate detected in image — skipping", job_id)
                return

            # ── Resolve the plate the user registered with ─────────────────────
            expected_plate = ""
            if user_id:
                vehicle = (
                    db.query(Vehicle)
                    .filter(Vehicle.user_id == user_id, Vehicle.client_id == vehicle_id)
                    .first()
                )
                if vehicle and vehicle.data:
                    expected_plate = str(vehicle.data.get("licenseplate", "") or "").strip()

            if not expected_plate:
                # Plate was detected in the image but the user never registered a plate
                logger.info(
                    "[PlateCheck] job=%s: plate detected (%s) but no registered plate for vehicle=%s",
                    job_id, detected, vehicle_id,
                )
                db.add(PlateOcrResult(
                    job_id             = job_id,
                    user_id            = user_id,
                    detections         = plate_result.get("detections", []),
                    best_plate         = detected,
                    best_confidence    = plate_result.get("best_confidence"),
                    valid_format       = plate_result.get("valid_format"),
                    cross_check_status = "NO_RC",
                    expected_plate     = None,
                ))
                db.commit()
                return

            # ── Compare detected vs registered ────────────────────────────────
            cross       = verify_plate_against_text(detected, expected_plate)
            status_code = cross["status"]   # MATCH | MISMATCH | SKIPPED

            db.add(PlateOcrResult(
                job_id             = job_id,
                user_id            = user_id,
                detections         = plate_result.get("detections", []),
                best_plate         = detected,
                best_confidence    = plate_result.get("best_confidence"),
                valid_format       = plate_result.get("valid_format"),
                cross_check_status = status_code,
                expected_plate     = expected_plate,
            ))

            if status_code == "MATCH":
                logger.info(
                    "[PlateCheck] job=%s: number plate VERIFIED — detected=%s expected=%s sim=%.3f",
                    job_id, detected, expected_plate, cross.get("similarity", 0),
                )

            elif status_code == "MISMATCH":
                # Flag the user for fraud
                db.add(FraudFlag(
                    user_id         = user_id,
                    rc_ocr_id       = None,
                    flag_type       = "PLATE_MISMATCH",
                    confidence      = plate_result.get("best_confidence") or 0.0,
                    mismatch_detail = {
                        "job_id":          job_id,
                        "detected_plate":  detected,
                        "expected_plate":  expected_plate,
                        "similarity":      cross.get("similarity", 0),
                    },
                ))
                logger.warning(
                    "[PlateCheck] job=%s: number plate NOT VERIFIED — detected=%s expected=%s "
                    "sim=%.3f — FRAUD FLAG raised for user=%s",
                    job_id, detected, expected_plate, cross.get("similarity", 0), user_id,
                )

            db.commit()

        except Exception as exc:
            logger.error("[PlateCheck] job=%s failed: %s", job_id, exc, exc_info=True)
            try:
                db.rollback()
            except Exception:
                pass
        finally:
            db.close()

    await run_in_threadpool(_sync_plate_check)


async def _start_workflow(
    job_id: str,
    claim_id: str | None,
    vehicle_id: str | None,
    incident_description: str | None = None,
) -> None:
    from temporalio.exceptions import WorkflowAlreadyStartedError
    from ..temporal.client import get_temporal_client
    from ..temporal.shared import AssessInput, TASK_QUEUE
    from ..temporal.workflows.claim_assessment import ClaimAssessmentWorkflow

    try:
        client = await get_temporal_client()
        await client.start_workflow(
            ClaimAssessmentWorkflow.run,
            AssessInput(job_id=job_id, claim_id=claim_id, vehicle_id=vehicle_id,
                        incident_description=incident_description),
            id=job_id,           # workflow_id == job_id → free dedup + idempotency
            task_queue=TASK_QUEUE,
        )
        logger.info(f"Job {job_id}: workflow started")
    except WorkflowAlreadyStartedError:
        logger.warning(f"Job {job_id}: workflow already running (duplicate POST ignored)")
    except Exception as exc:
        logger.error(f"Job {job_id}: Temporal start failed ({exc}) — falling back to asyncio")
        # Emergency fallback: we already have the image in the DB, but the
        # activity reads it from there. For the asyncio path we still need a file.
        # Log the failure and return — the job will show as "failed" on polling.
        state.jobs[job_id] = {
            "status": "failed",
            "error": f"Temporal unavailable: {exc}",
            "created_at": datetime.now(timezone.utc).isoformat(),
        }


# ── GET /job/{job_id} ─────────────────────────────────────────────────────────

@router.get("/job/{job_id}")
async def get_job_status(job_id: str):
    """
    Poll assessment job status.

    When Temporal is enabled: queries the workflow's get_result handler.
    Fallback (TEMPORAL_ENABLED=false): reads from state.jobs.
    """
    if not _temporal_enabled():
        # Legacy path.
        if job_id not in state.jobs:
            raise HTTPException(404, f"Job {job_id} not found")
        job = state.jobs[job_id]
        if job["status"] == "processing" and "started_at" in job:
            started = datetime.fromisoformat(job["started_at"])
            elapsed = (datetime.now(timezone.utc) - started).total_seconds()
            job["elapsed_s"] = round(elapsed)
        return {**job, "log_lines": state.job_log_lines.get(job_id, [])}

    # Temporal path. Both ClaimAssessmentWorkflow (single-image) and
    # MultiViewAssessmentWorkflow (2-4 photos) register a "get_result" query of
    # the same name/shape (WorkflowState) — query by string name so this code
    # doesn't need to know which workflow type a given job_id actually is.
    # result_type is required when querying by string: without it the SDK has
    # no type hint to deserialize against and hands back a raw dict instead of
    # a WorkflowState instance (AttributeError on wf_state.status below).
    from temporalio.service import RPCError
    from ..temporal.client import get_temporal_client
    from ..temporal.shared import WorkflowState

    # Check legacy state.jobs first (set by the fallback path or legacy asyncio,
    # or by a failure that happened before the workflow could even be started —
    # there's no workflow to query in that case, so querying Temporal below
    # would raise RPCError and incorrectly 404 a job that's actually "failed").
    if job_id in state.jobs:
        job = state.jobs[job_id]
        if job.get("status") in ("failed",):
            if job.get("status") == "processing" and "started_at" in job:
                started = datetime.fromisoformat(job["started_at"])
                elapsed = (datetime.now(timezone.utc) - started).total_seconds()
                job["elapsed_s"] = round(elapsed)
            return job

    try:
        client = await get_temporal_client()
        handle = client.get_workflow_handle(job_id)
        wf_state = await handle.query("get_result", result_type=WorkflowState)
    except RPCError:
        raise HTTPException(404, f"Job {job_id} not found")
    except Exception as exc:
        logger.warning(f"Temporal query failed for {job_id}: {exc}")
        raise HTTPException(404, f"Job {job_id} not found")

    status = wf_state.status

    if status == "processing":
        return {
            "status": "processing",
            "job_id": job_id,
            "log_lines": state.job_log_lines.get(job_id, []),
        }

    if status == "pending_review":
        # Single-image jobs create a state.sessions HITL entry (session_id ==
        # job_id) for the /session/{id} review UI, so their poller expects the
        # report nested under {session_id, report, status}. Multi-view jobs
        # never create that session (MultiViewDamageReport doesn't fit the
        # FinalDamageReport-typed SessionState schema) — session_id stays None,
        # so the multi-view poller (assessDamageMulti) gets the flat report
        # directly, exactly like the "complete" case below.
        if wf_state.session_id:
            return {
                "status": "complete",
                "result": {
                    "session_id": wf_state.session_id,
                    "report": wf_state.report,
                    "status": "pending_review",
                },
            }
        return {"status": "complete", "result": wf_state.report}

    if status == "complete":
        return {"status": "complete", "result": wf_state.report}

    if status == "failed":
        return {"status": "failed", "error": wf_state.error}

    # review_expired or unknown
    return {"status": status, "result": wf_state.report}


# ── GET /job/{job_id}/iterations ──────────────────────────────────────────────

@router.get("/job/{job_id}/iterations")
async def get_job_iterations(job_id: str):
    """Return the per-tool-call iteration log for the UI iteration-logs panel."""
    if not _temporal_enabled():
        report = state.get_completed_report(job_id)
        return {
            "iterations": report.get("iterations", []),
            "merged_detections": report.get("merged_detections", []),
            "approval_decision": report.get("approval_decision"),
        }

    from temporalio.service import RPCError
    from ..temporal.client import get_temporal_client
    from ..temporal.workflows.claim_assessment import ClaimAssessmentWorkflow

    try:
        client = await get_temporal_client()
        handle = client.get_workflow_handle(job_id)
        wf_state = await handle.query(ClaimAssessmentWorkflow.get_result)
        report = wf_state.report or {}
    except RPCError:
        raise HTTPException(404, f"Job {job_id} not found")

    return {
        "iterations": report.get("iterations", []),
        "merged_detections": report.get("merged_detections", []),
        "approval_decision": report.get("approval_decision"),
    }