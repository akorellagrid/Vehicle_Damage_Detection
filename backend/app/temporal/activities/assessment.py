"""
assess_damage_activity — the heavy lifting of the pipeline.

Design
──────
• Async activity: orchestrator.run() is blocking, so we run it in asyncio's default
  thread-pool executor. An asyncio heartbeat task pings Temporal every 20 s so a
  35-second VLM run is never mistaken for a crashed worker.
• Image bytes are read from the claim_images DB table (type="original") by job_id —
  not passed as a workflow input. This avoids the ~2 MB Temporal payload cap for
  high-res photos.
• The temp file is cleaned up in the finally block regardless of success or failure.
"""

from __future__ import annotations

import asyncio
import logging
import os
import tempfile
import threading
from pathlib import Path
from typing import Any

from temporalio import activity

from ..shared import AssessInput, AssessResult

logger = logging.getLogger(__name__)


@activity.defn(name="assess_damage")
async def assess_damage_activity(inp: AssessInput) -> AssessResult:
    """
    Run the full VLM + SAM2 + cost pipeline for one image.

    Reads the original image from Postgres → writes a temp file → calls
    orchestrator.run() → returns the FinalDamageReport dict.
    """
    from backend.app.core import config as app_config
    from backend.app.db import SessionLocal
    from backend.app.models import ClaimImage
    from pipeline.orchestrator import run as orchestrator_run

    # ── Load original image bytes from DB ─────────────────────────────────────
    def _read_image() -> bytes:
        db = SessionLocal()
        try:
            row = (
                db.query(ClaimImage)
                .filter(
                    ClaimImage.job_id == inp.job_id,
                    ClaimImage.image_type == "original",
                )
                .first()
            )
            if not row:
                raise FileNotFoundError(
                    f"Original image not found in DB for job {inp.job_id}"
                )
            return bytes(row.data)
        finally:
            db.close()

    loop = asyncio.get_running_loop()
    image_bytes: bytes = await loop.run_in_executor(None, _read_image)

    # ── Write to temp file (orchestrator needs a file path) ───────────────────
    suffix = ".jpg"
    tmp_fd, tmp_path = tempfile.mkstemp(suffix=suffix, prefix="vda_assess_")
    try:
        with os.fdopen(tmp_fd, "wb") as f:
            f.write(image_bytes)

        cfg: dict[str, Any] = app_config.load_config()

        claim_metadata: dict | None = None
        if inp.claim_id or inp.vehicle_id:
            claim_metadata = {}
            if inp.claim_id:
                claim_metadata["claim_id"] = inp.claim_id
            if inp.vehicle_id:
                claim_metadata["vehicle_id"] = inp.vehicle_id

        # ── Thread-safe progress state written by the pi_agent callback ─────
        _progress_lock = threading.Lock()
        _progress: dict = {
            "iteration": 0,
            "tool": "starting",
            "summary": "",
            "ok": True,
            "tool_elapsed_s": 0.0,
            "tool_calls": 0,
        }

        def _on_tool_call(tool: str, iteration: int, elapsed_s: float,
                          summary: str, ok: bool) -> None:
            with _progress_lock:
                _progress["tool"] = tool
                _progress["iteration"] = iteration
                _progress["elapsed_s"] = elapsed_s
                _progress["summary"] = summary
                _progress["ok"] = ok
                _progress["tool_calls"] = _progress.get("tool_calls", 0) + 1

        # ── Heartbeat task — fires every 20 s with latest tool progress ──────
        async def _heartbeat_loop() -> None:
            while True:
                await asyncio.sleep(20)
                with _progress_lock:
                    snapshot = dict(_progress)
                activity.heartbeat(snapshot)

        heartbeat_task = asyncio.create_task(_heartbeat_loop())

        try:
            report: dict = await loop.run_in_executor(
                None,
                lambda: orchestrator_run(tmp_path, cfg, claim_metadata,
                                         progress_callback=_on_tool_call),
            )
        finally:
            heartbeat_task.cancel()
            try:
                await heartbeat_task
            except asyncio.CancelledError:
                pass

        logger.info(
            f"Job {inp.job_id}: pipeline complete — "
            f"approval={report.get('approval_decision')} "
            f"items={len(report.get('damage_part_map', []))}"
        )
        return AssessResult(
            report=report,
            approval_decision=report.get("approval_decision", "UNKNOWN"),
        )

    except Exception as exc:
        logger.error(f"Job {inp.job_id}: pipeline failed — {exc}", exc_info=True)
        raise
    finally:
        Path(tmp_path).unlink(missing_ok=True)
