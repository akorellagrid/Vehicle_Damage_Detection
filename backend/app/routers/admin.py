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
  POST /admin/jobs/{job_id}/rerun  — re-run the pipeline seeded with saved corrections
  POST /admin/jobs/{job_id}/reasoning_comments — save admin comments on VLM reasoning
  GET  /admin/jobs/{job_id}/reasoning_comments — get existing reasoning comments
  GET  /admin/corrections         — list all saved corrections
  GET  /admin/corrections/export  — export corrections as JSONL for GEPA
  GET  /admin/reasoning_comments/export — export reasoning comments as JSONL
"""

import json
import logging
import re
import uuid
from datetime import datetime, timezone
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel
from sqlalchemy.orm import Session as DBSession

from sqlalchemy import func

from ..auth import hash_password, new_token, verify_password
from ..auth_admin import current_admin
from ..db import get_db
from ..models import (
    AdminCorrection, AdminDismissedNotification, AdminReasoningComment,
    AdminSession, AdminUsers, AssessmentJob, Claim, ClaimImage, User, Vehicle,
)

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
    # Multi-view jobs only: which uploaded photo this detection belongs to
    # (e.g. "front"/"left"/"right"/"rear") — each view's detections are indexed
    # independently, so (view, detection_index) is the real key, not index alone.
    view: str | None = None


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
    List all inspection pipeline jobs from the assessment_jobs table.
    Returns summary rows including correction status from DB.
    """
    corrected_ids = {
        row.job_id for row in db.query(AdminCorrection.job_id).all()
    }

    jobs = db.query(AssessmentJob).order_by(AssessmentJob.created_at.desc()).all()

    rows = []
    for job in jobs:
        already_corrected = job.job_id in corrected_ids
        if uncorrected_only and already_corrected:
            continue

        report = job.report or {}

        rows.append({
            "job_id": job.job_id,
            "status": job.status,
            "created_at": job.created_at.isoformat() if job.created_at else None,
            "completed_at": job.completed_at.isoformat() if job.completed_at else None,
            "claim_id": job.claim_id,
            "parent_job_id": job.parent_job_id,
            "detection_count": len(report.get("detections_with_bbox", [])),
            "damage_count": len(report.get("damage_part_map", [])),
            "approval_decision": job.approval_decision,
            "total_min": job.total_min,
            "total_max": job.total_max,
            "corrected": already_corrected,
            "session_id": job.session_id,
        })

    return {"jobs": rows, "total": len(rows)}


@router.get("/jobs/{job_id}")
def get_job_detail(
    job_id: str,
    db: DBSession = Depends(get_db),
    admin: AdminUsers = Depends(current_admin),
):
    """Return full job detail including report, detections, image types, and reasoning."""
    job_row = db.get(AssessmentJob, job_id)
    if job_row is None:
        raise HTTPException(status_code=404, detail="Job not found")

    # List available image types in DB
    image_types = [
        row.image_type
        for row in db.query(ClaimImage.image_type).filter(ClaimImage.job_id == job_id).all()
    ]

    # Existing correction
    correction = (
        db.query(AdminCorrection)
        .filter(AdminCorrection.job_id == job_id)
        .order_by(AdminCorrection.created_at.desc())
        .first()
    )

    report = job_row.report or {}
    # No job_type column exists on AssessmentJob (multi-view jobs share the same
    # table/report column as single-image ones) — detect by report shape instead
    # of adding a migration. unified_damage_map/per_view_detections only exist
    # on a MultiViewDamageReport (pipeline/multi_view.py::build_multi_view_report).
    is_multi_view = "unified_damage_map" in report

    job = {
        "job_id": job_row.job_id,
        "status": job_row.status,
        "claim_id": job_row.claim_id,
        "vehicle_id": job_row.vehicle_id,
        "parent_job_id": job_row.parent_job_id,
        "approval_decision": job_row.approval_decision,
        "total_min": job_row.total_min,
        "total_max": job_row.total_max,
        "report": job_row.report,
        "session_id": job_row.session_id,
        "error": job_row.error,
        "created_at": job_row.created_at.isoformat() if job_row.created_at else None,
        "completed_at": job_row.completed_at.isoformat() if job_row.completed_at else None,
        "available_images": image_types,
        "existing_correction": correction.correction_data if correction else None,
        "is_multi_view": is_multi_view,
        "views_processed": report.get("views_processed") if is_multi_view else None,
    }

    # Extract structured VLM reasoning and attach it
    job["vlm_reasoning"] = _extract_vlm_reasoning(job)

    return job


@router.get("/jobs/{job_id}/similar")
def get_similar_claims(
    job_id: str,
    db: DBSession = Depends(get_db),
    admin: AdminUsers = Depends(current_admin),
):
    """
    Comparable past claims (pgvector cosine similarity over damage/vehicle/cost
    summary embeddings) — adjuster-facing precedent lookup, not a decision
    input. Returns [] (not an error) if this job isn't indexed yet — either
    it predates this feature, or indexing failed best-effort at persist time
    (Ollama down, embedding model not pulled, etc.) — see pipeline/claim_vectors.py.
    """
    from ..core.config import load_config
    from pipeline.claim_vectors import find_similar_claims

    if db.get(AssessmentJob, job_id) is None:
        raise HTTPException(status_code=404, detail="Job not found")

    top_k = load_config().get("embeddings", {}).get("top_k", 5)
    return {"similar": find_similar_claims(db, job_id=job_id, top_k=top_k)}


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
    job_row = db.get(AssessmentJob, job_id)
    if job_row is None:
        raise HTTPException(status_code=404, detail="Job not found")

    reasoning = _extract_vlm_reasoning({"report": job_row.report})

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
    report = job.get("report") or {}

    raw_vlm = report.get("raw_vlm_response") or ""
    iterations = report.get("iterations") or []
    warnings = report.get("warnings") or []
    detections = report.get("detections_with_bbox") or []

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
    """
    Serve an image for a job by type: original | annotated | masked | merged.
    Multi-view jobs persist images per-view under namespaced types
    "{type}__{view}" (e.g. "original__front") — accept those too, falling back
    within the same view rather than a different one.
    """
    valid_types = ("original", "annotated", "masked", "merged")
    base_type, _, view = image_type.partition("__")
    if base_type not in valid_types:
        raise HTTPException(status_code=400, detail=f"image_type must be one of {valid_types} (optionally suffixed with \"__<view>\")")

    fallback_chain = (
        [image_type, f"annotated__{view}", f"original__{view}"]
        if view
        else [image_type, "annotated", "original"]
    )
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
    job_row = db.get(AssessmentJob, job_id)
    if job_row is None:
        raise HTTPException(status_code=404, detail="Job not found")

    report = job_row.report or {}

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
        "claim_id": job_row.claim_id,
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
        claim_id=job_row.claim_id,
        correction_data=correction_record,
    ))
    db.commit()

    logger.info(f"Admin correction saved: job={job_id} admin={admin.name} detections={len(body.corrections)}")

    # Admin correction on an escalated job is the human review — resolve the
    # workflow's durable HITL wait so it closes instead of sitting in pending_review.
    if job_row.status == "pending_review":
        from ..temporal.client import signal_human_review
        signal_human_review(job_id, "HUMAN_APPROVED")

    return {"status": "saved", "job_id": job_id, "summary": correction_record["summary"]}


# ── Re-run pipeline with corrections ────────────────────────────────────────────

def _apply_corrections_for_sync(
    raw_dets: list[dict],
    correction_data: dict,
) -> list[dict]:
    """
    Apply saved admin corrections to the raw AI detection list and return the
    final corrected list that should be pushed to the user dashboard.

    Type 1  → keep detection as-is
    Type 2  → replace bbox only; keep original damage/part/severity; keep original cost
    Type 3  → keep bbox; replace damage/part/severity; re-lookup cost
    Type 4  with null corrected_bbox → DELETED (skip)
    Type 4  with non-null corrected_bbox → replace both bbox AND class; re-lookup cost
    Type 5  (negative detection_index) → human-added detection; re-lookup cost
    """
    from models.vlm_reasoning.cost_db import lookup_cost as _lc

    corrections = correction_data.get("corrections", [])
    # Positive indices map to AI detections; negative are human-added.
    ai_corr: dict[int, dict] = {
        c["detection_index"]: c
        for c in corrections
        if isinstance(c.get("detection_index"), int) and c["detection_index"] >= 0
    }

    out: list[dict] = []
    for det in raw_dets:
        idx = det.get("index", 0)
        c   = ai_corr.get(idx)

        if c is None:
            # No admin correction recorded → keep as-is
            out.append(det)
            continue

        ct = c.get("correction_type", 1)

        if ct == 1:
            out.append(det)

        elif ct == 4 and not c.get("corrected_bbox"):
            # Explicitly deleted by the admin — omit from the user view
            pass

        else:
            # Types 2, 3, 4-with-correction: apply whatever was overridden
            nd = dict(det)
            if c.get("corrected_bbox"):
                nd["bbox"] = c["corrected_bbox"]
            if c.get("corrected_damage"):
                nd["damage"] = c["corrected_damage"]
            if c.get("corrected_part"):
                nd["part"] = c["corrected_part"]
            if c.get("corrected_severity"):
                nd["severity"] = c["corrected_severity"]
            # Re-price whenever the damage/part label changed
            if ct in (3, 4):
                nd["cost_min"], nd["cost_max"] = _lc(nd["damage"], nd["part"])
            # Tag as an admin assessment (altered detection).
            nd["source"]       = "admin"
            nd["admin_edited"] = True
            nd["edit_kind"]    = "altered"
            out.append(nd)

    # Human-added detections (type 5 with negative index)
    for c in corrections:
        if isinstance(c.get("detection_index"), int) and c["detection_index"] < 0 and c.get("correction_type") == 5:
            damage   = c.get("corrected_damage")   or "dent"
            part     = c.get("corrected_part")      or "front_bumper"
            severity = c.get("corrected_severity")  or "moderate"
            cmin, cmax = _lc(damage, part)
            out.append({
                "index":      len(out) + 1,
                "bbox":       c.get("corrected_bbox") or [0, 0, 100, 100],
                "damage":     damage,
                "part":       part,
                "severity":   severity,
                "confidence": 1.0,
                "source":     "admin",
                "admin_edited": True,
                "edit_kind":  "added",
                "cost_min":   cmin,
                "cost_max":   cmax,
                "needs_review": False,
            })

    return out


def _apply_corrections_for_sync_multi(
    per_view_dets: dict[str, list[dict]],
    correction_data: dict,
) -> dict[str, list[dict]]:
    """
    Multi-view equivalent of _apply_corrections_for_sync. Each view's detection
    list is indexed independently (a "front" detection #1 and a "left" detection
    #1 are unrelated), so corrections are split by their `view` tag before being
    applied — reuses the single-view logic per view rather than duplicating it.
    """
    corrections = correction_data.get("corrections", [])
    out: dict[str, list[dict]] = {}
    for view_name, dets in per_view_dets.items():
        view_corrections = [c for c in corrections if c.get("view") == view_name]
        out[view_name] = _apply_corrections_for_sync(dets, {"corrections": view_corrections})
    return out


def _pretty_part(s: str) -> str:
    return " ".join(w.capitalize() for w in str(s).replace("_", " ").split())


def _partmap_from_dets(dets: list[dict]) -> list[dict]:
    """
    Group corrected detections by part → assess_part (parts/labour/paint breakdown +
    repair/replace decision + hours-forward cost) — the SAME pricing as the pipeline.
    Pushes the part-level cost back onto each detection so per-box cost and the claim
    total agree, and carries the admin-assessment tag (added / altered) for the part.
    """
    from collections import OrderedDict
    from pipeline.repair_replace import assess_part

    by_part: "OrderedDict[str, list]" = OrderedDict()
    for d in dets:
        by_part.setdefault(str(d.get("part", "")), []).append(d)

    out: list[dict] = []
    for part, items in by_part.items():
        dmgs = [{"damage_type": i.get("damage", ""), "severity": i.get("severity", "moderate")} for i in items]
        pa = assess_part(part, dmgs)
        for i in items:
            i["cost_min"], i["cost_max"] = pa["cost_min"], pa["cost_max"]
        out.append({
            "part":            part,
            "damage":          " + ".join(pa["damage_types"]) or "damage",
            "severity":        pa["severity"],
            "damages":         pa["damage_types"],
            "cost_min":        pa["cost_min"],
            "cost_max":        pa["cost_max"],
            "decision":        pa["decision"],
            "decision_reason": pa["reason"],
            "breakdown":       pa["breakdown"],
            "admin_edited":    any(i.get("admin_edited") for i in items),
            "edit_kind":       ("added" if items and all(i.get("edit_kind") == "added" for i in items)
                                else "altered" if any(i.get("admin_edited") for i in items) else ""),
        })
    return out


def _findings_from_map(raw_map: list[dict], conf_by_part: dict) -> list[dict]:
    """
    Build ClaimFinding dicts from a part-level map, carrying the breakdown,
    repair/replace decision, REAL per-part detection confidence (not a hardcoded 85),
    and the admin-assessment tag so the UI can badge admin-edited findings.
    """
    return [
        {
            "area":           _pretty_part(e.get("part", "")),
            "damage":         f"{str(e.get('severity','moderate')).capitalize()} {str(e.get('damage','')).replace('_',' ')}",
            "severity":       str(e.get("severity", "moderate")).capitalize(),
            "confidence":     round(float(conf_by_part.get(str(e.get("part", "")), 0.0)) * 100),
            "costMin":        e.get("cost_min", 0),
            "costMax":        e.get("cost_max", 0),
            "decision":       e.get("decision", ""),
            "decisionReason": e.get("decision_reason", ""),
            "breakdown":      e.get("breakdown"),
            "adminEdited":    bool(e.get("admin_edited", False)),
            "editKind":       e.get("edit_kind", ""),
        }
        for e in raw_map
    ]


def _resolve_corrected_items(correction_data: dict) -> list[dict]:
    """
    Flatten a saved AdminCorrection record into a list of confirmed detections
    ({bbox, damage_type, part, severity}) to seed the VLM re-run with.

    Correction types:
      T1 — confirmed as-is → include original
      T2 — bbox edited     → include with new bbox
      T3 — class edited    → include with new class
      T4 — deleted         → SKIP (no corrected_bbox) OR keep with moved bbox
      T5 — human-added     → include from corrected fields
    """
    items = []
    for c in correction_data.get("corrections", []):
        ctype = c.get("correction_type")
        # T4 deletion (no replacement bbox) → admin removed this detection; don't seed it
        if ctype == 4 and not c.get("corrected_bbox"):
            continue

        original = c.get("original") or {}
        bbox = c.get("corrected_bbox") or original.get("bbox")
        damage = c.get("corrected_damage") or original.get("damage")
        part = c.get("corrected_part") or original.get("part")
        severity = c.get("corrected_severity") or original.get("severity")
        if not bbox or not damage or not part:
            continue
        items.append({
            "bbox": [float(v) for v in bbox],
            "damage_type": damage,
            "part": part,
            "severity": severity or "moderate",
        })
    return items


async def _rerun_multi_view(
    job_id: str,
    parent: AssessmentJob,
    db: DBSession,
    admin: AdminUsers,
) -> dict:
    """
    Multi-view re-run: starts a new MultiViewAssessmentWorkflow with ALL
    originally-uploaded view images copied to the new job_id, not just the
    primary one — re-running only the primary view would silently discard the
    other 1-3 views. The workflow's get_view_images activity reads images by
    job_id from claim_images, so this only needs a DB-to-DB copy, no filesystem
    I/O. Correction-seeding is not supported here (orchestrator.run() has no
    seed-items hook); this is a fresh AI pass over every view.
    """
    from .. import state
    from ..temporal.shared import MultiViewAssessInput, TASK_QUEUE
    from ..temporal.workflows.multi_view_assessment import MultiViewAssessmentWorkflow

    report = parent.report or {}
    views_processed = report.get("views_processed") or list((report.get("per_view_detections") or {}).keys())
    if not views_processed:
        raise HTTPException(status_code=400, detail="No views recorded for this multi-view job.")

    new_job_id = uuid.uuid4().hex
    copied_views: list[str] = []

    for i, view_name in enumerate(views_processed):
        img = (
            db.query(ClaimImage)
            .filter(ClaimImage.job_id == job_id, ClaimImage.image_type == f"original__{view_name}")
            .first()
        )
        if img is None and i == 0:
            # Primary view is also saved under the bare "original" type.
            img = (
                db.query(ClaimImage)
                .filter(ClaimImage.job_id == job_id, ClaimImage.image_type == "original")
                .first()
            )
        if img is None:
            continue
        db.add(ClaimImage(
            job_id=new_job_id,
            image_type=f"original__{view_name}",
            mime_type=img.mime_type,
            data=img.data,
        ))
        copied_views.append(view_name)

    if len(copied_views) < 2:
        raise HTTPException(
            status_code=400,
            detail=f"Only {len(copied_views)} of {len(views_processed)} view image(s) could be retrieved — need at least 2 to re-run.",
        )

    db.add(AssessmentJob(
        job_id=new_job_id,
        claim_id=parent.claim_id,
        vehicle_id=parent.vehicle_id,
        parent_job_id=job_id,
        status="processing",
    ))
    db.commit()

    state.jobs[new_job_id] = {
        "status": "queued",
        "created_at": datetime.now(timezone.utc).isoformat(),
        "job_type": "multi_view",
        "views": copied_views,
    }

    from temporalio.exceptions import WorkflowAlreadyStartedError
    from ..temporal.client import get_temporal_client

    try:
        client = await get_temporal_client()
        await client.start_workflow(
            MultiViewAssessmentWorkflow.run,
            MultiViewAssessInput(job_id=new_job_id, claim_id=parent.claim_id),
            id=new_job_id,
            task_queue=TASK_QUEUE,
        )
    except WorkflowAlreadyStartedError:
        logger.warning(f"Re-run workflow already started for {new_job_id}")
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Failed to start re-run workflow: {exc}")

    logger.info(
        f"Admin multi-view re-run started: parent={job_id} new_job={new_job_id} "
        f"views={copied_views} admin={admin.name}"
    )
    return {"new_job_id": new_job_id, "status": "processing", "parent_job_id": job_id}


@router.post("/jobs/{job_id}/rerun")
async def rerun_with_corrections(
    job_id: str,
    db: DBSession = Depends(get_db),
    admin: AdminUsers = Depends(current_admin),
):
    """
    Start a NEW pipeline run seeded with this job's saved admin corrections.
    The VLM treats the corrected detections as reviewer-confirmed ground
    truth — it may still call tools to verify and can adjust/add/drop items
    before finalizing (anti-hallucination contract preserved).

    Creates a new job_id linked via parent_job_id; the original job's report
    is left untouched so both the pre- and post-correction runs stay visible.
    """
    parent = db.get(AssessmentJob, job_id)
    if parent is None:
        raise HTTPException(status_code=404, detail="Job not found")

    correction = (
        db.query(AdminCorrection)
        .filter(AdminCorrection.job_id == job_id)
        .order_by(AdminCorrection.created_at.desc())
        .first()
    )
    if correction is None:
        raise HTTPException(
            status_code=400,
            detail="No saved corrections for this job — save corrections first.",
        )

    is_multi_view = "unified_damage_map" in (parent.report or {})
    if is_multi_view:
        return await _rerun_multi_view(job_id, parent, db, admin)

    seed_items = _resolve_corrected_items(correction.correction_data)

    original_image = (
        db.query(ClaimImage)
        .filter(ClaimImage.job_id == job_id, ClaimImage.image_type == "original")
        .first()
    )
    if original_image is None:
        raise HTTPException(status_code=404, detail="Original image not found for this job.")

    new_job_id = uuid.uuid4().hex
    db.add(ClaimImage(
        job_id=new_job_id,
        image_type="original",
        mime_type=original_image.mime_type,
        data=original_image.data,
    ))
    db.add(AssessmentJob(
        job_id=new_job_id,
        claim_id=parent.claim_id,
        vehicle_id=parent.vehicle_id,
        parent_job_id=job_id,
        status="processing",
    ))
    db.commit()

    from temporalio.exceptions import WorkflowAlreadyStartedError
    from ..temporal.client import get_temporal_client
    from ..temporal.shared import AssessInput, TASK_QUEUE
    from ..temporal.workflows.claim_assessment import ClaimAssessmentWorkflow

    try:
        client = await get_temporal_client()
        await client.start_workflow(
            ClaimAssessmentWorkflow.run,
            AssessInput(
                job_id=new_job_id,
                claim_id=parent.claim_id,
                vehicle_id=parent.vehicle_id,
                corrections=seed_items,
            ),
            id=new_job_id,
            task_queue=TASK_QUEUE,
        )
    except WorkflowAlreadyStartedError:
        logger.warning(f"Re-run workflow already started for {new_job_id}")
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Failed to start re-run workflow: {exc}")

    logger.info(
        f"Admin re-run started: parent={job_id} new_job={new_job_id} "
        f"seed_items={len(seed_items)} admin={admin.name}"
    )
    return {"new_job_id": new_job_id, "status": "processing", "parent_job_id": job_id}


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
    if db.get(AssessmentJob, job_id) is None:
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


class DecisionOverrideIn(BaseModel):
    decision: str           # ADMIN_APPROVED or ADMIN_REJECTED
    notes: str | None = None


@router.patch("/jobs/{job_id}/decision")
def override_decision(
    job_id: str,
    body: DecisionOverrideIn,
    db: DBSession = Depends(get_db),
    admin: AdminUsers = Depends(current_admin),
):
    """
    Admin manually overrides the AI's approval decision for a job.
    Accepted values: ADMIN_APPROVED, ADMIN_REJECTED.
    Updates the job row, the embedded report, and the linked claim so the
    user dashboard reflects the decision immediately without a re-run.
    """
    ALLOWED = {"ADMIN_APPROVED", "ADMIN_REJECTED", "AUTO_APPROVED", "ESCALATE_TO_HUMAN"}
    if body.decision not in ALLOWED:
        raise HTTPException(status_code=400, detail=f"Invalid decision. Must be one of: {', '.join(ALLOWED)}")

    job = db.get(AssessmentJob, job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found")

    was_pending = job.status == "pending_review"
    job.approval_decision = body.decision

    # A terminal admin decision resolves the review here and now. Make it
    # authoritative in the DB instead of depending on the Temporal workflow to
    # flip the status: old escalations whose workflow was terminated/purged
    # would otherwise stay stuck in pending_review forever even after approval.
    # The workflow (if still alive) is still signalled below and will no-op on
    # an already-terminal job.
    if was_pending and body.decision != "ESCALATE_TO_HUMAN":
        job.status = "complete"
        job.completed_at = datetime.now(timezone.utc)

    if job.report:
        patched = dict(job.report)
        patched["approval_decision"] = body.decision
        job.report = patched

    if job.claim_id:
        claim = db.query(Claim).filter(Claim.client_id == job.claim_id).first()
        if claim:
            approved_decisions = {"AUTO_APPROVED", "ADMIN_APPROVED"}
            status = "auto-approved" if body.decision in approved_decisions else "pending-review"
            existing = dict(claim.data or {})
            existing.update({
                "approval": body.decision,
                "status": status,
                "humanRevised": True,
                "adminRevisionAt": datetime.now(timezone.utc).isoformat(),
                "adminDecision": body.decision,
                "adminNotes": body.notes,
                "reviewedBy": admin.name,
            })
            claim.data = existing

    db.commit()
    logger.info(f"Decision override: job={job_id} decision={body.decision} admin={admin.name}")

    # A terminal override on an escalated job is the human review — resolve the
    # workflow's durable HITL wait so it closes instead of sitting in pending_review.
    if was_pending and body.decision != "ESCALATE_TO_HUMAN":
        from ..temporal.client import signal_human_review
        signal_human_review(job_id, body.decision)

    return {"status": "updated", "decision": body.decision, "job_id": job_id}


class SyncClaimBody(BaseModel):
    user_id: Optional[str] = None   # admin override when auto-resolution fails


@router.post("/jobs/{job_id}/sync-claim")
def sync_claim_from_job(
    job_id: str,
    body: SyncClaimBody = SyncClaimBody(),
    db: DBSession = Depends(get_db),
    admin: AdminUsers = Depends(current_admin),
):
    """
    Upsert the linked user claim from this job's report so the user dashboard
    reflects the latest detections and cost after admin review.

    Resolution order for finding/creating the claim:
      1. Exact match: claims.client_id == job.claim_id
      2. VehicleId match: claims.data->>'vehicleId' == job.vehicle_id (JSONB)
      3. Not found → CREATE the claim (user resolved via vehicles table)
         Thumbnail is built from claim_images using PIL (downscaled JPEG).
      body.user_id overrides auto-resolution when the job has no vehicle/user.
    """
    import base64
    import io as _io

    job = db.get(AssessmentJob, job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found")
    if not job.report:
        raise HTTPException(status_code=400, detail="Job has no completed report yet — wait for the pipeline to finish.")

    report    = job.report
    now_iso   = datetime.now(timezone.utc).isoformat()
    is_multi_view = "unified_damage_map" in report

    # ── build transformed report fields ─────────────────────────────────────

    def pretty(s: str) -> str:
        return " ".join(w.capitalize() for w in s.replace("_", " ").split())

    def make_thumbnail(image_type: str, max_w: int = 800) -> tuple[str, int, int]:
        """Downscaled JPEG data URL + natural size for a ClaimImage row, or ("",0,0) if missing."""
        rec = db.query(ClaimImage).filter(ClaimImage.job_id == job_id, ClaimImage.image_type == image_type).first()
        if not rec:
            return "", 0, 0
        try:
            from PIL import Image as _PIL_Image
            pil = _PIL_Image.open(_io.BytesIO(rec.data))
            w, h = pil.size
            if w > max_w:
                ratio = max_w / w
                pil = pil.resize((max_w, int(h * ratio)), _PIL_Image.LANCZOS)
            buf = _io.BytesIO()
            pil.convert("RGB").save(buf, format="JPEG", quality=78)
            return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode(), w, h
        except Exception as exc:
            logger.warning(f"Thumbnail creation failed ({exc}); storing raw base64")
            return f"data:{rec.mime_type};base64," + base64.b64encode(rec.data).decode(), 0, 0

    correction_rec = (
        db.query(AdminCorrection)
        .filter(AdminCorrection.job_id == job_id)
        .order_by(AdminCorrection.created_at.desc())
        .first()
    )

    views_patch: dict[str, Any] = {}

    if is_multi_view:
        # ── Multi-view: corrections are per-view (own index space each), so
        # apply them per view, then flatten into a unified findings list. ────
        per_view_dets: dict[str, list[dict]] = {
            v: list(dets) for v, dets in (report.get("per_view_detections") or {}).items()
        }
        corrected = bool(correction_rec and correction_rec.correction_data)
        if corrected:
            per_view_dets = _apply_corrections_for_sync_multi(per_view_dets, correction_rec.correction_data)

        raw_dets = [d for dets in per_view_dets.values() for d in dets]
        # Rebuild the part-level map via assess_part (breakdown + repair/replace decision)
        # when corrected; otherwise keep the pipeline's unified_damage_map (already costed).
        raw_map = _partmap_from_dets(raw_dets) if corrected else (report.get("unified_damage_map") or [])

        # Per-part max detection confidence (replaces the old hardcoded 85).
        conf_by_part: dict[str, float] = {}
        for d in raw_dets:
            p = str(d.get("part", ""))
            conf_by_part[p] = max(conf_by_part.get(p, 0.0), float(d.get("confidence", 0.0) or 0.0))

        views_processed = list(per_view_dets.keys()) or (report.get("views_processed") or [])
        views_list = []
        for view_name in views_processed:
            thumb, w, h = make_thumbnail(f"original__{view_name}")
            views_list.append({
                "name": view_name,
                "thumbnail": thumb,
                "imgW": w,
                "imgH": h,
                "detections": [
                    {
                        "index":      d.get("index", i),
                        "bbox":       d.get("bbox", [0, 0, 100, 100]),
                        "damage":     d.get("damage", ""),
                        "part":       d.get("part", ""),
                        "severity":   d.get("severity", ""),
                        "confidence": d.get("confidence", 0),
                        "source":     d.get("source", "vlm"),
                        "adminEdited": bool(d.get("admin_edited", False)),
                        "editKind":   d.get("edit_kind", ""),
                    }
                    for i, d in enumerate(per_view_dets.get(view_name, []))
                ],
            })

        detections = views_list[0]["detections"] if views_list else []
        findings = _findings_from_map(raw_map, conf_by_part)
        views_patch = {
            "views": views_list,
            "viewsProcessed": views_processed,
            "impactZones": [
                {"epicenter": z.get("epicenter", ""), "connectedDamage": z.get("connected_damage", []), "zoneSeverity": z.get("zone_severity", "")}
                for z in (report.get("impact_zones") or [])
            ],
            "contradictions": [
                {"part": c.get("part", ""), "reason": c.get("reason", "")}
                for c in (report.get("contradictions") or [])
            ],
            "corroborationMap": report.get("corroboration_map") or {},
            "warnings": report.get("warnings") or [],
        }
    else:
        raw_dets = list(report.get("detections_with_bbox") or [])
        raw_map  = report.get("damage_part_map") or []

        # ── Apply saved admin corrections (deleted bboxes removed, class edits
        #    applied, human-drawn boxes added). Rebuild the part-level map via
        #    assess_part so the synced claim keeps its breakdown + repair/replace
        #    decision (a bare cost copy dropped those, blanking the breakdown table). ──
        if correction_rec and correction_rec.correction_data:
            raw_dets = _apply_corrections_for_sync(raw_dets, correction_rec.correction_data)
            raw_map = _partmap_from_dets(raw_dets)

        # Per-part max detection confidence — replaces the old hardcoded 85.
        conf_by_part: dict[str, float] = {}
        for d in raw_dets:
            p = str(d.get("part", ""))
            conf_by_part[p] = max(conf_by_part.get(p, 0.0), float(d.get("confidence", 0.0) or 0.0))

        detections = [
            {
                "index":      d.get("index", i),
                "bbox":       d.get("bbox", [0, 0, 100, 100]),
                "damage":     d.get("damage", ""),
                "part":       d.get("part", ""),
                "severity":   d.get("severity", ""),
                "confidence": d.get("confidence", 0),
                "source":     d.get("source", "vlm"),
                "adminEdited": bool(d.get("admin_edited", False)),
                "editKind":   d.get("edit_kind", ""),
            }
            for i, d in enumerate(raw_dets)
        ]
        findings = _findings_from_map(raw_map, conf_by_part)

    # Prefer the live approval_decision on the job row (may have been overridden
    # by /decision); fall back to the value embedded in the report JSON.
    approval = job.approval_decision or report.get("approval_decision", "")
    approved_set = {"AUTO_APPROVED", "ADMIN_APPROVED"}
    claim_status = "auto-approved" if approval in approved_set else "pending-review"

    # Totals come from the PART-LEVEL map (one cost per part) — summing per-detection
    # would double-count a part that carries multiple boxes.
    corrected_total_min = sum(e.get("cost_min", 0) for e in raw_map)
    corrected_total_max = sum(e.get("cost_max", 0) for e in raw_map)

    report_patch = {
        "detections":     detections,
        **views_patch,
        "findings":       findings,
        "totalMin":       corrected_total_min or report.get("total_min", 0),
        "totalMax":       corrected_total_max or report.get("total_max", 0),
        "approval":       approval,
        "status":         claim_status,
        "humanRevised":   True,
        "adminRevisionAt": now_iso,
        "revisionJobId":  job_id,
        "reviewedBy":     admin.name,
    }

    # ── locate existing claim ────────────────────────────────────────────────

    claim   : Claim | None = None
    user_id : str  | None = None

    # 1. Exact client_id match — only update the claim this job is directly linked to.
    #    Intentionally NOT doing a vehicleId JSONB match: a vehicle can have multiple
    #    claims over time and we must never overwrite an older claim's thumbnail/data
    #    with a different job's results.
    if job.claim_id:
        claim = db.query(Claim).filter(Claim.client_id == job.claim_id).first()
        if claim:
            user_id = claim.user_id

    # 2. resolve user from vehicles table (needed when creating a new claim row)
    if user_id is None and job.vehicle_id:
        veh = db.query(Vehicle).filter(Vehicle.client_id == job.vehicle_id).first()
        if veh:
            user_id = veh.user_id

    # 3. fall back to the user_id stored directly on the job
    if user_id is None and job.user_id:
        user_id = job.user_id

    # 4. admin-supplied override (when job was submitted without user/vehicle context)
    if user_id is None and body.user_id:
        exists = db.get(User, body.user_id)
        if exists:
            user_id = body.user_id

    if user_id is None:
        raise HTTPException(
            status_code=400,
            detail=(
                f"Cannot determine the claim owner. "
                f"Vehicle '{job.vehicle_id}' not found in the database. "
                "Ask the user to open the app once so their vehicle is registered."
            ),
        )

    # ── update existing claim ────────────────────────────────────────────────

    if claim is not None:
        merged = dict(claim.data or {})
        merged.update(report_patch)
        claim.data = merged
        db.commit()
        logger.info(f"Synced job {job_id} → existing claim {claim.client_id} (user {user_id}) by {admin.name}")
        return {
            "status":            "synced",
            "claim_id":          claim.client_id,
            "detections_synced": len(detections),
            "findings_synced":   len(findings),
            "action":            "updated",
        }

    # ── create new claim from job data ───────────────────────────────────────

    # thumbnail: encode original image from claim_images with PIL (the primary
    # view's image, for multi-view jobs — saved under the bare "original" type
    # too, see _persist_all_view_images).
    thumbnail, img_w, img_h = make_thumbnail("original")

    # vehicle label
    veh_obj = db.query(Vehicle).filter(Vehicle.client_id == job.vehicle_id).first()
    if veh_obj:
        vd = veh_obj.data or {}
        vehicle_label = f"{vd.get('year','')} {vd.get('make','')} {vd.get('model','')}".strip() or "Unknown Vehicle"
    else:
        vehicle_label = "Unknown Vehicle"

    client_id = job.claim_id or f"CLM-{uuid.uuid4().hex[:4].upper()}"

    new_claim_data: dict = {
        "id":         client_id,
        "createdAt":  (job.created_at.isoformat() if job.created_at else now_iso),
        "vehicle":    vehicle_label,
        "vehicleId":  job.vehicle_id or "",
        "thumbnail":  thumbnail,
        "imgW":       img_w,
        "imgH":       img_h,
        **report_patch,
    }

    # guard against duplicate key on a race condition
    existing_row = db.query(Claim).filter(
        Claim.client_id == client_id, Claim.user_id == user_id
    ).first()

    if existing_row:
        merged2 = dict(existing_row.data or {})
        merged2.update(report_patch)
        existing_row.data = merged2
        db.commit()
        action = "updated"
    else:
        db.add(Claim(client_id=client_id, user_id=user_id, data=new_claim_data))
        db.commit()
        action = "created"

    logger.info(f"Sync {action} claim {client_id} for user {user_id} from job {job_id} by {admin.name}")
    return {
        "status":            action,
        "claim_id":          client_id,
        "detections_synced": len(detections),
        "findings_synced":   len(findings),
        "action":            action,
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
                # Full saved record — includes the per-detection `corrections`
                # list (with correction_type + original) that the admin analytics
                # page needs. Fall back to row columns if the payload is sparse.
                **(r.correction_data or {}),
                "id": r.id,
                "job_id": r.job_id,
                "admin_id": r.admin_id,
                "claim_id": r.claim_id,
                "created_at": r.created_at.isoformat(),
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


# ── System-wide stats ─────────────────────────────────────────────────────────

@router.get("/stats")
def get_admin_stats(
    db: DBSession = Depends(get_db),
    admin: AdminUsers = Depends(current_admin),
):
    """Return aggregate system stats for the admin overview dashboard."""
    from datetime import timedelta

    total_users   = db.query(User).count()
    active_users  = db.query(func.count(func.distinct(Claim.user_id))).scalar() or 0
    total_claims  = db.query(Claim).count()

    job_counts_raw = db.query(AssessmentJob.status, func.count()).group_by(AssessmentJob.status).all()
    job_counts = dict(job_counts_raw)
    total_jobs = sum(job_counts.values())
    complete_jobs = job_counts.get("complete", 0)

    approval_raw = (
        db.query(AssessmentJob.approval_decision, func.count())
        .filter(AssessmentJob.approval_decision.isnot(None))
        .group_by(AssessmentJob.approval_decision)
        .all()
    )
    approval_counts = dict(approval_raw)
    auto_approved = approval_counts.get("AUTO_APPROVED", 0)
    escalated = approval_counts.get("ESCALATE_TO_HUMAN", 0)
    approval_total = auto_approved + escalated

    total_corrections = db.query(AdminCorrection).count()
    corrected_ids = {r.job_id for r in db.query(AdminCorrection.job_id).distinct().all()}
    correction_coverage = round(len(corrected_ids) / complete_jobs * 100, 1) if complete_jobs else 0

    cost_rows = (
        db.query(AssessmentJob.total_min, AssessmentJob.total_max)
        .filter(AssessmentJob.status == "complete", AssessmentJob.total_min.isnot(None))
        .all()
    )
    total_cost_min = sum(r.total_min for r in cost_rows if r.total_min)
    total_cost_max = sum(r.total_max for r in cost_rows if r.total_max)
    avg_cost_min = round(total_cost_min / len(cost_rows)) if cost_rows else 0
    avg_cost_max = round(total_cost_max / len(cost_rows)) if cost_rows else 0

    now = datetime.now(timezone.utc)
    week_ago = now - timedelta(days=7)
    two_weeks_ago = now - timedelta(days=14)
    jobs_this_week = db.query(AssessmentJob).filter(AssessmentJob.created_at >= week_ago).count()
    jobs_last_week = db.query(AssessmentJob).filter(
        AssessmentJob.created_at >= two_weeks_ago,
        AssessmentJob.created_at < week_ago,
    ).count()

    # Escalations awaiting review for more than the 72h SLA. Surfaced as an
    # alert in the admin UI so they can still be found and approved (they are
    # NOT auto-expired).
    overdue_jobs = db.query(AssessmentJob).filter(
        AssessmentJob.status == "pending_review",
        AssessmentJob.created_at < now - timedelta(hours=72),
    ).count()

    total_reasoning_comments = db.query(AdminReasoningComment).count()

    # Correction type breakdown across all corrections
    type_breakdown = {"no_error": 0, "wrong_bbox_only": 0, "wrong_cls_only": 0, "wrong_both": 0, "not_detected": 0}
    for corr in db.query(AdminCorrection).all():
        s = (corr.correction_data or {}).get("summary", {})
        for k in type_breakdown:
            type_breakdown[k] += s.get(k, 0)

    # Recent 10 jobs
    recent_jobs = (
        db.query(AssessmentJob)
        .order_by(AssessmentJob.created_at.desc())
        .limit(10)
        .all()
    )
    corrected_set = {r.job_id for r in db.query(AdminCorrection.job_id).distinct().all()}
    recent_rows = [
        {
            "job_id": j.job_id,
            "status": j.status,
            "claim_id": j.claim_id,
            "approval_decision": j.approval_decision,
            "total_min": j.total_min,
            "total_max": j.total_max,
            "corrected": j.job_id in corrected_set,
            "created_at": j.created_at.isoformat() if j.created_at else None,
        }
        for j in recent_jobs
    ]

    return {
        "users": {"total": total_users, "active": active_users},
        "claims": {"total": total_claims},
        "jobs": {
            "total": total_jobs,
            "by_status": job_counts,
            "complete": complete_jobs,
            "this_week": jobs_this_week,
            "last_week": jobs_last_week,
            "overdue": overdue_jobs,
        },
        "approvals": {
            "auto_approved": auto_approved,
            "escalated": escalated,
            "rate_pct": round(auto_approved / approval_total * 100, 1) if approval_total else 0,
        },
        "corrections": {
            "total": total_corrections,
            "coverage_pct": correction_coverage,
            "type_breakdown": type_breakdown,
            "reasoning_comments": total_reasoning_comments,
        },
        "costs": {
            "total_min": total_cost_min,
            "total_max": total_cost_max,
            "avg_min": avg_cost_min,
            "avg_max": avg_cost_max,
        },
        "recent_jobs": recent_rows,
    }


@router.get("/stats/performance")
def get_performance_stats(
    db: DBSession = Depends(get_db),
    admin: AdminUsers = Depends(current_admin),
):
    """
    Model/pipeline performance metrics for the Analytics page's "Model
    Performance" section — inference latency, iteration efficiency, and
    per-tool usage/success, all read straight from each job's persisted
    FinalDamageReport (total_inference_s / iterations / tool_call_log —
    see pipeline/schema.py). Nothing here is estimated; jobs missing a
    field are simply skipped for that metric.
    """
    from collections import Counter, defaultdict

    rows = (
        db.query(AssessmentJob.created_at, AssessmentJob.report)
        .filter(AssessmentJob.report.isnot(None))
        .order_by(AssessmentJob.created_at.asc())
        .all()
    )

    inference_samples: list[float] = []
    iteration_samples: list[int] = []
    iteration_counter: Counter = Counter()
    trend_by_day: dict[str, list[float]] = defaultdict(list)
    tool_calls: dict[str, int] = defaultdict(int)
    tool_successes: dict[str, int] = defaultdict(int)
    tool_elapsed: dict[str, float] = defaultdict(float)
    jobs_analyzed = 0

    for created_at, report in rows:
        if not isinstance(report, dict):
            continue
        jobs_analyzed += 1

        inf_s = report.get("total_inference_s")
        if isinstance(inf_s, (int, float)):
            inference_samples.append(inf_s)
            if created_at:
                trend_by_day[created_at.date().isoformat()].append(inf_s)

        iterations = report.get("iterations")
        if isinstance(iterations, list):
            n = len(iterations)
            iteration_samples.append(n)
            iteration_counter[min(n, 10)] += 1  # cap the long tail into a "10+" bucket

        for call in report.get("tool_call_log") or []:
            tool = call.get("tool")
            if not tool:
                continue
            tool_calls[tool] += 1
            if call.get("success"):
                tool_successes[tool] += 1
            elapsed = call.get("elapsed_s")
            if isinstance(elapsed, (int, float)):
                tool_elapsed[tool] += elapsed

    inference_trend = [
        {"date": day, "avg_inference_s": round(sum(vals) / len(vals), 2), "job_count": len(vals)}
        for day, vals in sorted(trend_by_day.items())
    ]

    iteration_distribution = [
        {"iterations": "10+" if k == 10 else str(k), "job_count": v}
        for k, v in sorted(iteration_counter.items())
    ]

    tool_usage = [
        {
            "tool": tool,
            "calls": calls,
            "avg_calls_per_job": round(calls / jobs_analyzed, 2) if jobs_analyzed else 0,
            "success_rate": round(tool_successes[tool] / calls * 100, 1) if calls else 0,
            "avg_elapsed_s": round(tool_elapsed[tool] / calls, 2) if calls else 0,
        }
        for tool, calls in sorted(tool_calls.items())
    ]

    return {
        "jobs_analyzed": jobs_analyzed,
        "avg_inference_s": round(sum(inference_samples) / len(inference_samples), 2) if inference_samples else None,
        "max_inference_s": round(max(inference_samples), 2) if inference_samples else None,
        "avg_iterations": round(sum(iteration_samples) / len(iteration_samples), 2) if iteration_samples else None,
        "inference_trend": inference_trend,
        "iteration_distribution": iteration_distribution,
        "tool_usage": tool_usage,
    }


# ── User management ────────────────────────────────────────────────────────────

@router.get("/users")
def list_admin_users(
    db: DBSession = Depends(get_db),
    admin: AdminUsers = Depends(current_admin),
):
    """List all registered users with their claim/vehicle counts and cost exposure."""
    users = db.query(User).order_by(User.created_at.desc()).all()
    rows = []
    for u in users:
        claims = db.query(Claim).filter(Claim.user_id == u.id).all()
        vehicle_count = db.query(Vehicle).filter(Vehicle.user_id == u.id).count()
        total_min = 0
        total_max = 0
        for c in claims:
            d = c.data or {}
            total_min += d.get("totalMin", 0) or 0
            total_max += d.get("totalMax", 0) or 0
        rows.append({
            "id": u.id,
            "name": u.name,
            "phone": u.phone,
            "created_at": u.created_at.isoformat(),
            "claim_count": len(claims),
            "vehicle_count": vehicle_count,
            "total_min": total_min,
            "total_max": total_max,
        })
    return {"users": rows, "total": len(rows)}


@router.get("/users/{user_id}")
def get_admin_user(
    user_id: str,
    db: DBSession = Depends(get_db),
    admin: AdminUsers = Depends(current_admin),
):
    """Return full detail for one user: profile + claims + vehicles + linked jobs."""
    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="User not found")

    claims = db.query(Claim).filter(Claim.user_id == user_id).order_by(Claim.created_at.desc()).all()
    vehicles = db.query(Vehicle).filter(Vehicle.user_id == user_id).order_by(Vehicle.created_at.desc()).all()

    claim_ids = [c.client_id for c in claims]
    jobs: list[AssessmentJob] = []
    if claim_ids:
        jobs = (
            db.query(AssessmentJob)
            .filter(AssessmentJob.claim_id.in_(claim_ids))
            .order_by(AssessmentJob.created_at.desc())
            .all()
        )

    corrected_ids = {r.job_id for r in db.query(AdminCorrection.job_id).filter(
        AdminCorrection.job_id.in_([j.job_id for j in jobs])
    ).distinct().all()} if jobs else set()

    return {
        "id": user.id,
        "name": user.name,
        "phone": user.phone,
        "created_at": user.created_at.isoformat(),
        "claims": [
            {
                "client_id": c.client_id,
                "created_at": c.created_at.isoformat(),
                "status": (c.data or {}).get("status"),
                "vehicle": (c.data or {}).get("vehicle"),
                "total_min": (c.data or {}).get("totalMin"),
                "total_max": (c.data or {}).get("totalMax"),
                "approval": (c.data or {}).get("approval"),
                "findings_count": len((c.data or {}).get("findings", [])),
            }
            for c in claims
        ],
        "vehicles": [
            {
                "client_id": v.client_id,
                "created_at": v.created_at.isoformat(),
                "make": (v.data or {}).get("make"),
                "model": (v.data or {}).get("model"),
                "year": (v.data or {}).get("year"),
                "license": (v.data or {}).get("licensePlate"),
            }
            for v in vehicles
        ],
        "jobs": [
            {
                "job_id": j.job_id,
                "status": j.status,
                "claim_id": j.claim_id,
                "approval_decision": j.approval_decision,
                "total_min": j.total_min,
                "total_max": j.total_max,
                "corrected": j.job_id in corrected_ids,
                "created_at": j.created_at.isoformat() if j.created_at else None,
                "completed_at": j.completed_at.isoformat() if j.completed_at else None,
            }
            for j in jobs
        ],
    }


# ── Dismissed notifications (persist "clear all" across logins/devices) ─────────

class DismissNotifsIn(BaseModel):
    ids: list[str]


@router.get("/notifications/dismissed")
def list_dismissed_notifications(
    db: DBSession = Depends(get_db),
    admin: AdminUsers = Depends(current_admin),
):
    """Notification IDs this admin has dismissed / cleared."""
    rows = db.query(AdminDismissedNotification).filter(
        AdminDismissedNotification.admin_id == admin.id
    ).all()
    return {"ids": [r.notif_id for r in rows]}


@router.post("/notifications/dismiss")
def dismiss_notifications(
    body: DismissNotifsIn,
    db: DBSession = Depends(get_db),
    admin: AdminUsers = Depends(current_admin),
):
    """Persist dismissed notification IDs for this admin (idempotent upsert)."""
    existing = {
        r.notif_id for r in db.query(AdminDismissedNotification).filter(
            AdminDismissedNotification.admin_id == admin.id
        ).all()
    }
    added = 0
    for nid in body.ids:
        if nid and nid not in existing:
            db.add(AdminDismissedNotification(admin_id=admin.id, notif_id=nid))
            existing.add(nid)
            added += 1
    db.commit()
    return {"status": "ok", "added": added, "total": len(existing)}


# ── Helper ─────────────────────────────────────────────────────────────────────

def _issue_token(db: DBSession, admin: AdminUsers) -> str:
    token = new_token()
    db.add(AdminSession(token=token, user_id=admin.id))
    db.commit()
    return token
