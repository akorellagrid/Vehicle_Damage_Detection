"""
pipeline/claim_vectors.py

Comparable-past-claims vector search (pgvector), backend-only.

Not part of the VLM decision path and not a cost input — this is a pure
retrieval aid for adjuster review ("has anyone seen a claim like this
before, and what did it cost?"). Runs once per finished job, right after
persist_report_activity commits the AssessmentJob row.

Embeddings come from Ollama's /api/embed with a small local model
(nomic-embed-text, 768-dim — see models/vlm_reasoning/ollama_client.py).
No paid API, no new service: reuses the Ollama server already running for
Qwen, and pgvector is a Postgres extension (already the DB image in
docker/docker-compose.yml), not a separate vector store.

Everything here is best-effort: any failure (Ollama unreachable, model not
pulled, DB error) logs a warning and returns None/[] — it must never fail
the pipeline or the admin job-detail page.
"""

from __future__ import annotations

import logging
from typing import Any

logger = logging.getLogger(__name__)


def build_claim_summary_text(
    damage_part_map: list[dict[str, Any]],
    vehicle_make: str | None,
    vehicle_model: str | None,
    total_min: int | None,
    total_max: int | None,
) -> str:
    """
    Compose a short natural-language description of the claim for embedding.
    Deterministic and order-stable so re-indexing the same report yields the
    same text (embeddings only drift if the report itself changes).
    """
    parts_desc = [
        f"{entry.get('severity', 'unknown')} {entry.get('damage', 'damage')} on {entry.get('part', 'unknown part')}"
        for entry in damage_part_map
    ]
    vehicle_desc = " ".join(v for v in (vehicle_make, vehicle_model) if v) or "unknown vehicle"

    cost_desc = (
        f"estimated repair cost ₹{total_min:,}-₹{total_max:,}"
        if total_min is not None and total_max is not None
        else "cost not yet estimated"
    )

    findings = "; ".join(parts_desc) if parts_desc else "no damage findings recorded"
    return f"Vehicle: {vehicle_desc}. Damage: {findings}. {cost_desc}."


def resolve_vehicle_info(
    db, *, user_id: str | None, vehicle_id: str | None, claim_id: str | None,
) -> tuple[str | None, str | None]:
    """
    Best-effort (vehicle_make, vehicle_model) lookup for a job.

    Resolution order:
      1. AssessmentJob.vehicle_id — only populated when the upload explicitly
         passed one (see backend/app/routers/assessment.py's `vehicle_id`
         form field).
      2. claims.data["vehicleId"] — jobs created through the claims flow
         carry the vehicle link on the claim instead (see admin.py's
         sync-claim resolution order).
      3. The user's only registered vehicle, if they have exactly one and
         neither of the above resolved — e.g. a job whose claim was never
         synced to the claims table at all. Deliberately NOT applied when a
         user has 2+ vehicles, since guessing which one would mislabel the
         comparable-claims panel rather than leave it honestly unknown.

    Returns (None, None) on any failure or if nothing resolves.
    """
    from backend.app.models import Claim, Vehicle

    if not user_id:
        return None, None

    client_id = vehicle_id
    if not client_id and claim_id:
        claim = (
            db.query(Claim)
            .filter(Claim.user_id == user_id, Claim.client_id == claim_id)
            .first()
        )
        if claim:
            client_id = (claim.data or {}).get("vehicleId")

    vehicle = None
    if client_id:
        vehicle = (
            db.query(Vehicle)
            .filter(Vehicle.user_id == user_id, Vehicle.client_id == client_id)
            .first()
        )

    if vehicle is None:
        candidates = db.query(Vehicle).filter(Vehicle.user_id == user_id).limit(2).all()
        if len(candidates) == 1:
            vehicle = candidates[0]

    if not vehicle:
        return None, None

    return vehicle.data.get("make"), vehicle.data.get("model")


def embed_text(text: str, config: dict) -> list[float] | None:
    """Embed `text` via Ollama. Returns None on any failure (never raises)."""
    embed_cfg = (config or {}).get("embeddings", {})
    if not embed_cfg.get("enabled", True):
        return None

    try:
        from models.vlm_reasoning.ollama_client import embed

        return embed(
            text,
            model=embed_cfg.get("model_id", "nomic-embed-text"),
            base_url=embed_cfg.get("ollama_base_url", "http://127.0.0.1:11434"),
        )
    except Exception as exc:
        logger.warning(f"[claim_vectors] embed failed — skipping: {exc}")
        return None


def index_claim_vector(
    db,
    *,
    job_id: str,
    claim_id: str | None,
    user_id: str | None,
    damage_part_map: list[dict[str, Any]],
    vehicle_make: str | None,
    vehicle_model: str | None,
    total_min: int | None,
    total_max: int | None,
    config: dict,
) -> None:
    """
    Upsert this job's ClaimVector row (one per job_id). Caller owns the
    SQLAlchemy session and its commit/rollback/close — this function adds to
    it but does not commit, so it composes cleanly with persist_report's own
    transaction. Never raises: any failure just means this job isn't
    searchable yet, not that the report itself failed to save.
    """
    from backend.app.models import ClaimVector

    summary_text = build_claim_summary_text(
        damage_part_map, vehicle_make, vehicle_model, total_min, total_max
    )
    vector = embed_text(summary_text, config)
    if vector is None:
        return

    try:
        damage_types = sorted({e.get("damage", "") for e in damage_part_map if e.get("damage")})
        parts = sorted({e.get("part", "") for e in damage_part_map if e.get("part")})
        components = [
            {
                "part": e.get("part"),
                "damage": e.get("damage"),
                "severity": e.get("severity"),
                "decision": e.get("decision") or None,
                "confidence": e.get("confidence"),
                "cost_min": e.get("cost_min"),
                "cost_max": e.get("cost_max"),
            }
            for e in damage_part_map
        ]

        row = db.query(ClaimVector).filter(ClaimVector.job_id == job_id).first()
        if row is None:
            row = ClaimVector(job_id=job_id)
            db.add(row)

        row.claim_id = claim_id
        row.user_id = user_id
        row.summary_text = summary_text
        row.damage_types = damage_types
        row.parts = parts
        row.components = components
        row.vehicle_make = vehicle_make
        row.vehicle_model = vehicle_model
        row.total_min = total_min
        row.total_max = total_max
        row.embedding = vector

        logger.info(f"[claim_vectors] Indexed job {job_id} ({len(vector)}-dim)")
    except Exception as exc:
        logger.warning(f"[claim_vectors] index_claim_vector failed for job {job_id}: {exc}")


def find_similar_claims(
    db, *, job_id: str, top_k: int = 5, same_user_id: str | None = None,
) -> list[dict[str, Any]]:
    """
    Return up to `top_k` other claims most similar to `job_id`'s vector,
    ordered nearest-first, excluding the claim itself. Returns [] if the
    claim isn't indexed or on any DB/query failure — callers treat an empty
    list as "no comparable claims found", not an error.

    same_user_id: when set, restricts the search to that user's own claims
    only — required for any user-facing (non-admin) caller, since claim
    summaries include another party's vehicle/damage/cost detail and must
    never cross accounts. Admin callers leave this unset to search globally.

    Each result: job_id, claim_id, vehicle_make, vehicle_model, damage_types,
    parts, components (per-part damage/severity/decision/confidence/cost),
    avg_confidence, total_min, total_max, summary_text, created_at,
    similarity (0-1, higher = closer).
    """
    from backend.app.models import ClaimVector

    try:
        target = db.query(ClaimVector).filter(ClaimVector.job_id == job_id).first()
        if target is None:
            return []

        # cosine_distance is 0 (identical) .. 2 (opposite); similarity = 1 - distance.
        distance = ClaimVector.embedding.cosine_distance(target.embedding)
        query = (
            db.query(ClaimVector, distance.label("distance"))
            .filter(ClaimVector.job_id != job_id)
        )
        if same_user_id is not None:
            query = query.filter(ClaimVector.user_id == same_user_id)
        rows = query.order_by(distance).limit(top_k).all()

        return [
            {
                "job_id": row.job_id,
                "claim_id": row.claim_id,
                "vehicle_make": row.vehicle_make,
                "vehicle_model": row.vehicle_model,
                "damage_types": row.damage_types,
                "parts": row.parts,
                "components": row.components,
                "avg_confidence": _avg_confidence(row.components),
                "total_min": row.total_min,
                "total_max": row.total_max,
                "summary_text": row.summary_text,
                "created_at": row.created_at.isoformat() if row.created_at else None,
                "similarity": round(max(0.0, 1.0 - dist), 4),
            }
            for row, dist in rows
        ]
    except Exception as exc:
        logger.warning(f"[claim_vectors] find_similar_claims failed for job {job_id}: {exc}")
        return []


def _avg_confidence(components: list[dict[str, Any]]) -> float | None:
    """Mean of each component's real VLM detection confidence (0-1), or None if absent."""
    scores = [c["confidence"] for c in components if isinstance(c.get("confidence"), (int, float))]
    return round(sum(scores) / len(scores), 4) if scores else None
