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

from .db import Base


def _uuid() -> str:
    return uuid.uuid4().hex


def _now() -> datetime:
    return datetime.now(timezone.utc)


class User(Base):
    __tablename__ = "users"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    name: Mapped[str] = mapped_column(String, nullable=False)
    phone: Mapped[str] = mapped_column(String, unique=True, index=True, nullable=False)
    password_hash: Mapped[str] = mapped_column(String, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)

    sessions: Mapped[list["Session"]] = relationship(back_populates="user", cascade="all, delete-orphan")


class Session(Base):
    __tablename__ = "sessions"

    token: Mapped[str] = mapped_column(String, primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)

    user: Mapped["User"] = relationship(back_populates="sessions")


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