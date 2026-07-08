"""
Application state.

`jobs` stays in memory (transient per-run job tracking). `sessions` is disk-backed:
ESCALATE_TO_HUMAN reviews must survive a backend restart so a reviewer can still
submit a correction after the server reloads (otherwise the session_id 404s and the
review — and its ground truth for GEPA — is lost). Sessions persist as JSON files
under data/sessions/ and are reloaded into memory on startup.
"""

import logging
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from fastapi import HTTPException

from pipeline.schema import SessionState

logger = logging.getLogger(__name__)

# job_id → {status, result?, error?, started_at?, ...}  (transient — fine to lose on restart)
jobs: dict[str, dict] = {}

# job_id → [simplified log line, ...]  (transient, live-streamed to the UI while processing)
job_log_lines: dict[str, list[str]] = {}


def push_log(job_id: str, message: str) -> None:
    """Append a user-facing log line for the given job. Thread-safe for our single-process MVP."""
    if job_id not in job_log_lines:
        job_log_lines[job_id] = []
    job_log_lines[job_id].append(message)


def clear_log(job_id: str) -> None:
    job_log_lines.pop(job_id, None)


# ── Live group chat (user ↔ AI ↔ operator) — in-memory, lost on restart ────────
# Same durability class as `jobs`. Post-MVP: a `chat_messages`/`chat_rooms` table.
#
# Room shape:
#   { room_id, claim_id, context (grounding dict), summary,
#     status: "bot" | "escalated", thinking: bool,
#     operator_joined: bool, operator_name: str | None,
#     messages: [ {id:int, role, content, ts, name} ],
#     created_at, updated_at, _next_id }
chat_rooms: dict[str, dict] = {}
_chat_lock = threading.Lock()


def get_or_create_room(room_id: str, *, claim_id: Optional[str] = None, context: Optional[dict] = None) -> dict:
    """Fetch a chat room, creating it (bot-answering) on first contact."""
    with _chat_lock:
        room = chat_rooms.get(room_id)
        if room is None:
            now = datetime.now(timezone.utc).isoformat()
            room = {
                "room_id": room_id, "claim_id": claim_id, "context": context,
                "summary": None, "status": "bot", "thinking": False,
                "operator_joined": False, "operator_name": None,
                "messages": [], "created_at": now, "updated_at": now, "_next_id": 1,
            }
            chat_rooms[room_id] = room
        else:  # backfill grounding/claim the first time it becomes available
            if context and not room.get("context"):
                room["context"] = context
            if claim_id and not room.get("claim_id"):
                room["claim_id"] = claim_id
        return room


def set_thinking(room: dict, value: bool) -> None:
    """
    Flag whether the AI is currently generating a turn for this room. The AI
    call happens synchronously inside the request that triggered it (a sync
    FastAPI route runs in its own threadpool thread), so a concurrent poll —
    e.g. the operator's — reads this live from the shared room dict while
    that other request is still blocked on the model call.
    """
    with _chat_lock:
        room["thinking"] = value


def append_message(room: dict, role: str, content: str, name: Optional[str] = None) -> dict:
    with _chat_lock:
        msg = {
            "id": room["_next_id"], "role": role, "content": content,
            "ts": datetime.now(timezone.utc).isoformat(), "name": name,
        }
        room["_next_id"] += 1
        room["messages"].append(msg)
        room["updated_at"] = msg["ts"]
        return msg


def room_snapshot(room: dict, after: int = 0) -> dict:
    """Public view — messages with id > `after` plus room status."""
    return {
        "room_id": room["room_id"], "claim_id": room.get("claim_id"),
        "status": room["status"], "operator_joined": room["operator_joined"],
        "operator_name": room.get("operator_name"), "summary": room.get("summary"),
        "ai_thinking": room.get("thinking", False),
        "messages": [m for m in room["messages"] if m["id"] > after],
    }

_SESSIONS_DIR = Path("data/sessions")


class _SessionStore:
    """
    Dict-like store for SessionState that mirrors every write to disk and lazily
    loads from disk on read. Supports the access patterns used across the routers:
    `sid in store`, `store[sid]`, `store[sid] = s`, `store.get(sid)`, `del store[sid]`,
    and `store.values()`.
    """

    def __init__(self, directory: Path):
        self._dir = directory
        self._dir.mkdir(parents=True, exist_ok=True)
        self._mem: dict[str, SessionState] = {}
        # Eager-load any sessions persisted by a previous run.
        loaded = 0
        for f in self._dir.glob("*.json"):
            try:
                self._mem[f.stem] = SessionState.model_validate_json(f.read_text())
                loaded += 1
            except Exception as e:
                logger.warning(f"Could not load persisted session {f.name}: {e}")
        if loaded:
            logger.info(f"Restored {loaded} pending session(s) from {self._dir}")

    def _path(self, sid: str) -> Path:
        return self._dir / f"{sid}.json"

    def __setitem__(self, sid: str, session: SessionState) -> None:
        self._mem[sid] = session
        try:
            self._path(sid).write_text(session.model_dump_json())
        except Exception as e:
            logger.warning(f"Could not persist session {sid}: {e}")

    def __getitem__(self, sid: str) -> SessionState:
        if sid not in self._mem:
            f = self._path(sid)
            if f.exists():
                self._mem[sid] = SessionState.model_validate_json(f.read_text())
        return self._mem[sid]

    def __contains__(self, sid: str) -> bool:
        return sid in self._mem or self._path(sid).exists()

    def __delitem__(self, sid: str) -> None:
        self._mem.pop(sid, None)
        self._path(sid).unlink(missing_ok=True)

    def get(self, sid: str, default=None):
        try:
            return self[sid]
        except KeyError:
            return default

    def values(self):
        return self._mem.values()

    def save(self, sid: str) -> None:
        """Re-persist a session after an in-place mutation (status, report, …)."""
        if sid in self._mem:
            self[sid] = self._mem[sid]


# session_id → SessionState (ESCALATE_TO_HUMAN reports awaiting review) — disk-backed.
sessions = _SessionStore(_SESSIONS_DIR)


def get_completed_report(job_id: str) -> dict:
    """Return the FinalDamageReport dict for a completed job, or raise 404/400."""
    if job_id not in jobs:
        raise HTTPException(status_code=404, detail="Job not found")
    job = jobs[job_id]
    if job.get("status") != "complete":
        raise HTTPException(status_code=400, detail="Job not complete yet")
    result = job.get("result", {})
    # Escalated jobs nest the report under "report"; approved jobs return it directly.
    return result.get("report", result)
