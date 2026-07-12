"""
SQLAlchemy ORM models.

Accounts, sessions, vehicles, claims, and settings. Vehicle/claim/settings
payloads are stored as JSONB — the frontend TypeScript types are the source of
truth for their shape, so the backend persists them whole (scoped to a user)
rather than mirroring every field as a column. A few columns (ids, user_id,
timestamps) are promoted out for indexing and ordering.
"""

import uuid
from datetime import datetime, timezone

from sqlalchemy import DateTime, ForeignKey, Integer, LargeBinary, String, UniqueConstraint, Text #type: ignore
from sqlalchemy.dialects.postgresql import JSONB #type: ignore
from sqlalchemy.orm import Mapped, mapped_column, relationship #type: ignore
from pgvector.sqlalchemy import Vector #type: ignore

from .db import Base

# Must match embeddings.dim in configs/global_config.yaml and the nomic-embed-text
# output size (see models/vlm_reasoning/ollama_client.py::embed).
EMBEDDING_DIM = 768


def _uuid() -> str:
    return uuid.uuid4().hex


def _now() -> datetime:
    return datetime.now(timezone.utc)


class User(Base):
    __tablename__ = "users"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    name: Mapped[str] = mapped_column(String, nullable=False)
    phone: Mapped[str] = mapped_column(String, unique=True, index=True, nullable=False)
    email: Mapped[str | None] = mapped_column(String, unique=True, index=True, nullable=True)
    password_hash: Mapped[str] = mapped_column(String, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)

    sessions: Mapped[list["Session"]] = relationship(back_populates="user", cascade="all, delete-orphan")
    reset_tokens: Mapped[list["PasswordResetToken"]] = relationship(back_populates="user", cascade="all, delete-orphan")


class Session(Base):
    __tablename__ = "sessions"

    token: Mapped[str] = mapped_column(String, primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)

    user: Mapped["User"] = relationship(back_populates="sessions")


class PasswordResetToken(Base):
    """Single-use, time-limited tokens for password reset via email."""

    __tablename__ = "password_reset_tokens"

    token: Mapped[str] = mapped_column(String, primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    user: Mapped["User"] = relationship(back_populates="reset_tokens")


class PushToken(Base):
    """
    Browser FCM registration tokens for web push (see backend/app/services/
    push_service.py). One user can have several (multiple devices/browsers).
    A token is deleted the moment FCM reports it invalid/unregistered — this
    table holds only what's needed to send, never a log of past sends.
    """
    __tablename__ = "push_tokens"

    token: Mapped[str] = mapped_column(String, primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class Vehicle(Base):
    __tablename__ = "vehicles"
    __table_args__ = (UniqueConstraint("user_id", "client_id", name="uq_vehicle_user_client"),)

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    client_id: Mapped[str] = mapped_column(String, nullable=False)  # e.g. "V123456"
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    data: Mapped[dict] = mapped_column(JSONB, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class Claim(Base):
    __tablename__ = "claims"
    __table_args__ = (UniqueConstraint("user_id", "client_id", name="uq_claim_user_client"),)

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    client_id: Mapped[str] = mapped_column(String, nullable=False)  # e.g. "CLM-4821"
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    data: Mapped[dict] = mapped_column(JSONB, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class InsuranceClaim(Base):
    __tablename__ = "insurance_claims"
    __table_args__ = (UniqueConstraint("user_id", "client_id", name="uq_insurance_user_client"),)

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    client_id: Mapped[str] = mapped_column(String, nullable=False)  # e.g. "INS-4821"
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    data: Mapped[dict] = mapped_column(JSONB, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class UserSettings(Base):
    __tablename__ = "user_settings"

    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    data: Mapped[dict] = mapped_column(JSONB, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, onupdate=_now)


class ClaimImage(Base):
    """Stores all assessment images (original upload + pipeline outputs) as BYTEA.
    No filesystem dependency — images survive server restarts and container rebuilds.
    image_type: 'original' | 'annotated' | 'masked' | 'merged'
    """
    __tablename__ = "claim_images"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    job_id: Mapped[str] = mapped_column(String, index=True, nullable=False)
    image_type: Mapped[str] = mapped_column(String(20), nullable=False)
    mime_type: Mapped[str] = mapped_column(String(20), nullable=False)
    data: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class AssessmentJob(Base):
    """
    One row per inspection pipeline run (Temporal workflow). This is the
    durable source of truth for the admin dashboard — state.jobs is in-memory
    only and is never populated by the Temporal path, so without this table
    every job run through the pipeline would be invisible to /admin/jobs.
    Written at job start (status=processing) and updated by the workflow's
    persistence activities as the run progresses (finalize, HITL resolve/
    expire, or failure).
    """
    __tablename__ = "assessment_jobs"

    job_id: Mapped[str] = mapped_column(String, primary_key=True)
    user_id: Mapped[str | None] = mapped_column(String, ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True)
    claim_id: Mapped[str] = mapped_column(String, nullable=True, index=True)
    vehicle_id: Mapped[str] = mapped_column(String, nullable=True)
    # Set when this job is a correction-driven re-run — points back at the
    # original job whose admin corrections seeded this run's VLM context.
    parent_job_id: Mapped[str] = mapped_column(String, nullable=True, index=True)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="processing")
    approval_decision: Mapped[str] = mapped_column(String(30), nullable=True)
    total_min: Mapped[int] = mapped_column(Integer, nullable=True)
    total_max: Mapped[int] = mapped_column(Integer, nullable=True)
    report: Mapped[dict] = mapped_column(JSONB, nullable=True)
    session_id: Mapped[str] = mapped_column(String, nullable=True)
    error: Mapped[str] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    completed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=True)


class ClaimVector(Base):
    """
    One row per finished assessment job — embedding over a text summary of
    the claim's damage items, vehicle make/model, and cost range. Upserted by
    pipeline/claim_vectors.py right after persist_report_activity commits.
    Powers "comparable past claims" search on the admin job detail page
    (backend-only, never a decision input to the VLM or the cost lookup).
    """
    __tablename__ = "claim_vectors"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    job_id: Mapped[str] = mapped_column(String, unique=True, nullable=False, index=True)
    claim_id: Mapped[str | None] = mapped_column(String, nullable=True)
    user_id: Mapped[str | None] = mapped_column(String, ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True)
    summary_text: Mapped[str] = mapped_column(Text, nullable=False)
    damage_types: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    parts: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    # Per-component breakdown for the Comparative Analysis UI — each entry:
    # {part, damage, severity, decision (repair|replace), confidence, cost_min, cost_max}.
    # Pulled straight from the report's damage_part_map/unified_damage_map at
    # index time — real pipeline output, not derived/estimated here.
    components: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    vehicle_make: Mapped[str | None] = mapped_column(String, nullable=True)
    vehicle_model: Mapped[str | None] = mapped_column(String, nullable=True)
    total_min: Mapped[int | None] = mapped_column(Integer, nullable=True)
    total_max: Mapped[int | None] = mapped_column(Integer, nullable=True)
    embedding: Mapped[list] = mapped_column(Vector(EMBEDDING_DIM), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class AdminUsers(Base):
    __tablename__ = "adminusers"
    id: Mapped[int] = mapped_column(primary_key = True, autoincrement = True)
    name: Mapped[str] = mapped_column(String, nullable = False)
    phone: Mapped[str] = mapped_column(String, unique=True, index=True, nullable=False)
    password_hash: Mapped[str] = mapped_column(String, nullable = False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    sessions: Mapped[list["AdminSession"]] = relationship(back_populates="user", cascade="all, delete-orphan")

class AdminSession(Base):
    __tablename__ = "adminsession"
    token: Mapped[str] = mapped_column(String, primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("adminusers.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)

    user: Mapped["AdminUsers"] = relationship(back_populates="sessions")


class AdminCorrection(Base):
    """
    Persists admin HITL correction records for VLM outputs.
    Each row stores the full correction JSON for one job reviewed by an admin.
    Written when admin submits corrections via POST /admin/jobs/{job_id}/correct.
    """
    __tablename__ = "admin_corrections"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    job_id: Mapped[str] = mapped_column(String, index=True, nullable=False)
    admin_id: Mapped[int] = mapped_column(ForeignKey("adminusers.id", ondelete="CASCADE"), index=True)
    claim_id: Mapped[str] = mapped_column(String, nullable=True)
    correction_data: Mapped[dict] = mapped_column(JSONB, nullable=False)  # full correction JSON
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class AdminDismissedNotification(Base):
    """
    Notification IDs an admin has dismissed / cleared. Persisted server-side so
    dismissals survive logout/login and are shared across browsers/devices
    (previously localStorage-only, which reappeared on re-login).
    notif_id matches the derived id used in the notifications UI, e.g.
    "esc-<job_id>", "fail-<job_id>", "fraud-<flag_id>".
    """
    __tablename__ = "admin_dismissed_notifications"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    admin_id: Mapped[int] = mapped_column(ForeignKey("adminusers.id", ondelete="CASCADE"), index=True)
    notif_id: Mapped[str] = mapped_column(String, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)

    __table_args__ = (UniqueConstraint("admin_id", "notif_id", name="uq_admin_dismissed_notif"),)


class AdminReasoningComment(Base):
    """
    Stores admin comments on VLM reasoning for a specific detection within a job.
    Each row = one admin comment on one detection's VLM reasoning.
    Used to build a feedback loop for improving VLM prompt/reasoning quality.
    """
    __tablename__ = "admin_reasoning_comments"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    job_id: Mapped[str] = mapped_column(String, index=True, nullable=False)
    admin_id: Mapped[int] = mapped_column(ForeignKey("adminusers.id", ondelete="CASCADE"), index=True)
    # Which detection this comment is about (None = overall job reasoning)
    detection_index: Mapped[int] = mapped_column(Integer, nullable=True)
    # Which reasoning layer: "vlm_thought" | "tool_call" | "detection_description" | "overall"
    reasoning_layer: Mapped[str] = mapped_column(String(40), nullable=False, default="overall")
    # The original VLM reasoning text being commented on (snapshot for traceability)
    vlm_reasoning_text: Mapped[str] = mapped_column(String, nullable=True)
    # Admin's comment / annotation on this reasoning
    admin_comment: Mapped[str] = mapped_column(String, nullable=False)
    # Admin's rating of the VLM reasoning quality: "correct" | "misleading" | "wrong" | "incomplete"
    reasoning_quality: Mapped[str] = mapped_column(String(20), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, onupdate=_now)


# ── OCR Tables ────────────────────────────────────────────────────────────────

class VehicleRcOcr(Base):
    """
    Stores OCR output from running the RC scanner model on an uploaded RC image.

    Created during vehicle signup. One row per OCR run (a user may re-upload
    to retry). The match_result field drives whether the user is flagged.

    match_result values:
        VERIFIED        — at least one key field (reg/chassis/engine) matched API data
        MISMATCH        — zero fields matched AND confidence > FRAUD_CONFIDENCE_THRESHOLD
        LOW_CONFIDENCE  — zero fields matched AND confidence ≤ threshold (ask to re-upload)
        PENDING_API     — OCR ran but RC API not yet available; stored for later verification
    """
    __tablename__ = "vehicle_rc_ocr"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)

    # FK to user who is signing up
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False)

    # Unique OCR run ID — linked back to assessment jobs if needed
    job_id: Mapped[str] = mapped_column(String, index=True, nullable=False, default=_uuid)

    # Raw RC image stored in DB (avoids filesystem dependency)
    image_data: Mapped[bytes] = mapped_column(LargeBinary, nullable=True)
    image_mime: Mapped[str] = mapped_column(String(30), nullable=True, default="image/jpeg")

    # OCR extracted fields — all keys from rc_parser output:
    # registrationNumber, chassisNumber, engineNumber, owner, fuelType, etc.
    ocr_fields: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)

    # Raw text the OCR model produced (for debugging / re-parsing)
    raw_ocr_text: Mapped[str] = mapped_column(Text, nullable=True)

    # Overall OCR confidence (0.0–1.0). Derived from PaddleOCR word-level scores.
    confidence: Mapped[float] = mapped_column(nullable=True)

    # RC API response (null until API is connected)
    api_data: Mapped[dict] = mapped_column(JSONB, nullable=True)

    # Verification result
    match_result: Mapped[str] = mapped_column(String(20), nullable=False, default="PENDING_API")

    # Which fields matched the API (e.g. ["chassisNumber"])
    matched_fields: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)

    # Which fields were present in OCR but did not match API
    mismatched_fields: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, onupdate=_now)

    # Relationships
    user: Mapped["User"] = relationship()
    fraud_flags: Mapped[list["FraudFlag"]] = relationship(back_populates="rc_ocr", cascade="all, delete-orphan")


class FraudFlag(Base):
    """
    Fraud flag raised when OCR confidence is high (>96%) but zero RC fields match
    the API data. One flag per OCR run (can be raised for RC mismatch or plate mismatch).

    flag_type:
        RC_MISMATCH     — RC document fields don't match RC API data
        PLATE_MISMATCH  — Number plate OCR doesn't match the registered plate from RC

    status:
        OPEN      — Awaiting admin review
        REVIEWED  — Admin has reviewed it
        CLEARED   — Admin cleared the flag (not fraud)
        CONFIRMED — Admin confirmed fraud
    """
    __tablename__ = "fraud_flags"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)

    # The user being flagged
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False)

    # The RC OCR run that triggered this flag (nullable for plate-mismatch flags)
    rc_ocr_id: Mapped[int] = mapped_column(ForeignKey("vehicle_rc_ocr.id", ondelete="SET NULL"), nullable=True)

    # Type of mismatch
    flag_type: Mapped[str] = mapped_column(String(30), nullable=False)  # RC_MISMATCH | PLATE_MISMATCH

    # OCR confidence that triggered the flag
    confidence: Mapped[float] = mapped_column(nullable=False)

    # Structured detail: {"ocr": {...}, "api": {...}, "unmatched": ["chassisNumber", ...]}
    mismatch_detail: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)

    # Admin workflow
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="OPEN")
    admin_note: Mapped[str] = mapped_column(Text, nullable=True)
    reviewed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=True)

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)

    # Relationships
    user: Mapped["User"] = relationship()
    rc_ocr: Mapped["VehicleRcOcr"] = relationship(back_populates="fraud_flags")


class RcReference(Base):
    """
    Seeded RC vehicle reference records (from pre-run OCR scans on test images).

    Used as a local substitute for the RC API: when the user uploads an RC
    document, OCR fields are fuzzy-matched against every row here. A single
    field match (registrationNumber, chassisNumber, or engineNumber) is enough
    to mark the verification as VERIFIED.

    Populated once on startup by db._seed_rc_reference() from a hardcoded list
    derived from the best-quality RC scan outputs (composite_conf ≥ 0.9, all
    six fields extracted). The seeder is idempotent — it checks
    registration_number uniqueness before inserting.
    """
    __tablename__ = "rc_reference"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    registration_number: Mapped[str] = mapped_column(String(30), nullable=False, index=True)
    chassis_number: Mapped[str | None] = mapped_column(String(100), nullable=True)
    engine_number: Mapped[str | None] = mapped_column(String(100), nullable=True)
    owner: Mapped[str | None] = mapped_column(String(100), nullable=True)
    fuel_type: Mapped[str | None] = mapped_column(String(30), nullable=True)
    maker_description: Mapped[str | None] = mapped_column(String(100), nullable=True)
    source_filename: Mapped[str | None] = mapped_column(String(255), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class PlateOcrResult(Base):
    """
    Number plate OCR result per damage assessment job.

    Runs automatically when a user uploads car images for damage detection.
    The YOLO detector crops the plate region; PaddleOCR reads the text.
    cross_check_status is compared against the plate in vehicle_rc_ocr.ocr_fields.

    cross_check_status:
        MATCH       — plate matches the RC OCR registration number
        MISMATCH    — plate does not match (potential fraud / wrong vehicle)
        PENDING_API — waiting for external plate API (not yet available)
        SKIPPED     — no plate detected in the uploaded image
        NO_RC       — user has no prior RC OCR to compare against
    """
    __tablename__ = "plate_ocr_results"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)

    # Damage assessment job this plate OCR belongs to
    job_id: Mapped[str] = mapped_column(String, index=True, nullable=False)

    # The user who uploaded this job
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=True)

    # The cropped plate image (stored for audit)
    image_data: Mapped[bytes] = mapped_column(LargeBinary, nullable=True)

    # Full detection list — each item: {plate_text, valid_format, detection_confidence, raw_text}
    detections: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)

    # Best candidate plate text (highest detection confidence)
    best_plate: Mapped[str] = mapped_column(String(30), nullable=True)

    # Detection confidence of the best plate (0.0–1.0)
    best_confidence: Mapped[float] = mapped_column(nullable=True)

    # Whether the best plate text matches a valid Indian plate format
    valid_format: Mapped[bool] = mapped_column(nullable=True)

    # Result of cross-checking plate against RC OCR / RC API
    cross_check_status: Mapped[str] = mapped_column(String(20), nullable=False, default="SKIPPED")

    # What the expected plate was (from RC OCR or API)
    expected_plate: Mapped[str] = mapped_column(String(30), nullable=True)

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)

    # Relationship
    user: Mapped["User"] = relationship()


class RcReference(Base):
    """
    Pre-scanned RC reference data committed to the repo in
    backend/data/rc_reference_seed.json and seeded into Postgres on first boot.

    Used by verify_rc_against_db() (ocr_service.py) as an offline replacement
    for the RC government API — when a user uploads an RC image, the OCR
    output is cross-checked against this table. Any one matching field
    (registrationNumber, chassisNumber, or engineNumber, fuzzy ≥ 82%)
    across *any* row gives a VERIFIED result.

    The table is intentionally small (20 best-quality records). It covers the
    20 RC images from the capstone dataset that produced the cleanest OCR output.
    """
    __tablename__ = "rc_reference"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    registration_number: Mapped[str] = mapped_column(String(30), nullable=False, index=True)
    chassis_number: Mapped[str | None] = mapped_column(String(100), nullable=True, index=True)
    engine_number: Mapped[str | None] = mapped_column(String(100), nullable=True, index=True)
    owner: Mapped[str | None] = mapped_column(String(200), nullable=True)
    fuel_type: Mapped[str | None] = mapped_column(String(30), nullable=True)
    source_confidence: Mapped[float | None] = mapped_column(nullable=True, default=1.0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)