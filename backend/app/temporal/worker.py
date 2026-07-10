"""
Temporal worker — registers ClaimAssessmentWorkflow and all activities.

Two usage modes
───────────────
1. In-process (FastAPI lifespan):
       from backend.app.temporal.worker import start_worker, stop_worker
       await start_worker()   # non-blocking background task
       await stop_worker()    # on shutdown

2. Standalone process (scales independently from the API):
       python -m backend.app.temporal.worker
   Useful when you want to run more ML workers than API replicas.

Worker concurrency
──────────────────
max_concurrent_activities=4: each activity may run a 6GB VLM inference.
On a single GPU, 4 is safe; raise it on multi-GPU hosts.

activity_executor: sync activities (persist_images, persist_report, notify)
run in this ThreadPoolExecutor. async activities (assess_damage) use the
asyncio event loop directly and don't touch this pool.
"""

from __future__ import annotations

import asyncio
import logging
import os
from concurrent.futures import ThreadPoolExecutor

from temporalio.worker import Worker
from temporalio.worker.workflow_sandbox import SandboxedWorkflowRunner, SandboxRestrictions

from .client import get_temporal_client
from .activities.vlm_loop import (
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
from .activities.persistence import (
    persist_images_activity,
    persist_report_activity,
    update_job_status_activity,
)
from .activities.multi_view_loop import (
    get_view_images_activity,
    check_multi_view_intake_activity,
    build_rejected_multi_view_report_activity,
    run_view_activity,
    finalize_multi_view_report_activity,
    persist_view_images_activity,
    persist_multi_view_report_activity,
)
from .activities.notify import notify_activity
from .workflows.claim_assessment import ClaimAssessmentWorkflow, TASK_QUEUE
from .workflows.multi_view_assessment import MultiViewAssessmentWorkflow

logger = logging.getLogger(__name__)

_worker_task: asyncio.Task | None = None


def _sandbox_runner() -> SandboxedWorkflowRunner:
    """
    Sandbox runner that passes through all project-local and heavy third-party
    packages. Without this, Temporal's sandbox intercepts backend.app.__init__,
    which imports FastAPI → anyio → sniffio → threading.local() → crash.
    The sandbox still enforces determinism (no datetime.now(), random, etc.).
    """
    return SandboxedWorkflowRunner(
        restrictions=SandboxRestrictions.default.with_passthrough_modules(
            "backend",
            "pipeline",
            "models",
            "shared",
            "fastapi",
            "sqlalchemy",
            "pydantic",
            "anyio",
            "sniffio",
        )
    )


def _temporal_enabled() -> bool:
    return os.environ.get("TEMPORAL_ENABLED", "true").lower() not in ("false", "0", "no")


async def start_worker() -> None:
    """Start the worker as a background asyncio task. Called from FastAPI lifespan."""
    global _worker_task

    if not _temporal_enabled():
        logger.info("TEMPORAL_ENABLED=false — skipping worker startup.")
        return

    client = await get_temporal_client()
    max_activities = int(os.environ.get("TEMPORAL_MAX_ACTIVITIES", "4"))

    worker = Worker(
        client,
        task_queue=TASK_QUEUE,
        workflows=[ClaimAssessmentWorkflow, MultiViewAssessmentWorkflow],
        activities=[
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
            persist_images_activity,
            persist_report_activity,
            update_job_status_activity,
            notify_activity,
            get_view_images_activity,
            check_multi_view_intake_activity,
            build_rejected_multi_view_report_activity,
            run_view_activity,
            finalize_multi_view_report_activity,
            persist_view_images_activity,
            persist_multi_view_report_activity,
        ],
        workflow_runner=_sandbox_runner(),
        activity_executor=ThreadPoolExecutor(max_workers=max_activities),
        max_concurrent_activities=max_activities,
        max_concurrent_workflow_tasks=20,
    )

    _worker_task = asyncio.create_task(_run(worker))
    logger.info(f"Temporal worker started — task queue: {TASK_QUEUE!r}")


async def _run(worker: Worker) -> None:
    try:
        await worker.run()
    except asyncio.CancelledError:
        logger.info("Temporal worker stopped.")
    except Exception as exc:
        logger.error(f"Temporal worker crashed: {exc}", exc_info=True)


async def stop_worker() -> None:
    global _worker_task
    if _worker_task and not _worker_task.done():
        _worker_task.cancel()
        try:
            await _worker_task
        except (asyncio.CancelledError, Exception):
            pass
    _worker_task = None


# ── Standalone entrypoint ─────────────────────────────────────────────────────

async def _main() -> None:
    """Run worker as a standalone process (blocks until interrupted)."""
    import signal

    client = await get_temporal_client()
    max_activities = int(os.environ.get("TEMPORAL_MAX_ACTIVITIES", "4"))

    worker = Worker(
        client,
        task_queue=TASK_QUEUE,
        workflows=[ClaimAssessmentWorkflow, MultiViewAssessmentWorkflow],
        activities=[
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
            persist_images_activity,
            persist_report_activity,
            update_job_status_activity,
            notify_activity,
            get_view_images_activity,
            check_multi_view_intake_activity,
            build_rejected_multi_view_report_activity,
            run_view_activity,
            finalize_multi_view_report_activity,
            persist_view_images_activity,
            persist_multi_view_report_activity,
        ],
        workflow_runner=_sandbox_runner(),
        activity_executor=ThreadPoolExecutor(max_workers=max_activities),
        max_concurrent_activities=max_activities,
        max_concurrent_workflow_tasks=20,
    )

    logger.info(f"Temporal worker (standalone) — task queue: {TASK_QUEUE!r}")
    async with worker:
        # Block until SIGINT/SIGTERM.
        stop_event = asyncio.Event()
        loop = asyncio.get_running_loop()
        for sig in (signal.SIGINT, signal.SIGTERM):
            loop.add_signal_handler(sig, stop_event.set)
        await stop_event.wait()
    logger.info("Worker shut down.")


if __name__ == "__main__":
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s | %(name)s | %(levelname)s | %(message)s",
    )
    asyncio.run(_main())
