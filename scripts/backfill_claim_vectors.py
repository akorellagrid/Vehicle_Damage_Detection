"""
Backfill claim_vectors for existing assessment jobs.

The comparative-analysis / "similar claims" feature embeds each completed claim
into pgvector (claim_vectors) as it is assessed. Jobs assessed BEFORE the vector
feature (or before the embed model was pulled) have no row, so nothing matches.
This one-off script re-indexes every existing job that has a report, using the
SAME pipeline.claim_vectors.index_claim_vector path new jobs use (deterministic
summary text -> Ollama nomic-embed-text -> upsert).

Idempotent: re-running just refreshes rows (one per job_id). Never destructive.

Run:  PYTHONPATH=. python scripts/backfill_claim_vectors.py
Requires: Ollama up with `nomic-embed-text` pulled.
"""
from __future__ import annotations

import sys

from backend.app.core import config as app_config
from backend.app.db import SessionLocal
from backend.app.models import AssessmentJob
from pipeline.claim_vectors import index_claim_vector, resolve_vehicle_info


def _damage_map(report: dict) -> list[dict]:
    """Single-image reports use damage_part_map; multi-view use unified_damage_map."""
    if not isinstance(report, dict):
        return []
    return report.get("damage_part_map") or report.get("unified_damage_map") or []


def main() -> int:
    cfg = app_config.load_config()
    db = SessionLocal()
    indexed = skipped = failed = 0
    try:
        jobs = db.query(AssessmentJob).all()
        print(f"scanning {len(jobs)} assessment job(s)…")
        for job in jobs:
            report = job.report or {}
            dmap = _damage_map(report)
            if not dmap:
                skipped += 1
                continue
            try:
                make, model = resolve_vehicle_info(
                    db, user_id=job.user_id, vehicle_id=job.vehicle_id, claim_id=job.claim_id,
                )
                index_claim_vector(
                    db,
                    job_id=job.job_id,
                    claim_id=job.claim_id,
                    user_id=job.user_id,
                    damage_part_map=dmap,
                    vehicle_make=make,
                    vehicle_model=model,
                    total_min=report.get("total_min"),
                    total_max=report.get("total_max"),
                    config=cfg,
                )
                indexed += 1
                if indexed % 10 == 0:
                    db.commit()
                    print(f"  …{indexed} indexed")
            except Exception as exc:  # noqa: BLE001
                failed += 1
                print(f"  ! job {job.job_id}: {exc}")
        db.commit()
    finally:
        db.close()

    print(f"\nDone. indexed={indexed}  skipped(no damage map)={skipped}  failed={failed}")
    # verify how many rows landed
    db2 = SessionLocal()
    try:
        from backend.app.models import ClaimVector
        embedded = db2.query(ClaimVector).filter(ClaimVector.embedding.isnot(None)).count()
        print(f"claim_vectors rows with an embedding: {embedded}")
    finally:
        db2.close()
    return 0 if indexed else 1


if __name__ == "__main__":
    sys.exit(main())
