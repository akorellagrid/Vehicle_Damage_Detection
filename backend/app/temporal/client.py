"""
Temporal client singleton for the FastAPI process.

One client per process. Created lazily on first call; closed in FastAPI shutdown.
TEMPORAL_HOST defaults to localhost:7233 (dev without Docker). Override via .env:
    TEMPORAL_HOST=temporal:7233   # inside Docker Compose
"""

from __future__ import annotations

import asyncio
import logging
import os

from temporalio.client import Client

logger = logging.getLogger(__name__)

_client: Client | None = None
# The event loop the client was created on (FastAPI's main lifespan loop, via
# start_worker()). signal_human_review() may be called from a route handler
# running in uvicorn's worker thread pool (sync `def` endpoints), which has no
# event loop of its own — route everything through this one via
# run_coroutine_threadsafe so the Temporal client is only ever touched from
# the loop that created it.
_loop: asyncio.AbstractEventLoop | None = None


def _host() -> str:
    return os.environ.get("TEMPORAL_HOST", "localhost:7233")


async def get_temporal_client() -> Client:
    global _client, _loop
    if _client is None:
        host = _host()
        _client = await Client.connect(host, namespace="default")
        _loop = asyncio.get_running_loop()
        logger.info(f"Temporal client connected → {host}")
    return _client


async def close_temporal_client() -> None:
    global _client
    if _client is not None:
        await _client.close()
        _client = None
        logger.info("Temporal client closed.")


def signal_human_review(job_id: str, decision: str) -> None:
    """
    Fire-and-forget signal that resolves a workflow's durable HITL wait_condition.
    workflow_id == job_id everywhere in this design (see claim_assessment.py and
    multi_view_assessment.py). No-op if TEMPORAL_ENABLED=false. Safe to call from
    both async routes and sync (threadpool) routes — always schedules onto the
    loop the Temporal client lives on, never the caller's own thread/loop.

    Signalled by NAME ("submit_review"), not a typed method reference — both
    ClaimAssessmentWorkflow and MultiViewAssessmentWorkflow define a signal
    method of that name with the same signature, so this works for either
    workflow type without the caller needing to know which one a given job_id
    actually is.
    """
    if os.environ.get("TEMPORAL_ENABLED", "true").lower() in ("false", "0", "no"):
        return
    if _loop is None:
        logger.warning(f"Temporal signal skipped for job {job_id}: client not yet initialised.")
        return

    async def _signal():
        try:
            client = await get_temporal_client()
            handle = client.get_workflow_handle(job_id)
            await handle.signal("submit_review", decision)
        except Exception as exc:
            logger.warning(f"Temporal signal failed for job {job_id}: {exc}")

    asyncio.run_coroutine_threadsafe(_signal(), _loop)
