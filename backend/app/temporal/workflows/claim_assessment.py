"""
ClaimAssessmentWorkflow — durable orchestration of one vehicle damage claim.

Each step of the VLM loop is a separate Temporal activity so that tool calls
appear as individual bars in the Temporal timeline UI.

Activity sequence per run
─────────────────────────
  get_image                       ← DB read → temp file
  init_conversation               ← initial Ollama messages
  vlm_turn × N                   ← one Ollama inference per iteration
    run_damage_detection          ← optional: VLM internal detection
    zoom_region                   ← optional: region crop
    detect_part                   ← optional: part classifier
  finalize_report                 ← SAM2 + cost + FinalDamageReport
  persist_images                  ← annotated/masked/merged → DB
  persist_report                  ← log completion

  AUTO_APPROVED → complete immediately.
  ESCALATE_TO_HUMAN → durable 24h × 3 HITL timer ladder.

Signals
───────
  submit_review(decision)         ← POST /session/{id}/approve

Queries
───────
  get_status() → str
  get_result() → WorkflowState
"""

from __future__ import annotations

import asyncio
from datetime import timedelta
from typing import Any

from temporalio import workflow
from temporalio.common import RetryPolicy

with workflow.unsafe.imports_passed_through():
    from backend.app.temporal.activities.vlm_loop import (
        get_image_activity,
        preprocess_image_activity,
        check_intake_activity,
        build_rejected_report_activity,
        init_conversation_activity,
        init_conversation_with_corrections_activity,
        vlm_turn_activity,
        run_damage_detection_activity,
        zoom_region_activity,
        detect_part_activity,
        finalize_report_activity,
    )
    from backend.app.temporal.activities.persistence import (
        persist_images_activity,
        persist_report_activity,
        update_job_status_activity,
    )
    from backend.app.temporal.activities.notify import notify_activity
    from backend.app.temporal.shared import (
        AssessInput,
        AssessResult,
        NotifyInput,
        WorkflowState,
        TASK_QUEUE,
    )

# Short-timeout retry for fast idempotent activities.
_FAST_RETRY = RetryPolicy(
    initial_interval=timedelta(seconds=2),
    backoff_coefficient=2.0,
    maximum_attempts=5,
)
# Single-attempt for VLM and tool calls — the loop has its own retry logic.
_VLM_RETRY = RetryPolicy(maximum_attempts=1)
# Tool calls are deterministic given the same input; allow one retry.
_TOOL_RETRY = RetryPolicy(
    initial_interval=timedelta(seconds=3),
    maximum_attempts=2,
    non_retryable_error_types=["ValueError"],
)


@workflow.defn
class ClaimAssessmentWorkflow:
    """One workflow instance per uploaded image. workflow_id == job_id."""

    def __init__(self) -> None:
        self._status: str = "processing"
        self._report: dict[str, Any] | None = None
        self._session_id: str | None = None
        self._error: str | None = None
        self._review_decision: str | None = None

    # ── Main run ──────────────────────────────────────────────────────────────

    @workflow.run
    async def run(self, inp: AssessInput) -> WorkflowState:

        # ── Stage 0a: load image from DB → temp file ──────────────────────────
        try:
            image_path: str = await workflow.execute_activity(
                get_image_activity,
                inp.job_id,
                start_to_close_timeout=timedelta(seconds=30),
                retry_policy=_FAST_RETRY,
            )
        except Exception as exc:
            self._status = "failed"
            self._error = f"get_image failed: {exc}"
            await workflow.execute_activity(
                update_job_status_activity,
                args=[inp.job_id, "failed", None, self._error],
                start_to_close_timeout=timedelta(seconds=10),
                retry_policy=_FAST_RETRY,
            )
            return WorkflowState(status="failed", error=self._error)

        # ── Stage 0a.5: preprocess (RGB normalize + optional bg removal) ───────
        # Mirrors pipeline/orchestrator.py's own preprocessing order — this
        # workflow never calls orchestrator.run(), so without this activity
        # perception.remove_background=true silently did nothing here.
        try:
            image_path = await workflow.execute_activity(
                preprocess_image_activity,
                args=[inp.job_id, image_path],
                start_to_close_timeout=timedelta(seconds=60),
                retry_policy=_FAST_RETRY,
            )
        except Exception as exc:
            self._status = "failed"
            self._error = f"preprocess_image failed: {exc}"
            await workflow.execute_activity(
                update_job_status_activity,
                args=[inp.job_id, "failed", None, self._error],
                start_to_close_timeout=timedelta(seconds=10),
                retry_policy=_FAST_RETRY,
            )
            return WorkflowState(status="failed", error=self._error)

        # ── Stage 0a-1: upload-integrity gate ─────────────────────────────────
        # Is this even a vehicle, and does it match the vehicle the claim is
        # registered against? Checked BEFORE the damage-reasoning loop so a bad
        # upload is rejected in ~5-10s instead of only being caught after the
        # full 6-iteration VLM loop (~20-40s) already ran for nothing.
        try:
            intake: dict = await workflow.execute_activity(
                check_intake_activity,
                args=[inp.job_id, image_path, inp.vehicle_id],
                start_to_close_timeout=timedelta(seconds=60),
                retry_policy=_FAST_RETRY,
            )
        except Exception as exc:
            workflow.logger.warning(f"Job {inp.job_id}: check_intake failed — {exc}. Proceeding anyway.")
            intake = {"warnings": []}

        if intake.get("warnings"):
            try:
                report_dict: dict = await workflow.execute_activity(
                    build_rejected_report_activity,
                    args=[inp.job_id, image_path, intake["warnings"]],
                    start_to_close_timeout=timedelta(seconds=10),
                    retry_policy=_FAST_RETRY,
                )
            except Exception as exc:
                self._status = "failed"
                self._error = f"build_rejected_report failed: {exc}"
                await workflow.execute_activity(
                    update_job_status_activity,
                    args=[inp.job_id, "failed", None, self._error],
                    start_to_close_timeout=timedelta(seconds=10),
                    retry_policy=_FAST_RETRY,
                )
                return WorkflowState(status="failed", error=self._error)

            result = AssessResult(report=report_dict, approval_decision="ESCALATE_TO_HUMAN")
            self._report = report_dict

            try:
                session_id: str | None = await workflow.execute_activity(
                    persist_images_activity,
                    args=[inp.job_id, result],
                    start_to_close_timeout=timedelta(seconds=30),
                    retry_policy=_FAST_RETRY,
                )
                self._session_id = session_id
            except Exception as exc:
                workflow.logger.warning(f"Job {inp.job_id}: image persist failed — {exc}")

            await workflow.execute_activity(
                persist_report_activity,
                args=[inp.job_id, result, self._session_id],
                start_to_close_timeout=timedelta(seconds=10),
                retry_policy=RetryPolicy(maximum_attempts=3),
            )

            self._status = "pending_review"
            return WorkflowState(status="pending_review", report=self._report, session_id=self._session_id)

        # ── Stage 0b: initialise conversation state ───────────────────────────
        # Admin correction re-runs seed the VLM with reviewer-confirmed detections
        # instead of the generic "assess from scratch" prompt.
        try:
            if inp.corrections:
                await workflow.execute_activity(
                    init_conversation_with_corrections_activity,
                    args=[inp.job_id, image_path, inp.corrections],
                    start_to_close_timeout=timedelta(seconds=30),
                    retry_policy=_FAST_RETRY,
                )
            else:
                await workflow.execute_activity(
                    init_conversation_activity,
                    args=[inp.job_id, image_path],
                    start_to_close_timeout=timedelta(seconds=30),
                    retry_policy=_FAST_RETRY,
                )
        except Exception as exc:
            self._status = "failed"
            self._error = f"init_conversation failed: {exc}"
            await workflow.execute_activity(
                update_job_status_activity,
                args=[inp.job_id, "failed", None, self._error],
                start_to_close_timeout=timedelta(seconds=10),
                retry_policy=_FAST_RETRY,
            )
            return WorkflowState(status="failed", error=self._error)

        # ── Stage 1: VLM loop (one activity per turn + per tool call) ─────────
        max_iter: int = 6
        damage_items: list = []

        for iteration in range(max_iter):

            # VLM inference — produces thought + list of tool actions (or Terminate).
            try:
                turn: dict = await workflow.execute_activity(
                    vlm_turn_activity,
                    args=[inp.job_id, iteration, max_iter],
                    start_to_close_timeout=timedelta(seconds=90),
                    retry_policy=_VLM_RETRY,
                )
            except Exception as exc:
                workflow.logger.warning(
                    f"Job {inp.job_id}: vlm_turn iter={iteration} failed — {exc}. "
                    "Proceeding with partial results."
                )
                break

            if turn["is_terminate"]:
                damage_items = turn["damage_items"]
                break

            # Dispatch each tool action as its own activity.
            for action in turn.get("actions", []):
                tool_name: str = action["name"]
                tool_args: dict = action.get("args", {})

                try:
                    if tool_name == "run_damage_detection":
                        await workflow.execute_activity(
                            run_damage_detection_activity,
                            args=[inp.job_id, tool_args, image_path],
                            start_to_close_timeout=timedelta(seconds=120),
                            retry_policy=_TOOL_RETRY,
                        )
                    elif tool_name == "zoom_region":
                        await workflow.execute_activity(
                            zoom_region_activity,
                            args=[inp.job_id, tool_args, image_path],
                            start_to_close_timeout=timedelta(seconds=30),
                            retry_policy=_TOOL_RETRY,
                        )
                    elif tool_name == "detect_part":
                        await workflow.execute_activity(
                            detect_part_activity,
                            args=[inp.job_id, tool_args, image_path],
                            start_to_close_timeout=timedelta(seconds=60),
                            retry_policy=_TOOL_RETRY,
                        )
                    else:
                        workflow.logger.warning(
                            f"Job {inp.job_id}: unknown tool '{tool_name}' — skipping"
                        )
                except Exception as exc:
                    workflow.logger.warning(
                        f"Job {inp.job_id}: tool '{tool_name}' failed — {exc}. Continuing."
                    )

        # ── Stage 2-5: SAM2, cost, approval, FinalDamageReport ────────────────
        try:
            report_dict: dict = await workflow.execute_activity(
                finalize_report_activity,
                args=[inp.job_id, damage_items, image_path, inp.incident_description,
                      None, inp.vehicle_id],
                # 240s (was 120s): full-mode RLM now does genuine reasoning + code-gen
                # per part (~10-15s/call, up to max_attempts retries each), which needs
                # more headroom than the old fixed-template version.
                start_to_close_timeout=timedelta(seconds=240),
                retry_policy=RetryPolicy(maximum_attempts=2),
            )
        except Exception as exc:
            self._status = "failed"
            self._error = f"finalize_report failed: {exc}"
            await workflow.execute_activity(
                update_job_status_activity,
                args=[inp.job_id, "failed", None, self._error],
                start_to_close_timeout=timedelta(seconds=10),
                retry_policy=_FAST_RETRY,
            )
            return WorkflowState(status="failed", error=self._error)

        result = AssessResult(
            report=report_dict,
            approval_decision=report_dict.get("approval_decision", "UNKNOWN"),
        )
        self._report = report_dict

        # ── Persist images (idempotent) ────────────────────────────────────────
        try:
            session_id: str | None = await workflow.execute_activity(
                persist_images_activity,
                args=[inp.job_id, result],
                start_to_close_timeout=timedelta(seconds=60),
                retry_policy=_FAST_RETRY,
            )
            self._session_id = session_id
        except Exception as exc:
            workflow.logger.warning(f"Job {inp.job_id}: image persist failed — {exc}")

        # ── Persist report (admin dashboard source of truth) ──────────────────
        await workflow.execute_activity(
            persist_report_activity,
            args=[inp.job_id, result, self._session_id],
            start_to_close_timeout=timedelta(seconds=10),
            retry_policy=RetryPolicy(maximum_attempts=3),
        )

        # ── AUTO_APPROVED: done ────────────────────────────────────────────────
        if result.approval_decision != "ESCALATE_TO_HUMAN":
            self._status = "complete"
            return WorkflowState(
                status="complete",
                report=self._report,
                session_id=None,
            )

        # ── ESCALATE_TO_HUMAN: durable 24h × 3 timer ladder ──────────────────
        self._status = "pending_review"
        for attempt in range(1, 4):
            try:
                await workflow.wait_condition(
                    lambda: self._review_decision is not None,
                    timeout=timedelta(hours=24),
                )
            except asyncio.TimeoutError:
                pass
            else:
                break
            if attempt < 3:
                await workflow.execute_activity(
                    notify_activity,
                    NotifyInput(
                        job_id=inp.job_id,
                        attempt=attempt,
                        message=(
                            f"HITL session {inp.job_id} has been awaiting review "
                            f"for {attempt * 24}h. Please review."
                        ),
                    ),
                    start_to_close_timeout=timedelta(seconds=30),
                    retry_policy=RetryPolicy(maximum_attempts=3),
                )
        else:
            workflow.logger.warning(
                f"Job {inp.job_id}: HITL session expired after 72h without review."
            )
            self._status = "review_expired"
            await workflow.execute_activity(
                update_job_status_activity,
                args=[inp.job_id, "review_expired"],
                start_to_close_timeout=timedelta(seconds=10),
                retry_policy=_FAST_RETRY,
            )
            return WorkflowState(
                status="review_expired",
                report=self._report,
                session_id=self._session_id,
            )

        self._status = "complete"
        report_with_decision = {
            **(self._report or {}),
            "approval_decision": self._review_decision,
            "human_decision": self._review_decision,
        }
        await workflow.execute_activity(
            update_job_status_activity,
            args=[inp.job_id, "complete", report_with_decision],
            start_to_close_timeout=timedelta(seconds=10),
            retry_policy=_FAST_RETRY,
        )
        return WorkflowState(
            status="complete",
            report=report_with_decision,
            session_id=self._session_id,
        )

    # ── Signal ────────────────────────────────────────────────────────────────

    @workflow.signal
    def submit_review(self, decision: str) -> None:
        self._review_decision = decision
        self._status = "complete"

    # ── Queries ───────────────────────────────────────────────────────────────

    @workflow.query
    def get_status(self) -> str:
        return self._status

    @workflow.query
    def get_result(self) -> WorkflowState:
        return WorkflowState(
            status=self._status,
            report=self._report,
            session_id=self._session_id,
            error=self._error,
        )
