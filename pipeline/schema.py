#!/usr/bin/env python3
"""
Pydantic Schema Validation Contract
Defines and validates relational models for damages, segmentations, and claims.
"""

from typing import List, Optional, Any
from pydantic import BaseModel, Field

class DamageItem(BaseModel):
    """
    Structured visual damage item returned by models and VLMs.
    """
    part: str = Field(..., description="Affected vehicle part name")
    damage_type: str = Field(..., description="Type of damage detected (e.g. dent, scratch)")
    severity: str = Field("Moderate", description="Severity level: Pristine, Minor, Moderate, Severe")
    supporting_images: List[str] = Field(default_factory=list, description="Associated view filenames")
    confidence: float = Field(0.0, ge=0.0, le=1.0, description="Model prediction confidence score")
    reasoning: Optional[str] = Field(None, description="Visual rationale justifying severity")

class ClaimAnalysisSchema(BaseModel):
    """
    Executive verified vehicle damage insurance claim report.
    """
    claim_id: str = Field(..., description="Unique alphanumeric claims identifier")
    overall_summary: str = Field(..., description="High-level claims summary")
    overall_severity: str = Field(..., description="Pristine | Minor | Moderate | Severe")
    damages: List[DamageItem] = Field(default_factory=list, description="Visual detections list")
    view_consistency_notes: Optional[str] = Field(None, description="Spatial correlation notes")
    cost_estimation: Optional[dict] = Field(None, description="Detailed repair and refinish cost breakdown sheet")


# ── Appended by instruct_follow.md ──────────────────────────────────────────

from typing import Dict  # noqa: F811 — List and Optional already imported above


class ToolCallRecord(BaseModel):
    """Records a single tool invocation by the VLM during orchestration."""
    tool: str
    args_summary: str          # short string, not full args — avoid logging image paths twice
    elapsed_s: float
    result_keys: List[str]
    success: bool


class CostBreakdown(BaseModel):
    """Structured parts / body-labour / paint split of a blended cost (cost-pinned:
    parts_price + body_labor_cost + paint_labor_cost + paint_material == cost midpoint).
    Frozen, seeded offline by scripts/seed_labor.py — see models/vlm_reasoning/labor_db.py."""
    parts_price: int = 0
    body_labor_hours: float = 0.0
    body_labor_cost: int = 0
    refinish_hours: float = 0.0
    paint_labor_cost: int = 0
    paint_material: int = 0
    labor_type: str = "body"        # body | mechanical | frame | glass | electrical
    difficulty_mult: float = 1.0


class DamagePartEntry(BaseModel):
    """A part-level assessment: ALL damages on one part, with a single repair/replace
    decision and cost (a part is one physical unit — never costed per-damage)."""
    damage: str                # summary of damage classes on the part (e.g. "crumpled + dent")
    part: str                  # see CLAUDE.md for valid part label list
    severity: str              # max severity across the part's damages
    damages: List[str] = []    # all distinct damage classes on this part
    cost_min: int              # INR
    cost_max: int              # INR
    decision: str = ""         # repair | replace
    decision_reason: str = ""
    breakdown: Optional[CostBreakdown] = None
    confidence: float = 0.0    # 0–1: max detection confidence for this part (multi-view; single-view derives in UI)
    pricing_source: str = "cost_db"   # cost_db | cache | spareshub | rlm


class InternalComponentEntry(BaseModel):
    """A single internal component with its damage type, probability and cost estimate.

    Internal damage is INFERRED, never visually confirmed (it is a 3D force-propagation
    problem that cannot be recovered from one 2D photo). So every component carries a
    `confidence` ∈ [0,1] — the marginalised prior P(component damaged | exterior panel,
    severity, corroboration) — and `expected_cost_*` = confidence × raw cost. The raw
    `cost_*` is the full repair cost IF the component is in fact damaged; the
    `expected_cost_*` is the probability-weighted (risk-adjusted) figure.
    """
    component: str             # e.g. "radiator"
    damage_type: str           # e.g. "crumpled"
    severity: str              # inherited from exterior damage severity
    confidence: float = 0.0    # P(damaged) ∈ [0,1] — likelihood × severity_weight × corroboration
    cost_min: int              # INR — full cost if damaged
    cost_max: int              # INR
    expected_cost_min: int = 0 # INR — confidence × cost_min (risk-adjusted)
    expected_cost_max: int = 0 # INR — confidence × cost_max
    decision: str = ""         # repair | replace
    decision_reason: str = ""
    breakdown: Optional["CostBreakdown"] = None   # parts/labour/paint of the raw cost
    pricing_source: str = "internal_db"   # internal_db | cache | spareshub | rlm


class InternalDamageInference(BaseModel):
    """Internal components likely damaged based on exterior part + severity.

    `subtotal_*` is the raw (worst-case, all-damaged) sum; `expected_*` is the
    probability-weighted sum. Neither is folded into FinalDamageReport.total_* —
    internal is presented as a SEPARATE risk-adjusted figure (anti price-anchoring).
    """
    exterior_part: str                              # e.g. "hood"
    exterior_severity: str                          # "moderate" | "severe"
    impact_score: float = 0.0                       # 0–1: severity × damage-energy × det-conf
    likely_internal: List[str]                      # raw component names
    costed_components: List[InternalComponentEntry] = Field(default_factory=list)
    subtotal_min: int = 0                           # INR raw sum (worst-case)
    subtotal_max: int = 0
    expected_min: int = 0                           # INR probability-weighted sum
    expected_max: int = 0


class IncidentAssessment(BaseModel):
    """
    Story-verification result: does the claimant's incident description corroborate
    the detected damage? Text-only audit (pipeline/incident_match.py). The model
    scores; the backend maps the score to a verdict tier.
    """
    provided: bool = True
    match_score: int = 0              # 0-100 (100 = fully matches; 0 = contradicts)
    verdict: str = "pass"             # pass | minor_mismatch | fail
    feasibility: str = "uncertain"    # plausible | implausible | uncertain
    reasoning: str = ""
    discrepancies: List[str] = Field(default_factory=list)
    user_flag: bool = False           # minor_mismatch → soft claimant flag
    escalated: bool = False           # fail → forced ESCALATE_TO_HUMAN


class FinalDamageReport(BaseModel):
    """Top-level output of pipeline/orchestrator.py::run()."""
    image_path: str
    damage_part_map: List[DamagePartEntry]
    internal_damage_inferences: List[InternalDamageInference] = Field(default_factory=list)
    # Risk-adjusted internal totals — kept SEPARATE from total_min/total_max (which stay
    # firm, exterior-only). Internal is probabilistic; never combined into one grand total.
    internal_expected_min: int = 0
    internal_expected_max: int = 0
    # Set when a high-confidence structural internal is inferred — the 3D uncertainty
    # cannot be resolved from the photo, so the correct action is physical teardown.
    physical_teardown_required: bool = False
    detections_with_bbox: List["DetectionWithBBox"] = Field(default_factory=list)
    # Merged union (VLM ∪ SAM2) findings as source-tagged boxes for the UI.
    merged_detections: List[Dict[str, Any]] = Field(default_factory=list)
    total_min: int
    total_max: int
    currency: str = "INR"
    approval_decision: str             # AUTO_APPROVED | ESCALATE_TO_HUMAN | UNKNOWN
    tool_call_log: List[ToolCallRecord]
    # Per-tool-call iteration log for the UI: {turn, tool, reason, summary, elapsed_s, ok}.
    iterations: List[Dict[str, Any]] = Field(default_factory=list)
    total_inference_s: float
    warnings: List[str]
    raw_vlm_response: Optional[str]    # last assistant message — keep for MVP debugging
    annotated_image_path: Optional[str] = None
    merged_image_path: Optional[str] = None
    masked_image_path: Optional[str] = None    # pre-generated SAM2 mask overlay
    # Stage-0 corner-view classification (perception prior). "ambiguous" when unsure.
    view: str = "ambiguous"                    # front_left|front_right|back_left|back_right|ambiguous
    view_confidence: float = 0.0               # min(end_confidence, side_confidence)
    # Story-verification (only present when an incident description was provided).
    incident_assessment: Optional[IncidentAssessment] = None
    # Upload-integrity hard-stop: set when the photo isn't a vehicle at all, or
    # doesn't match the vehicle the claim is registered against (wrong make/color).
    # When True, the UI should show ONLY intake_failure_reason + a re-upload
    # prompt — never the damage analysis, since the photo itself is in question.
    intake_failed: bool = False
    intake_failure_reason: Optional[str] = None


# ── HITL Layer ────────────────────────────────────────────────────────────────

class SessionState(BaseModel):
    """In-memory session for ESCALATE_TO_HUMAN reports awaiting human review."""
    session_id: str
    status: str                              # pending_review | approved | rejected
    report: FinalDamageReport
    created_at: str                          # ISO8601
    claim_id: Optional[str] = None
    job_id: Optional[str] = None            # links to claim_images rows in DB
    corrected_map: Optional[List[DamagePartEntry]] = None
    correction_notes: Optional[str] = None


class RecalculateRequest(BaseModel):
    damage_part_map: List[DamagePartEntry]


class RecalculateResponse(BaseModel):
    damage_part_map: List[DamagePartEntry]
    total_min: int
    total_max: int
    currency: str = "INR"


class ApproveRequest(BaseModel):
    damage_part_map: List[DamagePartEntry]
    correction_notes: Optional[str] = None


class FeedbackEntry(BaseModel):
    """One approved HITL correction written to feedback_log.jsonl."""
    timestamp: str
    session_id: str
    image_path: str
    claim_id: Optional[str]
    original_report: FinalDamageReport
    human_corrections: dict
    final_total_min: int
    final_total_max: int
    approval_decision: str = "HUMAN_APPROVED"


# ── Correction and Feedback Loop Schemas ──────────────────────────────────────

class CorrectionAction(BaseModel):
    """Records a single correction action made by an intern on one damage entry."""
    action: str                                 # "keep" | "edit" | "remove" | "add"
    original: Optional[DamagePartEntry] = None  # None for "add" actions
    corrected: Optional[DamagePartEntry] = None # None for "remove" actions
    reason: Optional[str] = None


class BBoxAnnotation(BaseModel):
    """
    Bounding box drawn by intern for a missed damage.
    Pixel coordinates relative to original image dimensions.
    Used to generate YOLO training labels.
    """
    x1: int
    y1: int
    x2: int
    y2: int
    damage_class: str    # dent|scratch|crack|glass_shatter|lamp_broken|tire_flat
    part: str
    severity: str
    annotated_by: Optional[str] = None


class CorrectionEntry(BaseModel):
    """
    Full correction record for one pipeline output.
    Written to corrections_log.jsonl (separate from feedback_log.jsonl).
    Used as source for VLM few-shot injection and YOLO fine-tune data.
    """
    timestamp: str
    session_id: str
    image_path: str
    image_width: Optional[int] = None
    image_height: Optional[int] = None
    claim_id: Optional[str] = None
    annotated_by: Optional[str] = None

    original_damage_map: List[DamagePartEntry]
    original_total_min: int
    original_total_max: int

    correction_actions: List[CorrectionAction]
    bbox_annotations: List[BBoxAnnotation] = Field(default_factory=list)

    final_damage_map: List[DamagePartEntry]
    final_total_min: int
    final_total_max: int

    items_kept: int = 0
    items_edited: int = 0
    items_removed: int = 0
    items_added: int = 0
    had_missed_damages: bool = False
    had_false_positives: bool = False
    correction_quality_score: float = 1.0


class SaveCorrectionRequest(BaseModel):
    """Request body for POST /session/{session_id}/save_correction"""
    correction_actions: List[CorrectionAction]
    bbox_annotations: List[BBoxAnnotation] = Field(default_factory=list)
    final_damage_map: List[DamagePartEntry]
    annotated_by: Optional[str] = None
    notes: Optional[str] = None


class FewShotExample(BaseModel):
    """A single formatted example for VLM prompt injection."""
    image_description: str
    original_output: List[dict]
    corrected_output: List[dict]
    correction_notes: str
    quality_score: float


class DetectionWithBBox(BaseModel):
    """
    A damage detection entry with full spatial information.
    Used for annotation UI — preserves bbox coords discarded by DamagePartEntry.
    """
    index: int                  # display number shown on annotated image (1-based)
    bbox: List[float]           # [x1, y1, x2, y2] in original image pixel coords
    damage: str
    part: str
    severity: str
    confidence: float           # 0.0–1.0 (0.0 for human-added boxes)
    # source provenance after the untrained-models + VLM-brain rework:
    #   "vlm"  → VLM-only visual claim   "both" → VLM claim grounded in a model region
    #   "model"→ model region with no VLM damage   "human" → dashboard edit
    #   (legacy: "yolo" | "vlm_visual" | "vlm_only" | "vlm_verified")
    source: str = "vlm"
    cost_min: int = 0
    cost_max: int = 0
    # ── Grounded-union evidence tags (untrained-models + VLM-brain design) ──
    grounded: bool = False      # True if this damage falls inside a model-proposed region/ROI
    needs_review: bool = False  # True for ungrounded VLM claims or unconfirmed model regions
    anomaly_score: float = 0.0  # DINOv2 region-vs-vehicle distance (0.0 if unavailable)
    # Grounding DINO's text-prompted localization of this item's PART (pixel
    # coords), when pipeline.grounding_dino found a confident match. None when
    # disabled/unavailable/no match — UI falls back to `bbox` in that case.
    part_roi: Optional[List[float]] = None


class RegionEvidence(BaseModel):
    """
    A spatial region proposed by the untrained CV models (vehicle ROI from stock
    YOLO, or a SAM2+DINOv2 segment). Carries NO damage label — it exists purely to
    ground/anchor the VLM's visual damage claims. The VLM names what (if anything)
    is damaged inside it.
    """
    bbox: List[float]                       # [x1, y1, x2, y2] original-image pixels
    source: str                             # "vehicle_roi" | "sam2_dinov2"
    area_px: int = 0
    anomaly_score: float = 0.0              # DINOv2 distance from vehicle-mean embedding
    cls: Optional[str] = None               # COCO class for vehicle_roi (car/truck/...); None for segments
    confidence: float = 0.0                 # detector confidence (vehicle_roi only)


class BBoxCorrectionRequest(BaseModel):
    """Submitted from dashboard Step 2. Full corrected detection list with bbox coords."""
    corrected_detections: List[DetectionWithBBox]
    intern_name: Optional[str] = None


# ── CodeAct schemas ───────────────────────────────────────────────────────────

class CodeActAction(BaseModel):
    """A single action in a CodeAct turn."""
    name: str
    arguments: Dict[str, Any] = Field(default_factory=dict)


class CodeActTurn(BaseModel):
    """
    One VLM output in the CodeAct loop.
    Must be valid JSON matching this schema — rejected and retried if not.
    """
    thought: str
    uncertainty: List[str] = Field(default_factory=list)
    actions: List[CodeActAction] = Field(default_factory=list)
    confidence: Optional[float] = None


class TrajectoryStep(BaseModel):
    """One (action, observation) pair in a trajectory."""
    turn_index: int
    action: CodeActAction
    thought: str = ""                   # VLM reasoning sentence for this turn
    uncertainty: List[str] = Field(default_factory=list)  # open questions flagged by VLM
    observation_type: str               # "image" | "json" | "error"
    observation_summary: str
    observation_image_path: Optional[str] = None
    observation_data: Optional[Dict] = None
    elapsed_s: float                    # tool execution time (seconds)
    vlm_elapsed_s: float = 0.0          # VLM inference time for this turn (seconds)


class Trajectory(BaseModel):
    """
    Complete tool-use trajectory for one image.
    Used as training data for SFT.
    """
    trajectory_id: str
    image_path: str
    image_width: Optional[int] = None
    image_height: Optional[int] = None
    created_at: str
    model_id: str
    steps: List[TrajectoryStep]
    final_damage_map: List[DamagePartEntry]
    total_min: int
    total_max: int
    total_elapsed_s: float
    filter_status: str = "unfiltered"
    filter_reason: Optional[str] = None
    quality_score: float = 0.0


# Forward reference resolution — DetectionWithBBox is defined after FinalDamageReport
# which references it via a string annotation. model_rebuild() resolves the ref.
FinalDamageReport.model_rebuild()


# ── Multi-View Schemas ────────────────────────────────────────────────────────

class ViewObservation(BaseModel):
    """One view's observation of damage on a specific part."""
    view: str                       # front | left | right | rear
    damage_type: str
    severity: str
    confidence: float = 1.0        # defaults to 1.0 (orchestrator already corroborated)


class ImpactZone(BaseModel):
    """A cluster of adjacent damaged parts, indicating a physical impact zone."""
    epicenter: str                  # most-damaged part at the centre of the cluster
    connected_damage: List[str]     # other damaged parts adjacent to the epicenter
    zone_severity: str              # "structural" (3+ connected) | "localized" (1-2)


class Contradiction(BaseModel):
    """Severity disagreement for the same part across different views."""
    part: str
    observations: List[ViewObservation]
    reason: str


class MultiViewDamageReport(BaseModel):
    """Top-level output of pipeline/multi_view.py::build_multi_view_report()."""
    claim_id: Optional[str] = None
    views_processed: List[str]
    part_observations: Dict[str, List[Dict[str, Any]]]  # part → ViewObservation dicts
    impact_zones: List[ImpactZone]
    contradictions: List[Contradiction]
    corroboration_map: Dict[str, float]         # part → corroboration score (0.0–1.0)
    unified_damage_map: List[DamagePartEntry]   # deduplicated across views, priced once
    internal_damage_inferences: List[InternalDamageInference]  # aggregated from all views
    per_view_detections: Dict[str, List[Dict[str, Any]]]  # view → detections_with_bbox list
    # Slot (front|left|right|rear) → Stage-0 classified corner view (UI grid label).
    per_view_views: Dict[str, str] = Field(default_factory=dict)
    total_min: int
    total_max: int
    currency: str = "INR"
    approval_decision: str                      # AUTO_APPROVED | ESCALATE_TO_HUMAN
    total_inference_s: float
    warnings: List[str]
    # Story-verification over the unified damage map (one per claim, if provided).
    incident_assessment: Optional[IncidentAssessment] = None
    # Upload-integrity hard-stop: set when uploaded views don't agree with each
    # other (different vehicles, duplicate side) or don't match the vehicle the
    # claim is registered against. UI should show ONLY intake_failure_reason
    # + a re-upload prompt — never the damage analysis.
    intake_failed: bool = False
    intake_failure_reason: Optional[str] = None
