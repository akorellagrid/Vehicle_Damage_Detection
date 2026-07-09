"""Claims routes — CRUD scoped to the authenticated user."""

from fastapi import APIRouter, Body, Depends, HTTPException, status
from sqlalchemy.orm import Session as DBSession

from ..auth import current_user
from ..db import get_db
from ..models import Claim, ClaimVector, User

router = APIRouter(prefix="/claims", tags=["claims"])


@router.get("")
def list_claims(db: DBSession = Depends(get_db), user: User = Depends(current_user)):
    rows = (
        db.query(Claim)
        .filter(Claim.user_id == user.id)
        .order_by(Claim.created_at.desc())
        .all()
    )
    return [r.data for r in rows]


@router.put("/{client_id}")
def upsert_claim(client_id: str, body: dict = Body(...), db: DBSession = Depends(get_db), user: User = Depends(current_user)):
    if not isinstance(body, dict) or not body.get("id"):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Claim payload must include an id.")
    row = (
        db.query(Claim)
        .filter(Claim.user_id == user.id, Claim.client_id == client_id)
        .first()
    )
    if row:
        row.data = body
    else:
        db.add(Claim(client_id=client_id, user_id=user.id, data=body))
    db.commit()
    return body


@router.get("/{client_id}/similar")
def get_similar_claims(client_id: str, db: DBSession = Depends(get_db), user: User = Depends(current_user)):
    """
    Comparable past claims for the Comparative Analysis tab — SELF only.

    Restricted to this user's own claims (same_user_id=user.id) — claim
    summaries include another party's vehicle/damage/cost detail, which must
    never cross accounts on the user-facing app (unlike the admin panel's
    global /admin/jobs/{id}/similar, which adjusters are meant to see across
    all claims). Returns [] (not an error) if this claim has no indexed
    vector yet — see pipeline/claim_vectors.py.
    """
    from ..core.config import load_config
    from pipeline.claim_vectors import find_similar_claims

    target = (
        db.query(ClaimVector)
        .filter(ClaimVector.user_id == user.id, ClaimVector.claim_id == client_id)
        .order_by(ClaimVector.created_at.desc())
        .first()
    )
    if target is None:
        return {"similar": []}

    top_k = load_config().get("embeddings", {}).get("top_k", 5)
    similar = find_similar_claims(db, job_id=target.job_id, top_k=top_k, same_user_id=user.id)
    return {"similar": similar}


@router.delete("/{client_id}")
def delete_claim(client_id: str, db: DBSession = Depends(get_db), user: User = Depends(current_user)):
    db.query(Claim).filter(Claim.user_id == user.id, Claim.client_id == client_id).delete()
    db.commit()
    return {"ok": True}
