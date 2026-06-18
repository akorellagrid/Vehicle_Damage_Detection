"""
Temporal client singleton for the FastAPI process.

One client per process. Created lazily on first call; closed in FastAPI shutdown.
TEMPORAL_HOST defaults to localhost:7233 (dev without Docker). Override via .env:
    TEMPORAL_HOST=temporal:7233   # inside Docker Compose
"""

from __future__ import annotations

import logging
import os

from temporalio.client import Client

logger = logging.getLogger(__name__)

_client: Client | None = None


def _host() -> str:
    return os.environ.get("TEMPORAL_HOST", "localhost:7233")


async def get_temporal_client() -> Client:
    global _client
    if _client is None:
        host = _host()
        _client = await Client.connect(host, namespace="default")
        logger.info(f"Temporal client connected → {host}")
    return _client


async def close_temporal_client() -> None:
    global _client
    if _client is not None:
        await _client.close()
        _client = None
        logger.info("Temporal client closed.")
