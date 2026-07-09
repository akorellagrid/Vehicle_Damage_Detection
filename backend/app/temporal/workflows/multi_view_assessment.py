"""
MultiViewAssessmentWorkflow — durable orchestration of one multi-view claim (2-4 photos).

Each view's full VLM tool-calling pass runs as ONE Temporal activity (run_view) —
unlike ClaimAssessmentWorkflow's per-tool-call activities — since each view already
runs an independent multi-iteration orchestrator pass; one bar per view in the
Temporal UI is the right granularity here (see multi_view_loop.py's module docstring).

Activity sequence per run
──────────────────────────
  get_view_images                  ← DB read → temp files, one per view
  run_view × n_views                ← one full orchestrator.run() per view
  finalize_multi_view_report        ← merge into MultiViewDamageReport
  persist_view_images                ← per-view annotated/masked/merged → DB
  persist_multi_view_report          ← AssessmentJob row (admin dashboard)

  AUTO_APPROVED → complete immediately.
  ESCALATE_TO_HUMAN → durable 24h × 3 HITL timer ladder, identical to
                       ClaimAssessmentWorkflow's.

Signals
───────
  submit_review(decision)   ← same signal NAME as ClaimAssessmentWorkflow (both
                               classes define a method called "submit_review"),
                               so client.py's signal_human_review() can target
                               either workflow type by string name alone — it
                               doesn't need to know which one a given job_id is.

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
    from backend.app.temporal.activities.multi_view_loop import (
        get_view_images_activity,
        check_multi_view_intake_activity,
        build_rejected_multi_view_report_activity,
        run_view_activity,
        finalize_multi_view_report_activity,
        persist_view_images_activity,
        persist_multi_view_report_activity,
    )
    from backend.app.temporal.activities.persistence import update_job_status_activity
    from backend.app.temporal.activities.notify import notify_activity
    from backend.app.temporal.shared import (
        MultiViewAssessInput,
        AssessResult,
        NotifyInput,
        WorkflowState,
        TASK_QUEUE,
    )

_FAST_RETRY = RetryPolicy(
    initial_interval=timedelta(seconds=2),
    backoff_coefficient=2.0,
    maximum_attempts=5,
)
# Each view is a full independent VLM pass with its own internal retry logic
# (pi_agent's JSON-parse recovery) — one attempt at the activity level, same as
# the single-image workflow's vlm_turn activity.
_VIEW_RETRY = RetryPolicy(maximum_attempts=1)


@workflow.defn
class MultiViewAssessmentWorkflow:
    """One workflow instance per multi-view claim. workflow_id == job_id."""

    def __init__(self) -> None:
        self._status: str = "processing"
        self._report: dict[str, Any] | None = None
        self._error: str | None = None
        self._review_decision: str | None = None

    # ── Main run ──────────────────────────────────────────────────────────────

    @workflow.run
    async def run(self, inp: MultiViewAssessInput) -> WorkflowState:

        # ── Stage 0: load every uploaded view image from DB → temp files ──────
        try:
            view_paths: dict[str, str] = await workflow.execute_activity(
                get_view_images_activity,
                inp.job_id,
                start_to_close_timeout=timedelta(seconds=30),
                retry_policy=_FAST_RETRY,
            )
        except Exception as exc:
            return await self._fail(inp.job_id, f"get_view_images failed: {exc}")

        # ── Stage 0.5: upload-integrity gate ───────────────────────────────────
        # Is each photo a vehicle? Do they agree on color (same vehicle)? Any
        # duplicated side? Does it match the registered vehicle? Checked with
        # cheap single-shot VLM reads BEFORE any per-view damage-reasoning pass
        # (each of which is a full multi-iteration loop, ~20-40s) even starts.
        try:
            intake: dict = await workflow.execute_activity(
                check_multi_view_intake_activity,
                args=[inp.job_id, view_paths, inp.vehicle_id],
                start_to_close_timeout=timedelta(seconds=90),
                retry_policy=_FAST_RETRY,
            )
        except Exception as exc:
            workflow.logger.warning(f"Job {inp.job_id}: check_multi_view_intake failed — {exc}. Proceeding anyway.")
            intake = {"reject_warnings": [], "info_warnings": [], "view_paths": view_paths}

        if intake.get("reject_warnings"):
            try:
                report_dict: dict = await workflow.execute_activity(
                    build_rejected_multi_view_report_activity,
                    args=[inp.job_id, intake["reject_warnings"]],
                    start_to_close_timeout=timedelta(seconds=10),
                    retry_policy=_FAST_RETRY,
                )
            except Exception as exc:
                return await self._fail(inp.job_id, f"build_rejected_multi_view_report failed: {exc}")

            result = AssessResult(report=report_dict, approval_decision="ESCALATE_TO_HUMAN")
            self._report = report_dict

            await workflow.execute_activity(
                persist_multi_view_report_activity,
                args=[inp.job_id, result],
                start_to_close_timeout=timedelta(seconds=10),
                retry_policy=RetryPolicy(maximum_attempts=3),
            )

            self._status = "pending_review"
            return WorkflowState(status="pending_review", report=self._report, session_id=None)

        # Deduped view set + carry-forward info notes (e.g. dedup) into the final report.
        view_paths = intake["view_paths"]
        info_warnings: list[str] = intake.get("info_warnings", [])

        # ── Stage 1: one full orchestrator pass per view, sequential ──────────
        # Ollama is single-threaded — parallel activities would just queue behind
        # each other anyway, so sequential keeps the Temporal timeline readable
        # and matches the per-view latency the MVP already accepts.
        per_view_reports: dict[str, dict] = {}
        t_start = workflow.now()
        for view_name, image_path in view_paths.items():
            try:
                report: dict = await workflow.execute_activity(
                    run_view_activity,
                    args=[inp.job_id, view_name, image_path, inp.claim_id],
                    start_to_close_timeout=timedelta(seconds=480),
                    retry_policy=_VIEW_RETRY,
                )
                per_view_reports[view_name] = report
            except Exception as exc:
                workflow.logger.warning(
                    f"Job {inp.job_id}: view '{view_name}' failed — {exc}. "
                    "Continuing with remaining views."
                )

        if not per_view_reports:
            return await self._fail(inp.job_id, "All views failed to process.")

        total_elapsed = (workflow.now() - t_start).total_seconds()

        # ── Stage 2: merge into MultiViewDamageReport ──────────────────────────
        try:
            report_dict: dict = await workflow.execute_activity(
                finalize_multi_view_report_activity,
                args=[inp.job_id, per_view_reports, total_elapsed, inp.claim_id,
                      inp.incident_description, inp.vehicle_id, info_warnings],
                start_to_close_timeout=timedelta(seconds=60),
                retry_policy=RetryPolicy(maximum_attempts=2),
            )
        except Exception as exc:
            return await self._fail(inp.job_id, f"finalize_multi_view_report failed: {exc}")

        result = AssessResult(
            report=report_dict,
            approval_decision=report_dict.get("approval_decision", "UNKNOWN"),
        )
        self._report = report_dict

        # ── Persist per-view images (idempotent) ────────────────────────────────
        try:
            await workflow.execute_activity(
                persist_view_images_activity,
                args=[inp.job_id, view_paths, per_view_reports],
                start_to_close_timeout=timedelta(seconds=60),
                retry_policy=_FAST_RETRY,
            )
        except Exception as exc:
            workflow.logger.warning(f"Job {inp.job_id}: view image persist failed — {exc}")

        # ── Persist report (admin dashboard source of truth) ──────────────────
        await workflow.execute_activity(
            persist_multi_view_report_activity,
            args=[inp.job_id, result],
            start_to_close_timeout=timedelta(seconds=10),
            retry_policy=RetryPolicy(maximum_attempts=3),
        )

        # ── AUTO_APPROVED: done ────────────────────────────────────────────────
        if result.approval_decision != "ESCALATE_TO_HUMAN":
            self._status = "complete"
            return WorkflowState(status="complete", report=self._report, session_id=None)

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
                            f"Multi-view HITL session {inp.job_id} has been awaiting "
                            f"review for {attempt * 24}h. Please review."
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
            return WorkflowState(status="review_expired", report=self._report, session_id=None)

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
        return WorkflowState(status="complete", report=report_with_decision, session_id=None)

    # ── Failure helper ────────────────────────────────────────────────────────

    async def _fail(self, job_id: str, error: str) -> WorkflowState:
        self._status = "failed"
        self._error = error
        await workflow.execute_activity(
            update_job_status_activity,
            args=[job_id, "failed", None, error],
            start_to_close_timeout=timedelta(seconds=10),
            retry_policy=_FAST_RETRY,
        )
        return WorkflowState(status="failed", error=error)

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
            session_id=None,
            error=self._error,
        )
