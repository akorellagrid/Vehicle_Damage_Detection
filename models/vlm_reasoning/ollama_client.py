"""
models/vlm_reasoning/ollama_client.py

Thin stdlib-only wrapper around the Ollama REST API (localhost:11434).
No external dependencies — uses urllib, base64, json only.

Supported endpoints:
  GET  /api/tags   — list available models (health check)
  POST /api/chat   — multimodal chat completion with optional vision
  POST /api/embed  — text embedding (used by pipeline/claim_vectors.py)

Message format expected by chat():
  [
    {"role": "system",    "content": "..."},
    {"role": "user",      "content": "text...", "images": ["base64str"]},
    {"role": "assistant", "content": "..."},
  ]
The 'images' key is optional and only valid on user messages.
"""

import base64
import csv
import json
import logging
import os
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import List, Optional

logger = logging.getLogger(__name__)

# ── Token-usage CSV logging ────────────────────────────────────────────────────
# Written on every chat() call. Path is relative to the server working directory
# (repo root when uvicorn is started normally, /app when running inside Docker).
# The backend/data/ directory is bind-mounted in docker-compose so the file is
# accessible from the host at veh_dmg_detection/backend/data/vlm_token_usage.csv.
_TOKEN_CSV_PATH = Path("backend/data/vlm_token_usage.csv")
_TOKEN_CSV_LOCK = threading.Lock()      # guard concurrent writes (multi-thread FastAPI)
_TOKEN_CSV_COLUMNS = [
    "timestamp", "model", "job_id", "call_type",
    "prompt_tokens", "new_tokens", "total_tokens", "wall_time_s",
]

# Optional context that callers can set so the CSV row is annotated with the
# current job and call type without needing to change every call site.
_vlm_job_id:   str = ""
_vlm_call_type: str = ""


def set_vlm_log_context(job_id: str = "", call_type: str = "") -> None:
    """Set job-level metadata logged on the next token-usage CSV row."""
    global _vlm_job_id, _vlm_call_type
    _vlm_job_id    = job_id
    _vlm_call_type = call_type


def _append_token_row(
    model: str,
    prompt_tokens: int,
    new_tokens: int,
    wall_time_s: float,
) -> None:
    """Append one row to the VLM token-usage CSV. Thread-safe, best-effort."""
    try:
        _TOKEN_CSV_PATH.parent.mkdir(parents=True, exist_ok=True)
        write_header = not _TOKEN_CSV_PATH.exists()
        row = {
            "timestamp":     datetime.now(timezone.utc).isoformat(),
            "model":         model,
            "job_id":        _vlm_job_id,
            "call_type":     _vlm_call_type,
            "prompt_tokens": prompt_tokens,
            "new_tokens":    new_tokens,
            "total_tokens":  prompt_tokens + new_tokens,
            "wall_time_s":   round(wall_time_s, 3),
        }
        with _TOKEN_CSV_LOCK:
            with open(_TOKEN_CSV_PATH, "a", newline="") as fh:
                writer = csv.DictWriter(fh, fieldnames=_TOKEN_CSV_COLUMNS)
                if write_header:
                    writer.writeheader()
                writer.writerow(row)
    except Exception as exc:
        logger.warning("Token CSV write failed: %s", exc)

DEFAULT_BASE_URL = "http://localhost:11434"
DEFAULT_MODEL    = "qwen3.5:9b"


def encode_image(image_path: str) -> str:
    """
    Read an image file and return its base64-encoded string.

    Ollama vision API accepts images as base64 strings in the 'images' field
    of a user message. JPEG and PNG are supported.

    Raises FileNotFoundError if the path does not exist.
    """
    path = Path(image_path)
    if not path.exists():
        raise FileNotFoundError(f"Image not found: {image_path}")
    with open(path, "rb") as f:
        return base64.b64encode(f.read()).decode("utf-8")


def check_health(
    base_url: str = DEFAULT_BASE_URL,
    model: str    = DEFAULT_MODEL,
) -> bool:
    """
    Return True if Ollama is reachable and the specified model is available.

    Hits GET /api/tags and checks the returned model name list.
    Times out in 5s to avoid blocking startup on slow machines.
    """
    try:
        req = urllib.request.Request(
            f"{base_url}/api/tags",
            headers={"Accept": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            data = json.loads(resp.read().decode())

        available = [m["name"] for m in data.get("models", [])]
        if model in available:
            logger.info(f"Ollama healthy. Model '{model}' available at {base_url}.")
            return True

        logger.warning(
            f"Ollama is running but model '{model}' not found. "
            f"Available models: {available}. "
            f"Pull it with: ollama pull {model}"
        )
        return False

    except urllib.error.URLError as e:
        logger.error(f"Ollama unreachable at {base_url}: {e}. Start with: ollama serve")
        return False
    except Exception as e:
        logger.error(f"Ollama health check error: {e}")
        return False


def chat(
    messages: List[dict],
    model: str    = DEFAULT_MODEL,
    base_url: str = DEFAULT_BASE_URL,
    temperature: float = 0.7,
    num_predict: int   = 512,
    think: Optional[bool] = False,
    top_p: Optional[float] = 0.8,
    top_k: Optional[int] = 20,
    presence_penalty: Optional[float] = 1.5,
    num_ctx: Optional[int] = 8192,
) -> str:
    """
    POST /api/chat and return the assistant content string.

    Args:
        messages:    Conversation history in Ollama format (see module docstring).
        model:       Ollama model tag, e.g. "qwen3.5:9b".
        base_url:    Ollama server URL.
        temperature: Sampling temperature.
        num_predict: Maximum tokens to generate.
        think:       Thinking mode. DEFAULT False — Qwen3.5 thinking mode burns the
                     whole num_predict budget on <think> and never emits the JSON
                     action, so we disable it for this structured CodeAct task.
        top_p, top_k, presence_penalty: Qwen3.5 instruct (non-thinking) sampling
                     defaults (model card "Best Practices"). presence_penalty curbs
                     the endless-repetition failure mode.

    Returns:
        The assistant content string (thinking content excluded when think=False).

    Raises:
        RuntimeError: On HTTP errors or connection failures.
    """
    options: dict = {"temperature": temperature, "num_predict": num_predict}
    if num_ctx is not None:
        # Ollama default context is small (~4096); images cost ~1700 tokens each, so
        # a multi-image agent run evicts the system prompt. Widen it.
        options["num_ctx"] = num_ctx
    if top_p is not None:
        options["top_p"] = top_p
    if top_k is not None:
        options["top_k"] = top_k
    if presence_penalty is not None:
        options["presence_penalty"] = presence_penalty

    payload: dict = {
        "model":    model,
        "messages": messages,
        "stream":   False,
        "options":  options,
    }
    if think is not None:
        payload["think"] = think    # Ollama thinking-model toggle

    body = json.dumps(payload).encode("utf-8")
    req  = urllib.request.Request(
        f"{base_url}/api/chat",
        data    = body,
        headers = {"Content-Type": "application/json"},
        method  = "POST",
    )

    t0 = time.time()
    try:
        with urllib.request.urlopen(req, timeout=300) as resp:
            result = json.loads(resp.read().decode())
    except urllib.error.HTTPError as e:
        raise RuntimeError(
            f"Ollama HTTP {e.code} at {base_url}/api/chat. "
            f"Body: {e.read()[:200]}"
        ) from e
    except urllib.error.URLError as e:
        raise RuntimeError(
            f"Ollama connection failed at {base_url}: {e}. "
            "Is Ollama running? Try: ollama serve"
        ) from e
    except Exception as e:
        raise RuntimeError(f"Ollama chat error: {e}") from e

    elapsed    = round(time.time() - t0, 2)
    content    = result.get("message", {}).get("content", "")
    n_eval     = result.get("eval_count", 0)
    n_prompt   = result.get("prompt_eval_count", 0)
    total_dur  = result.get("total_duration", 0) / 1e9   # ns → s

    logger.info(
        f"Ollama chat | model={model} | prompt_tok={n_prompt} "
        f"| new_tok={n_eval} | wall={elapsed}s | model_time={total_dur:.1f}s"
    )
    logger.debug(f"Ollama raw response (first 200): {content[:200]}")

    _append_token_row(
        model=model,
        prompt_tokens=n_prompt,
        new_tokens=n_eval,
        wall_time_s=elapsed,
    )

    return content


DEFAULT_EMBED_MODEL = "nomic-embed-text"


# Embed models auto-provisioned in THIS process (so a fresh checkout pulls the
# model at most once, not on every embed call).
_PULLED_MODELS: set = set()


def pull_model(model: str, base_url: str = DEFAULT_BASE_URL, timeout: int = 90) -> bool:
    """
    Download `model` via Ollama's /api/pull (streams progress, blocks until done).
    Best-effort: returns True on success, False on any failure (never raises).

    This is what lets a teammate `git pull && run` the app WITHOUT a manual
    `ollama pull nomic-embed-text` — the first embedding auto-provisions the model.
    """
    logger.info(f"Ollama: model '{model}' not present — pulling it (one-time download)…")
    try:
        req = urllib.request.Request(
            f"{base_url}/api/pull",
            data    = json.dumps({"model": model, "stream": True}).encode("utf-8"),
            headers = {"Content-Type": "application/json"},
            method  = "POST",
        )
        last = None
        # stream=True emits NDJSON progress lines, so data keeps flowing and the
        # socket read never idles out mid-download; we watch for the final status.
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            for raw in resp:
                line = raw.decode().strip()
                if not line:
                    continue
                try:
                    obj = json.loads(line)
                except Exception:
                    continue
                if obj.get("error"):
                    logger.warning(f"Ollama pull '{model}' error: {obj['error']}")
                    return False
                last = obj.get("status", last)
        logger.info(f"Ollama pull '{model}': {last}")
        return last == "success"
    except Exception as e:
        logger.warning(
            f"Ollama auto-pull of '{model}' failed: {e}. Run `ollama pull {model}` manually."
        )
        return False


def _embed_once(text: str, model: str, base_url: str) -> List[float]:
    """One /api/embed call. Raises RuntimeError on failure (incl. model-not-pulled)."""
    payload = {"model": model, "input": text}
    body    = json.dumps(payload).encode("utf-8")
    req     = urllib.request.Request(
        f"{base_url}/api/embed",
        data    = body,
        headers = {"Content-Type": "application/json"},
        method  = "POST",
    )

    t0 = time.time()
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            result = json.loads(resp.read().decode())
    except urllib.error.HTTPError as e:
        raise RuntimeError(
            f"Ollama HTTP {e.code} at {base_url}/api/embed. Body: {e.read()[:200]}"
        ) from e
    except urllib.error.URLError as e:
        raise RuntimeError(
            f"Ollama connection failed at {base_url}: {e}. Is Ollama running? Try: ollama serve"
        ) from e
    except Exception as e:
        raise RuntimeError(f"Ollama embed error: {e}") from e

    embeddings = result.get("embeddings") or []
    if not embeddings or not embeddings[0]:
        raise RuntimeError(
            f"Ollama returned no embedding for model '{model}'. "
            f"Is it pulled? Try: ollama pull {model}"
        )

    elapsed = round(time.time() - t0, 2)
    vector  = embeddings[0]
    logger.info(f"Ollama embed | model={model} | dim={len(vector)} | wall={elapsed}s")
    return vector


def embed(
    text: str,
    model: str    = DEFAULT_EMBED_MODEL,
    base_url: str = DEFAULT_BASE_URL,
) -> List[float]:
    """
    POST /api/embed and return the embedding vector for a single text input.

    If the embed model simply isn't pulled yet, auto-provision it once (via
    pull_model) and retry — so the comparative-analysis feature works out of the
    box on a fresh checkout without a manual `ollama pull`. Raises RuntimeError on
    genuine failures (Ollama down, network, etc.).
    """
    try:
        return _embed_once(text, model, base_url)
    except RuntimeError as e:
        msg = str(e).lower()
        looks_missing = any(s in msg for s in ("not found", "no embedding", "is it pulled", "try pulling"))
        if looks_missing and model not in _PULLED_MODELS:
            _PULLED_MODELS.add(model)   # one auto-pull attempt per model per process
            if pull_model(model, base_url):
                return _embed_once(text, model, base_url)
        raise
