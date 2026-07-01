"""
pipeline/incident_match.py

Claimant incident summary → damage corroboration (story verification).

A TEXT-ONLY layer that runs AFTER the vision pipeline has produced a damage list.
It scores how well the detected damage corroborates the claimant's free-text
incident description (0-100), judges whether the EXTENT is physically plausible,
and maps that to a verdict tier the backend uses to soft-flag the claimant or
force human escalation.

It is fraud/consistency triage — does the picture match the story?

Two independent judgments:
  1. CONSISTENCY  — does the location/type of damage match the described cause?
  2. FEASIBILITY  — is the magnitude/severity plausible for that cause?

Design contract:
  - The MODEL only scores; the BACKEND decides the verdict tier (deterministic,
    config thresholds). Keeps the action auditable and tunable.
  - Opt-in + fail-open: empty description → None; LLM/parse error → None. It NEVER
    blocks or crashes the pipeline. Absence ≠ failure.
  - One stateless call per claim (not per damage). Deterministic sampling
    (temp 0, top_k 1) so the same claim audits identically.
  - No image is sent — it reasons over the already-extracted damage list only.
"""

from __future__ import annotations

import json
import logging
import re
from typing import List, Optional

from models.vlm_reasoning.ollama_client import chat as ollama_chat

logger = logging.getLogger(__name__)

_FEASIBILITY_ENUM = ("plausible", "implausible", "uncertain")
_MAX_DISCREPANCIES = 8


# ── Damage summary (prompt input) ──────────────────────────────────────────────

def _summarize(damages: List[dict]) -> str:
    """Render the detected damage list as bullet lines for the prompt."""
    lines: List[str] = []
    for d in damages:
        damage   = str(d.get("damage") or d.get("damage_type") or "damage").replace("_", " ")
        part     = str(d.get("part", "unknown")).replace("_", " ")
        severity = str(d.get("severity", "")).replace("_", " ").strip()
        prefix   = f"{severity} ".lstrip()
        lines.append(f"  - {prefix}{damage} on {part}".replace("  ", " ").rstrip())
    if not lines:
        return "  - (no visible damage detected)"
    return "\n".join(lines)


# ── Prompt (text-only, no image) ───────────────────────────────────────────────

_AUDIT_PROMPT = """You are auditing a vehicle insurance claim for consistency. You are given the claimant's incident description and the list of damage the system actually detected on the car.

Claimant's incident description:
"{description}"

Damage detected on the vehicle:
{damage_summary}

Judge two things from TEXT ALONE (do not assume damage that is not listed):
  1. CONSISTENCY — does the detected damage match what the described incident would cause?
  2. FEASIBILITY — is the EXTENT/severity physically plausible for the described cause?

Output ONLY this JSON:
{{
  "match_score": 0,
  "feasibility": "plausible | implausible | uncertain",
  "reasoning": "one or two sentences",
  "discrepancies": ["specific mismatches; [] if none"]
}}
match_score: 0-100 (100 = fully matches; 0 = contradicts)."""


def _strip_think(text: str) -> str:
    return re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL | re.IGNORECASE)


def _extract_json(text: str) -> Optional[dict]:
    """Regex-extract the first {...} object and json.loads it. None on failure."""
    text = _strip_think(text).strip()
    text = re.sub(r"^```json\s*", "", text, flags=re.MULTILINE)
    text = re.sub(r"^```\s*$", "", text, flags=re.MULTILINE).strip()
    start = text.find("{")
    if start < 0:
        return None
    depth = 0
    for i in range(start, len(text)):
        if text[i] == "{":
            depth += 1
        elif text[i] == "}":
            depth -= 1
            if depth == 0:
                try:
                    return json.loads(text[start:i + 1])
                except Exception:
                    return None
    return None


# ── Public entry point ──────────────────────────────────────────────────────────

def evaluate_incident(
    description: Optional[str],
    damages: List[dict],
    config: dict,
) -> Optional[dict]:
    """
    Score how well the detected damage corroborates the claimant's incident
    description, and map it to a verdict tier.

    Args:
        description: claimant free text. Empty/None → returns None (opt-in).
        damages:     [{damage|damage_type, part, severity}, ...] (detected/unified).
        config:      global config dict (reads `incident_match` + `vlm` blocks).

    Returns:
        IncidentAssessment-shaped dict, or None (never raises).
    """
    if not description or not description.strip():
        return None

    vlm_cfg = config.get("vlm", {})
    inc_cfg = config.get("incident_match", {})
    pass_t  = int(inc_cfg.get("pass_threshold", 75))
    fail_t  = int(inc_cfg.get("fail_threshold", 40))

    prompt = _AUDIT_PROMPT.format(
        description=description.strip(),
        damage_summary=_summarize(damages),
    )

    try:
        raw = ollama_chat(
            messages=[{"role": "user", "content": prompt}],
            model=vlm_cfg.get("model_id", "qwen3.5:9b"),
            base_url=vlm_cfg.get("ollama_base_url", "http://localhost:11434"),
            temperature=0.0,
            num_predict=400,
            think=False,
            top_p=1.0,
            top_k=1,
            presence_penalty=0.0,
            num_ctx=int(vlm_cfg.get("num_ctx", 8192)),
        )
    except Exception as e:
        logger.warning(f"incident_match: LLM call failed, skipping ({e})")
        return None

    parsed = _extract_json(raw)
    if not parsed or "match_score" not in parsed:
        logger.warning("incident_match: unparseable response or missing match_score — skipping")
        return None

    # Clamp + validate.
    try:
        score = int(round(float(parsed.get("match_score", 0))))
    except (TypeError, ValueError):
        logger.warning("incident_match: non-numeric match_score — skipping")
        return None
    score = max(0, min(100, score))

    feasibility = str(parsed.get("feasibility", "uncertain")).strip().lower()
    if feasibility not in _FEASIBILITY_ENUM:
        feasibility = "uncertain"

    reasoning = str(parsed.get("reasoning", "")).strip()

    discrepancies = parsed.get("discrepancies", [])
    if not isinstance(discrepancies, list):
        discrepancies = []
    discrepancies = [str(d).strip() for d in discrepancies if str(d).strip()][:_MAX_DISCREPANCIES]

    # Verdict tiering — BACKEND-decided, NOT the model. An implausible extent caps
    # the tier at minor_mismatch even on a high score (right story, wrong magnitude).
    if score >= pass_t:
        verdict = "minor_mismatch" if feasibility == "implausible" else "pass"
    elif score >= fail_t:
        verdict = "minor_mismatch"
    else:
        verdict = "fail"

    return {
        "provided":      True,
        "match_score":   score,
        "verdict":       verdict,
        "feasibility":   feasibility,
        "reasoning":     reasoning,
        "discrepancies": discrepancies,
        "user_flag":     verdict == "minor_mismatch",
        "escalated":     verdict == "fail",
    }
