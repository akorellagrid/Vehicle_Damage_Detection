"""
backend/app/routers/multi_view.py

Multi-view damage assessment endpoints.

  POST /assess/multi-view   — upload 2–4 view images, queue async pipeline job
  GET  /job/{id}            — reuse the existing polling endpoint from assessment.py

At least 2 of the 4 named view fields (front, left, right, rear) must be provided.
The job runs all views through the single-image orchestrator sequentially and then
merges the results via pipeline.multi_view.build_multi_view_report().
"""

import asyncio
import logging
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, File, Form, HTTPException, UploadFile

from .. import state
from ..core import config
from ..services.multi_view import run_multi_view_job

logger = logging.getLogger(__name__)
router = APIRouter(tags=["multi-view assessment"])

VALID_VIEWS = ("front", "left", "right", "rear")


@router.post("/assess/multi-view")
async def assess_multi_view(
    front: Optional[UploadFile] = File(None),
    left:  Optional[UploadFile] = File(None),
    right: Optional[UploadFile] = File(None),
    rear:  Optional[UploadFile] = File(None),
    claim_id: Optional[str] = Form(default=None),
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

    try:
        cfg = config.load_config()
    except FileNotFoundError as e:
        raise HTTPException(status_code=500, detail=str(e))

    job_id = uuid.uuid4().hex

    # Save all provided images to permanent paths.
    config.NEW_UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    view_paths: dict[str, Path] = {}
    for view_name, upload in provided.items():
        image_bytes = await upload.read()
        suffix = Path(upload.filename).suffix if upload.filename else ".jpg"
        save_path = config.NEW_UPLOAD_DIR / f"{job_id}_{view_name}{suffix}"
        try:
            save_path.write_bytes(image_bytes)
        except Exception as e:
            logger.error(f"Failed to save '{view_name}' view upload: {e}")
            raise HTTPException(
                status_code=500,
                detail=f"Failed to save image for view '{view_name}'."
            )
        view_paths[view_name] = save_path

    state.jobs[job_id] = {
        "status": "queued",
        "created_at": datetime.now(timezone.utc).isoformat(),
        "job_type": "multi_view",
        "views": list(view_paths.keys()),
    }

    asyncio.create_task(
        run_multi_view_job(job_id, view_paths, cfg, claim_id)
    )

    logger.info(
        f"Multi-view job queued: {job_id} | "
        f"views={list(view_paths.keys())} | claim_id={claim_id}"
    )
    return {
        "job_id": job_id,
        "status": "processing",
        "views_queued": list(view_paths.keys()),
    }
