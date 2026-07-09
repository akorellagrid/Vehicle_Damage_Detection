"""
Shared primitives for the Temporal integration.

All dataclasses here are JSON-serializable (no datetime, no bytes, no Path).
Temporal serialises workflow/activity inputs as JSON — keep them flat and small.

Pitfall avoided: image bytes are NOT passed here. The image is already saved to
the claim_images DB table by the time the workflow starts. The activity reads it
by job_id, avoiding the ~2 MB Temporal payload cap for large photos.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

TASK_QUEUE = "claim-assessment"


@dataclass
class AssessInput:
    """Input to ClaimAssessmentWorkflow and assess_damage_activity."""
    job_id: str
    claim_id: str | None = None
    vehicle_id: str | None = None
    # Set for admin correction re-runs: reviewer-confirmed detections
    # ({bbox, damage_type, part, severity}) that seed the VLM's conversation
    # instead of the generic "assess from scratch" prompt. None for fresh uploads.
    corrections: list[dict[str, Any]] | None = None
    # Claimant free-text incident description for story-verification (opt-in).
    incident_description: str | None = None


@dataclass
class AssessResult:
    """Output of assess_damage_activity — the full FinalDamageReport dict."""
    report: dict[str, Any]
    approval_decision: str


@dataclass
class MultiViewAssessInput:
    """Input to MultiViewAssessmentWorkflow. No corrections seeding (yet) —
    orchestrator.run() per view has no seed-items hook for multi-view re-runs."""
    job_id: str
    claim_id: str | None = None
    vehicle_id: str | None = None
    # Claimant free-text incident description — checked ONCE over the unified map.
    incident_description: str | None = None


@dataclass
class NotifyInput:
    """Input to notify_activity — describes which escalation attempt this is."""
    job_id: str
    attempt: int          # 1, 2, or 3 — which reminder is being sent
    message: str


@dataclass
class WorkflowState:
    """
    Snapshot returned by the get_result query handler.
    Used by GET /job/{job_id} to render the full response without blocking on
    workflow completion.
    """
    status: str                           # processing | pending_review | complete | failed
    report: dict[str, Any] | None = None  # FinalDamageReport dict when status==complete
    session_id: str | None = None         # set when status==pending_review (== job_id)
    error: str | None = None
