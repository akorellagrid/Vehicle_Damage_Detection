"""
backend/app/routers/multi_view.py

Multi-view damage assessment endpoints.

  POST /assess/multi-view   — upload 2–4 view images, queue pipeline job
  GET  /job/{id}            — reuse the existing polling endpoint from assessment.py

At least 2 of the 4 named view fields (front, left, right, rear) must be provided.
When Temporal is enabled (default): starts MultiViewAssessmentWorkflow, which runs
each view through the single-image orchestrator as its own durable activity, then
merges the results via pipeline.multi_view.build_multi_view_report() — same durable
HITL escalation ladder as the single-image path. TEMPORAL_ENABLED=false falls back
to the legacy plain-asyncio path (services/multi_view.run_multi_view_job).
"""

import asyncio
import logging
import os
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool
from sqlalchemy.orm import Session as DBSession

from .. import state
from ..auth import optional_user
from ..core import config
from ..db import get_db
from ..models import AssessmentJob, ClaimImage, User
from ..services.multi_view import run_multi_view_job

logger = logging.getLogger(__name__)
router = APIRouter(tags=["multi-view assessment"])

VALID_VIEWS = ("front", "left", "right", "rear")


def _temporal_enabled() -> bool:
    return os.environ.get("TEMPORAL_ENABLED", "true").lower() not in ("false", "0", "no")


@router.post("/assess/multi-view")
async def assess_multi_view(
    front: Optional[UploadFile] = File(None),
    left:  Optional[UploadFile] = File(None),
    right: Optional[UploadFile] = File(None),
    rear:  Optional[UploadFile] = File(None),
    claim_id: Optional[str] = Form(default=None),
    incident_description: Optional[str] = Form(default=None),
    vehicle_id: Optional[str] = Form(default=None),
    db: DBSession = Depends(get_db),
    user: User | None = Depends(optional_user),
):
    """
    Accept 2–4 vehicle view images and queue a multi-view damage assessment job.
    Poll GET /job/{job_id} for the result (returns a MultiViewDamageReport).

    - At least 2 views must be provided.
    - View names correspond to which side of the vehicle is photographed.
    - Images must be JPEG, PNG, or WebP.
    """
    uploads = {
        "front": front,
        "left":  left,
        "right": right,
        "rear":  rear,
    }
    # Drop views that were not uploaded.
    provided = {k: v for k, v in uploads.items() if v is not None}

    if len(provided) < 2:
        raise HTTPException(
            status_code=422,
            detail="At least 2 view images are required (front, left, right, or rear).",
        )

    for view_name, upload in provided.items():
        if upload.content_type not in config.ALLOWED_IMAGE_TYPES:
            raise HTTPException(
                status_code=415,
                detail=(
                    f"Unsupported file type for '{view_name}' view: "
                    f"'{upload.content_type}'. "
                    f"Accepted: {', '.join(config.ALLOWED_IMAGE_TYPES)}"
                ),
            )

    job_id = uuid.uuid4().hex

    image_bytes_by_view: dict[str, bytes] = {
        view_name: await upload.read() for view_name, upload in provided.items()
    }

    # Persist every view's image to claim_images immediately (namespaced
    # "original__{view}") — mirrors the single-image path's _save_original.
    # The Temporal activity (get_view_images_activity) reads images by job_id
    # from the DB, never by filesystem path, so this is the only image
    # persistence the Temporal path needs.
    def _save_originals_and_job_row():
        for view_name, data in image_bytes_by_view.items():
            db.add(ClaimImage(
                job_id=job_id,
                image_type=f"original__{view_name}",
                mime_type="image/jpeg",
                data=data,
            ))
        db.add(AssessmentJob(
            job_id=job_id,
            claim_id=claim_id,
            vehicle_id=vehicle_id,
            status="processing",
            user_id=user.id if user else None,
        ))
        db.commit()

    await run_in_threadpool(_save_originals_and_job_row)

    state.jobs[job_id] = {
        "status": "queued",
        "created_at": datetime.now(timezone.utc).isoformat(),
        "job_type": "multi_view",
        "views": list(image_bytes_by_view.keys()),
    }

    if _temporal_enabled():
        await _start_multi_view_workflow(job_id, claim_id, incident_description, vehicle_id)
    else:
        # Legacy plain-asyncio fallback (TEMPORAL_ENABLED=false) still needs
        # filesystem paths — services/multi_view.run_multi_view_job predates
        # the Temporal path and was never converted to read from the DB.
        try:
            cfg = config.load_config()
        except FileNotFoundError as e:
            raise HTTPException(status_code=500, detail=str(e))
        config.NEW_UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
        view_paths: dict[str, Path] = {}
        for view_name, data in image_bytes_by_view.items():
            save_path = config.NEW_UPLOAD_DIR / f"{job_id}_{view_name}.jpg"
            save_path.write_bytes(data)
            view_paths[view_name] = save_path
        asyncio.create_task(run_multi_view_job(
            job_id, view_paths, cfg, claim_id,
            incident_description=incident_description, vehicle_id=vehicle_id))

    logger.info(
        f"Multi-view job queued: {job_id} | "
        f"views={list(image_bytes_by_view.keys())} | claim_id={claim_id}"
    )
    return {
        "job_id": job_id,
        "status": "processing",
        "views_queued": list(image_bytes_by_view.keys()),
    }


async def _start_multi_view_workflow(
    job_id: str,
    claim_id: Optional[str],
    incident_description: Optional[str] = None,
    vehicle_id: Optional[str] = None,
) -> None:
    from temporalio.exceptions import WorkflowAlreadyStartedError
    from ..temporal.client import get_temporal_client
    from ..temporal.shared import MultiViewAssessInput, TASK_QUEUE
    from ..temporal.workflows.multi_view_assessment import MultiViewAssessmentWorkflow

    try:
        client = await get_temporal_client()
        await client.start_workflow(
            MultiViewAssessmentWorkflow.run,
            MultiViewAssessInput(job_id=job_id, claim_id=claim_id, vehicle_id=vehicle_id,
                                 incident_description=incident_description),
            id=job_id,          # workflow_id == job_id → free dedup + idempotency
            task_queue=TASK_QUEUE,
        )
        logger.info(f"Multi-view job {job_id}: workflow started")
    except WorkflowAlreadyStartedError:
        logger.warning(f"Multi-view job {job_id}: workflow already running (duplicate POST ignored)")
    except Exception as exc:
        logger.error(f"Multi-view job {job_id}: Temporal start failed ({exc})")
        state.jobs[job_id] = {
            "status": "failed",
            "error": f"Temporal unavailable: {exc}",
            "created_at": datetime.now(timezone.utc).isoformat(),
        }
