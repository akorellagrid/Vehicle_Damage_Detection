"""
backend/app/services/multi_view.py

Background job runner for multi-view damage assessment.

Runs orchestrator.run() sequentially for each uploaded view (Ollama queues
requests anyway so parallelism buys nothing here), merges results via
pipeline.multi_view.build_multi_view_report(), and records the job outcome.
"""

import asyncio
import logging
import time
from pathlib import Path
from typing import Dict

from fastapi.concurrency import run_in_threadpool

from .. import state

logger = logging.getLogger(__name__)

MULTI_VIEW_TIMEOUT_S = 1440  # 24 min (4 views × 6 min each)


async def run_multi_view_job(
    job_id: str,
    view_paths: Dict[str, Path],   # view_name → saved image path
    config: dict,
    claim_id: str | None,
) -> None:
    """
    For each provided view: run the single-image orchestrator in the threadpool,
    then merge all results into a MultiViewDamageReport.
    """
    try:
        state.jobs[job_id]["status"] = "processing"
        import datetime, time as _time
        state.jobs[job_id]["started_at"] = datetime.datetime.now(
            datetime.timezone.utc
        ).isoformat()

        t_start = _time.monotonic()

        # Run orchestrator for each view sequentially (Ollama is single-threaded).
        from pipeline.orchestrator import run as orchestrator_run

        per_view_reports: Dict[str, dict] = {}
        for view_name, img_path in view_paths.items():
            logger.info(f"Multi-view job {job_id}: running view '{view_name}'")
            report = await asyncio.wait_for(
                run_in_threadpool(
                    orchestrator_run,
                    str(img_path.resolve()),
                    config,
                    {"claim_id": claim_id} if claim_id else None,
                ),
                timeout=MULTI_VIEW_TIMEOUT_S,
            )
            per_view_reports[view_name] = report
            logger.info(
                f"Multi-view job {job_id}: view '{view_name}' done — "
                f"{len(report.get('damage_part_map', []))} damage item(s)"
            )

        total_elapsed = round(_time.monotonic() - t_start, 2)

        # Merge into a MultiViewDamageReport.
        from pipeline.multi_view import build_multi_view_report
        multi_report = build_multi_view_report(
            per_view_reports=per_view_reports,
            total_inference_s=total_elapsed,
            config=config,
            claim_id=claim_id,
        )

        result = multi_report.model_dump()
        state.jobs[job_id]["status"] = "complete"
        state.jobs[job_id]["result"] = result

        import datetime as _dt
        state.jobs[job_id]["completed_at"] = _dt.datetime.now(
            _dt.timezone.utc
        ).isoformat()
        logger.info(
            f"Multi-view job {job_id} complete in {total_elapsed}s — "
            f"{len(multi_report.unified_damage_map)} unique damage items, "
            f"approval={multi_report.approval_decision}"
        )

    except asyncio.TimeoutError:
        logger.error(f"Multi-view job {job_id} timed out after {MULTI_VIEW_TIMEOUT_S}s")
        state.jobs[job_id]["status"] = "failed"
        state.jobs[job_id]["error"] = (
            f"Multi-view job timed out after {MULTI_VIEW_TIMEOUT_S}s. "
            "Try submitting fewer views or check Ollama availability."
        )
    except Exception as e:
        state.jobs[job_id]["status"] = "failed"
        state.jobs[job_id]["error"] = f"{type(e).__name__}: {e}"
        logger.error(
            f"Multi-view job {job_id} failed: {e}", exc_info=True
        )
