"""
export_admin_corrections.py — build GEPA's ground-truth set from ADMIN reviews.

Previously GEPA's eval set (data/feedback/corrections_log.jsonl) was produced by the
USER-facing HITL flow. This script switches the source to the ADMIN dashboard: it reads
every AdminCorrection row from the DB, applies the admin's per-detection corrections to
the job's original detections (reusing the SAME logic the user-sync uses), writes each
job's original image to data/uploads/, and appends one ground-truth line per job in the
exact shape gepa_runner.load_eval_set() expects:

    {"image_path": "data/uploads/<job_id>.jpg",
     "final_damage_map": [{"damage", "part", "severity"}, ...],
     "source": "admin", "job_id": ..., "reviewed_by": ...}

Usage (from repo root, venv active):
    python scripts/export_admin_corrections.py
    python scripts/gepa_runner.py            # then run GEPA on the admin-sourced set
"""

from __future__ import annotations

import json
import logging
from pathlib import Path

# Reuse the EXACT correction-application logic the admin→user sync uses, so the
# ground truth here matches what the user dashboard would show after a sync.
from backend.app.routers.admin import (
    _apply_corrections_for_sync,
    _apply_corrections_for_sync_multi,
)
from backend.app.db import SessionLocal
from backend.app.models import AdminCorrection, AssessmentJob, ClaimImage

logging.basicConfig(level=logging.INFO, format="%(asctime)s | %(levelname)s | %(message)s")
logger = logging.getLogger("export_admin_corrections")

UPLOADS_DIR = Path("data/uploads")
OUT_PATH = Path("data/feedback/corrections_log.jsonl")


def _gt_from_dets(dets: list[dict]) -> list[dict]:
    """Reduce a corrected detection list to GEPA ground truth (damage/part/severity)."""
    return [
        {
            "damage": d.get("damage", ""),
            "part": d.get("part", ""),
            "severity": d.get("severity", ""),
        }
        for d in dets
        if d.get("damage") and d.get("part")
    ]


def _write_original_image(db, job_id: str) -> str | None:
    """Persist the job's original image (DB BYTEA) to data/uploads/<job_id>.jpg."""
    row = (
        db.query(ClaimImage)
        .filter(ClaimImage.job_id == job_id, ClaimImage.image_type == "original")
        .first()
    )
    if row is None:
        # Multi-view jobs namespace the primary image as original__<view>.
        row = (
            db.query(ClaimImage)
            .filter(ClaimImage.job_id == job_id, ClaimImage.image_type.like("original__%"))
            .first()
        )
    if row is None:
        return None
    UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
    path = UPLOADS_DIR / f"{job_id}.jpg"
    path.write_bytes(bytes(row.data))
    return str(path)


def export() -> int:
    db = SessionLocal()
    written = 0
    try:
        # Latest correction per job (an admin may re-submit; keep the most recent).
        rows = (
            db.query(AdminCorrection)
            .order_by(AdminCorrection.job_id, AdminCorrection.created_at.desc())
            .all()
        )
        latest_by_job: dict[str, AdminCorrection] = {}
        for r in rows:
            latest_by_job.setdefault(r.job_id, r)

        if not latest_by_job:
            logger.warning("No AdminCorrection rows found. Have admins reviewed any jobs yet?")
            return 0

        OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
        lines: list[str] = []

        for job_id, corr in latest_by_job.items():
            job = db.get(AssessmentJob, job_id)
            if job is None or not job.report:
                logger.info(f"Skip {job_id}: no completed report.")
                continue

            report = job.report
            correction_data = corr.correction_data or {}
            is_multi_view = "unified_damage_map" in report

            if is_multi_view:
                per_view = {
                    v: list(dets)
                    for v, dets in (report.get("per_view_detections") or {}).items()
                }
                per_view = _apply_corrections_for_sync_multi(per_view, correction_data)
                corrected = [d for dets in per_view.values() for d in dets]
            else:
                raw = list(report.get("detections_with_bbox") or [])
                corrected = _apply_corrections_for_sync(raw, correction_data)

            gt = _gt_from_dets(corrected)
            if not gt:
                logger.info(f"Skip {job_id}: no usable ground-truth items after corrections.")
                continue

            img_path = _write_original_image(db, job_id)
            if img_path is None:
                logger.info(f"Skip {job_id}: original image not found in DB.")
                continue

            record = {
                "image_path": img_path,
                "final_damage_map": gt,
                "source": "admin",
                "job_id": job_id,
                "claim_id": corr.claim_id,
                "reviewed_by": (correction_data.get("admin_name") or "admin"),
            }
            lines.append(json.dumps(record))
            written += 1

        OUT_PATH.write_text("\n".join(lines) + ("\n" if lines else ""))
        logger.info(f"Wrote {written} admin-sourced ground-truth line(s) → {OUT_PATH}")
        return written
    finally:
        db.close()


if __name__ == "__main__":
    n = export()
    if n == 0:
        logger.warning("Nothing exported. GEPA has no admin-sourced eval set to run on.")
