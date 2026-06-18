"""
Admin panel API routes.

All routes are prefixed /admin and require a valid AdminSession bearer token
(except /admin/login and /admin/signup which issue tokens).

Endpoints:
  POST /admin/signup              — create admin account
  POST /admin/login               — login, get bearer token
  GET  /admin/jobs                — list all VLM jobs with correction status
  GET  /admin/jobs/{job_id}       — full job detail + extracted VLM reasoning
  GET  /admin/jobs/{job_id}/reasoning — structured VLM reasoning for the job
  GET  /admin/jobs/{job_id}/image/{image_type} — serve image from DB
  POST /admin/jobs/{job_id}/correct — save admin correction (5-type per detection)
  POST /admin/jobs/{job_id}/reasoning_comments — save admin comments on VLM reasoning
  GET  /admin/jobs/{job_id}/reasoning_comments — get existing reasoning comments
  GET  /admin/corrections         — list all saved corrections
  GET  /admin/corrections/export  — export corrections as JSONL for GEPA
  GET  /admin/reasoning_comments/export — export reasoning comments as JSONL
"""

import json
import logging
import re
from datetime import datetime, timezone
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel
from sqlalchemy.orm import Session as DBSession

from ..auth import hash_password, new_token, verify_password
from ..auth_admin import current_admin
from ..db import get_db
from ..models import AdminCorrection, AdminReasoningComment, AdminSession, AdminUsers, ClaimImage
from .. import state

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/admin", tags=["admin"])


# ── Pydantic schemas ───────────────────────────────────────────────────────────

class AdminSignupIn(BaseModel):
    name: str
    phone: str
    password: str


class AdminLoginIn(BaseModel):
    phone: str
    password: str


class AdminAuthOut(BaseModel):
    token: str
    name: str
    phone: str


class DetectionCorrection(BaseModel):
    """Correction for a single VLM detection."""
    detection_index: int
    correction_type: int  # 1=no_error 2=correct_cls_wrong_bbox 3=correct_bbox_wrong_cls 4=wrong_both 5=not_detected
    correction_label: str
    original: dict[str, Any] | None = None
    corrected_bbox: list[float] | None = None
    corrected_damage: str | None = None
    corrected_part: str | None = None
    corrected_severity: str | None = None


class AdminCorrectionIn(BaseModel):
    """Request body for POST /admin/jobs/{job_id}/correct."""
    corrections: list[DetectionCorrection]
    notes: str | None = None
    annotated_by: str | None = None


class ReasoningCommentIn(BaseModel):
    """One admin comment on a piece of VLM reasoning."""
    detection_index: Optional[int] = None   # None = overall job
    reasoning_layer: str = "overall"        # vlm_thought | tool_call | detection_description | overall
    vlm_reasoning_text: Optional[str] = None  # snapshot of the VLM text being commented on
    admin_comment: str
    reasoning_quality: Optional[str] = None  # correct | misleading | wrong | incomplete


class ReasoningCommentsIn(BaseModel):
    """Batch of reasoning comments for one job."""
    comments: list[ReasoningCommentIn]


# ── Auth routes (no token required) ───────────────────────────────────────────

@router.post("/signup", response_model=AdminAuthOut)
def admin_signup(body: AdminSignupIn, db: DBSession = Depends(get_db)):
    """Create a new admin account."""
    name = body.name.strip()
    phone = body.phone.strip()
    if not name:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Name is required.")
    if not phone:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Phone is required.")
    if len(body.password) < 4:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Password must be at least 4 characters.")
    if db.query(AdminUsers).filter(AdminUsers.phone == phone).first():
        raise HTTPException(status.HTTP_409_CONFLICT, "An admin account with this phone already exists.")
    admin = AdminUsers(name=name, phone=phone, password_hash=hash_password(body.password))
    db.add(admin)
    db.commit()
    db.refresh(admin)
    token = _issue_token(db, admin)
    return AdminAuthOut(token=token, name=admin.name, phone=admin.phone)


@router.post("/login", response_model=AdminAuthOut)
def admin_login(body: AdminLoginIn, db: DBSession = Depends(get_db)):
    """Login as admin, returns bearer token."""
    phone = body.phone.strip()
    admin = db.query(AdminUsers).filter(AdminUsers.phone == phone).first()
    if not admin:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "No admin account found with this phone number.")
    if not verify_password(body.password, admin.password_hash):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Incorrect password.")
    token = _issue_token(db, admin)
    return AdminAuthOut(token=token, name=admin.name, phone=admin.phone)


@router.post("/logout")
def admin_logout(db: DBSession = Depends(get_db), admin: AdminUsers = Depends(current_admin)):
    """Logout — delete all admin sessions."""
    db.query(AdminSession).filter(AdminSession.user_id == admin.id).delete()
    db.commit()
    return {"ok": True}


@router.get("/me")
def admin_me(admin: AdminUsers = Depends(current_admin)):
    return {"name": admin.name, "phone": admin.phone, "id": admin.id}


# ── Job listing ────────────────────────────────────────────────────────────────

@router.get("/jobs")
def list_jobs(
    uncorrected_only: bool = False,
    db: DBSession = Depends(get_db),
    admin: AdminUsers = Depends(current_admin),
):
    """
    List all VLM jobs from in-memory state.
    Returns summary rows including correction status from DB.
    """
    corrected_ids = {
        row.job_id for row in db.query(AdminCorrection.job_id).all()
    }

    rows = []
    for job_id, job in state.jobs.items():
        already_corrected = job_id in corrected_ids
        if uncorrected_only and already_corrected:
            continue

        result = job.get("result", {})
        report = result.get("report", result) if isinstance(result, dict) else {}

        rows.append({
            "job_id": job_id,
            "status": job.get("status"),
            "created_at": job.get("created_at"),
            "completed_at": job.get("completed_at"),
            "claim_id": report.get("claim_id") or result.get("claim_id"),
            "detection_count": len(report.get("detections_with_bbox", [])),
            "damage_count": len(report.get("damage_part_map", [])),
            "approval_decision": report.get("approval_decision"),
            "total_min": report.get("total_min"),
            "total_max": report.get("total_max"),
            "corrected": already_corrected,
            "session_id": result.get("session_id"),
        })

    rows.sort(key=lambda r: r.get("created_at") or "", reverse=True)
    return {"jobs": rows, "total": len(rows)}


@router.get("/jobs/{job_id}")
def get_job_detail(
    job_id: str,
    db: DBSession = Depends(get_db),
    admin: AdminUsers = Depends(current_admin),
):
    """Return full job detail including report, detections, image types, and reasoning."""
    if job_id not in state.jobs:
        raise HTTPException(status_code=404, detail="Job not found")

    job = dict(state.jobs[job_id])
    job.pop("_tmp_path", None)

    # List available image types in DB
    image_types = [
        row.image_type
        for row in db.query(ClaimImage.image_type).filter(ClaimImage.job_id == job_id).all()
    ]
    job["available_images"] = image_types

    # Existing correction
    correction = (
        db.query(AdminCorrection)
        .filter(AdminCorrection.job_id == job_id)
        .order_by(AdminCorrection.created_at.desc())
        .first()
    )
    job["existing_correction"] = correction.correction_data if correction else None

    # Extract structured VLM reasoning and attach it
    job["vlm_reasoning"] = _extract_vlm_reasoning(job)

    return job


# ── VLM Reasoning extraction ───────────────────────────────────────────────────

@router.get("/jobs/{job_id}/reasoning")
def get_job_reasoning(
    job_id: str,
    db: DBSession = Depends(get_db),
    admin: AdminUsers = Depends(current_admin),
):
    """
    Return structured VLM reasoning for a job:
    - Overall VLM thought process (from raw_vlm_response)
    - Per-iteration tool call reasoning (from iterations log)
    - Per-detection descriptions (from detections_with_bbox + vlm_detections)
    - Warnings from the pipeline
    """
    if job_id not in state.jobs:
        raise HTTPException(status_code=404, detail="Job not found")

    job = state.jobs[job_id]
    reasoning = _extract_vlm_reasoning(job)

    # Also load existing admin reasoning comments for this job
    existing_comments = (
        db.query(AdminReasoningComment)
        .filter(AdminReasoningComment.job_id == job_id)
        .order_by(AdminReasoningComment.created_at.asc())
        .all()
    )
    reasoning["admin_comments"] = [
        {
            "id": c.id,
            "detection_index": c.detection_index,
            "reasoning_layer": c.reasoning_layer,
            "vlm_reasoning_text": c.vlm_reasoning_text,
            "admin_comment": c.admin_comment,
            "reasoning_quality": c.reasoning_quality,
            "created_at": c.created_at.isoformat(),
        }
        for c in existing_comments
    ]

    return reasoning


def _extract_vlm_reasoning(job: dict) -> dict:
    """
    Parse and structure all VLM reasoning from a job dict.

    Sources:
    1. raw_vlm_response — final JSON turn from VLM (contains thought, uncertainty, actions)
    2. iterations       — per-tool-call log: {turn, tool, reason, summary, elapsed_s, ok}
    3. detections_with_bbox — each detection can have a description from run_damage_detection
    4. warnings         — pipeline warnings
    """
    result = job.get("result", {})
    if isinstance(result, dict):
        report = result.get("report", result)
    else:
        report = {}

    raw_vlm = report.get("raw_vlm_response") or result.get("raw_vlm_response") or ""
    iterations = report.get("iterations") or result.get("iterations") or []
    warnings = report.get("warnings") or result.get("warnings") or []
    detections = report.get("detections_with_bbox") or result.get("detections_with_bbox") or []

    # Parse VLM final thought from raw_vlm_response JSON
    final_thought = ""
    final_uncertainty = []
    final_actions_summary = []
    if raw_vlm:
        try:
            # Strip <think> blocks if present
            clean = re.sub(r"<think>.*?</think>", "", raw_vlm, flags=re.DOTALL).strip()
            # Extract JSON
            parsed = json.loads(clean)
            final_thought = parsed.get("thought", "")
            final_uncertainty = parsed.get("uncertainty", [])
            actions = parsed.get("actions", [])
            for a in actions:
                name = a.get("name", "")
                args = a.get("arguments", {})
                if name == "Terminate":
                    items = args.get("damage_items", [])
                    final_actions_summary.append({
                        "action": "Terminate",
                        "damage_count": len(items),
                        "summary": f"VLM terminated with {len(items)} damage item(s)",
                    })
                else:
                    final_actions_summary.append({
                        "action": name,
                        "summary": str(args)[:200],
                    })
        except Exception:
            # raw_vlm might not be valid JSON — return raw text stripped of think blocks
            clean = re.sub(r"<think>.*?</think>", "", raw_vlm, flags=re.DOTALL).strip()
            final_thought = clean[:2000] if clean else ""

    # Build per-detection reasoning (description comes from the VLM detection pass)
    detection_reasoning = []
    for i, det in enumerate(detections):
        if isinstance(det, dict):
            desc = det.get("description", "")
        else:
            desc = getattr(det, "description", "")
        detection_reasoning.append({
            "detection_index": i,
            "part": det.get("part") if isinstance(det, dict) else getattr(det, "part", ""),
            "damage": det.get("damage") if isinstance(det, dict) else getattr(det, "damage", ""),
            "severity": det.get("severity") if isinstance(det, dict) else getattr(det, "severity", ""),
            "confidence": det.get("confidence") if isinstance(det, dict) else getattr(det, "confidence", 0.0),
            "description": desc,  # VLM's textual description for this detection
            "needs_review": det.get("needs_review") if isinstance(det, dict) else getattr(det, "needs_review", False),
        })

    return {
        "final_thought": final_thought,
        "final_uncertainty": final_uncertainty,
        "final_actions_summary": final_actions_summary,
        "tool_call_iterations": iterations,  # [{turn, tool, reason, summary, elapsed_s, ok}, ...]
        "detection_reasoning": detection_reasoning,
        "warnings": warnings,
        "raw_vlm_response_snippet": raw_vlm[:500] if raw_vlm else None,
    }


# ── Image serving ──────────────────────────────────────────────────────────────

@router.get("/jobs/{job_id}/image/{image_type}")
def get_job_image(
    job_id: str,
    image_type: str,
    db: DBSession = Depends(get_db),
    admin: AdminUsers = Depends(current_admin),
):
    """Serve an image for a job by type: original | annotated | masked | merged."""
    valid_types = ("original", "annotated", "masked", "merged")
    if image_type not in valid_types:
        raise HTTPException(status_code=400, detail=f"image_type must be one of {valid_types}")

    fallback_chain = [image_type, "annotated", "original"]
    for t in fallback_chain:
        img = (
            db.query(ClaimImage)
            .filter(ClaimImage.job_id == job_id, ClaimImage.image_type == t)
            .first()
        )
        if img:
            return Response(
                content=img.data,
                media_type=img.mime_type or "image/jpeg",
                headers={"X-Image-Type": t, "Cache-Control": "private, max-age=3600"},
            )

    raise HTTPException(status_code=404, detail=f"No images found for job {job_id}")


# ── Correction submission ──────────────────────────────────────────────────────

CORRECTION_LABELS = {
    1: "no_error",
    2: "correct_classification_wrong_bbox",
    3: "correct_bbox_wrong_classification",
    4: "wrong_bbox_wrong_classification",
    5: "not_detected",
}


@router.post("/jobs/{job_id}/correct")
def save_admin_correction(
    job_id: str,
    body: AdminCorrectionIn,
    db: DBSession = Depends(get_db),
    admin: AdminUsers = Depends(current_admin),
):
    """Save admin correction for a VLM job. Each detection gets one of 5 correction types."""
    if job_id not in state.jobs:
        raise HTTPException(status_code=404, detail="Job not found")

    job = state.jobs[job_id]
    result = job.get("result", {})
    report = result.get("report", result) if isinstance(result, dict) else {}

    enriched = []
    for c in body.corrections:
        if c.correction_type not in CORRECTION_LABELS:
            raise HTTPException(
                status_code=400,
                detail=f"Invalid correction_type {c.correction_type}. Must be 1–5.",
            )
        enriched.append({
            **c.model_dump(),
            "correction_label": CORRECTION_LABELS[c.correction_type],
        })

    correction_record = {
        "job_id": job_id,
        "admin_id": admin.id,
        "admin_name": admin.name,
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "claim_id": report.get("claim_id"),
        "approval_decision": report.get("approval_decision"),
        "corrections": enriched,
        "notes": body.notes,
        "annotated_by": body.annotated_by or admin.name,
        "summary": {
            "total_detections": len(body.corrections),
            "no_error": sum(1 for c in body.corrections if c.correction_type == 1),
            "wrong_bbox_only": sum(1 for c in body.corrections if c.correction_type == 2),
            "wrong_cls_only": sum(1 for c in body.corrections if c.correction_type == 3),
            "wrong_both": sum(1 for c in body.corrections if c.correction_type == 4),
            "not_detected": sum(1 for c in body.corrections if c.correction_type == 5),
        },
    }

    db.query(AdminCorrection).filter(
        AdminCorrection.job_id == job_id,
        AdminCorrection.admin_id == admin.id,
    ).delete()

    db.add(AdminCorrection(
        job_id=job_id,
        admin_id=admin.id,
        claim_id=report.get("claim_id"),
        correction_data=correction_record,
    ))
    db.commit()

    logger.info(f"Admin correction saved: job={job_id} admin={admin.name} detections={len(body.corrections)}")
    return {"status": "saved", "job_id": job_id, "summary": correction_record["summary"]}


# ── Reasoning comment endpoints ────────────────────────────────────────────────

@router.post("/jobs/{job_id}/reasoning_comments")
def save_reasoning_comments(
    job_id: str,
    body: ReasoningCommentsIn,
    db: DBSession = Depends(get_db),
    admin: AdminUsers = Depends(current_admin),
):
    """
    Save admin comments on VLM reasoning for a job.
    Each comment annotates a specific piece of VLM reasoning:
    - overall job thought
    - a specific tool call iteration
    - a specific detection's description
    Existing comments for this admin+job are replaced (upsert by job+admin).
    """
    if job_id not in state.jobs:
        raise HTTPException(status_code=404, detail="Job not found")

    if not body.comments:
        raise HTTPException(status_code=400, detail="No comments provided.")

    # Delete existing comments for this admin+job (allow re-commenting)
    db.query(AdminReasoningComment).filter(
        AdminReasoningComment.job_id == job_id,
        AdminReasoningComment.admin_id == admin.id,
    ).delete()

    for c in body.comments:
        if not c.admin_comment.strip():
            continue  # skip blank comments
        db.add(AdminReasoningComment(
            job_id=job_id,
            admin_id=admin.id,
            detection_index=c.detection_index,
            reasoning_layer=c.reasoning_layer,
            vlm_reasoning_text=c.vlm_reasoning_text,
            admin_comment=c.admin_comment.strip(),
            reasoning_quality=c.reasoning_quality,
        ))

    db.commit()
    logger.info(f"Reasoning comments saved: job={job_id} admin={admin.name} count={len(body.comments)}")
    return {"status": "saved", "job_id": job_id, "comment_count": len(body.comments)}


@router.get("/jobs/{job_id}/reasoning_comments")
def get_reasoning_comments(
    job_id: str,
    db: DBSession = Depends(get_db),
    admin: AdminUsers = Depends(current_admin),
):
    """Get all admin reasoning comments for a job."""
    rows = (
        db.query(AdminReasoningComment)
        .filter(AdminReasoningComment.job_id == job_id)
        .order_by(AdminReasoningComment.created_at.asc())
        .all()
    )
    return {
        "job_id": job_id,
        "comments": [
            {
                "id": r.id,
                "detection_index": r.detection_index,
                "reasoning_layer": r.reasoning_layer,
                "vlm_reasoning_text": r.vlm_reasoning_text,
                "admin_comment": r.admin_comment,
                "reasoning_quality": r.reasoning_quality,
                "created_at": r.created_at.isoformat(),
            }
            for r in rows
        ],
        "total": len(rows),
    }


# ── Corrections listing / export ───────────────────────────────────────────────

@router.get("/corrections")
def list_corrections(
    db: DBSession = Depends(get_db),
    admin: AdminUsers = Depends(current_admin),
):
    """List all saved admin corrections."""
    rows = db.query(AdminCorrection).order_by(AdminCorrection.created_at.desc()).all()
    return {
        "corrections": [
            {
                "id": r.id,
                "job_id": r.job_id,
                "admin_id": r.admin_id,
                "claim_id": r.claim_id,
                "created_at": r.created_at.isoformat(),
                "summary": r.correction_data.get("summary"),
            }
            for r in rows
        ],
        "total": len(rows),
    }


@router.get("/corrections/export")
def export_corrections(
    db: DBSession = Depends(get_db),
    admin: AdminUsers = Depends(current_admin),
):
    """Export all corrections as JSONL (for GEPA training pipeline)."""
    rows = db.query(AdminCorrection).order_by(AdminCorrection.created_at.asc()).all()
    lines = [json.dumps(r.correction_data, ensure_ascii=False) for r in rows]
    content = "\n".join(lines)
    return Response(
        content=content,
        media_type="application/x-ndjson",
        headers={"Content-Disposition": 'attachment; filename="admin_corrections.jsonl"'},
    )


@router.get("/reasoning_comments/export")
def export_reasoning_comments(
    db: DBSession = Depends(get_db),
    admin: AdminUsers = Depends(current_admin),
):
    """Export all reasoning comments as JSONL (for GEPA training pipeline)."""
    rows = db.query(AdminReasoningComment).order_by(AdminReasoningComment.created_at.asc()).all()
    lines = [
        json.dumps({
            "id": r.id,
            "job_id": r.job_id,
            "admin_id": r.admin_id,
            "detection_index": r.detection_index,
            "reasoning_layer": r.reasoning_layer,
            "vlm_reasoning_text": r.vlm_reasoning_text,
            "admin_comment": r.admin_comment,
            "reasoning_quality": r.reasoning_quality,
            "created_at": r.created_at.isoformat(),
        }, ensure_ascii=False)
        for r in rows
    ]
    content = "\n".join(lines)
    return Response(
        content=content,
        media_type="application/x-ndjson",
        headers={"Content-Disposition": 'attachment; filename="admin_reasoning_comments.jsonl"'},
    )


# ── Helper ─────────────────────────────────────────────────────────────────────

def _issue_token(db: DBSession, admin: AdminUsers) -> str:
    token = new_token()
    db.add(AdminSession(token=token, user_id=admin.id))
    db.commit()
    return token
