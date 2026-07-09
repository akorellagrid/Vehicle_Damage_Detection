"""
pipeline/rlm_cost/rlm_decision.py
RLM repair-vs-replace decision via the VLM (text-only reasoning, one batched call).

The four RLM phases, mapped:
  Phase 1 — Reasoning:      the VLM reasons about each damaged part's repair economics.
  Phase 2 — "Code" (lite):  it emits a STRUCTURED decision {decision, complexity} per
                            part — a constrained form, NOT free-form Python. This is
                            the RLM-lite safety choice: the model decides, it does not
                            write the arithmetic.
  Phase 3 — Execution:      the backend (pipeline/repair_replace._rollup) executes the
                            deterministic cost formula on that decision. (caller side)
  Phase 4 — Synthesis:      the decision + reason are folded into the DamagePartEntry.
                            (caller side)

This module owns Phases 1-2 only. It never computes cost. It never raises — any failure
returns {} so the caller falls back to the deterministic rule table.
"""

import json
import logging
import re
from typing import Dict, List

logger = logging.getLogger(__name__)

_VALID_DECISION = {"repair", "replace"}
_VALID_COMPLEXITY = {"low", "medium", "high"}


_RLM_SYSTEM_PROMPT = """\
You are a senior motor-insurance repair estimator. For each damaged vehicle part you
are given, decide whether it should be REPAIRED or REPLACED, and how COMPLEX the job is.

Decide like a real estimator:
  • REPLACE when: the panel is folded/crumpled/torn beyond economical straightening,
    the part is structural/safety-critical and deformed, glass/lamp is broken, a part
    is missing, or repair labour would exceed a new part's cost.
  • REPAIR when: the damage is a dent, scratch, scuff, small crack, or light deformation
    that can be pulled, filled, welded, or refinished for less than a replacement.
  • COMPLEXITY: high = structural/alignment-sensitive/aluminium or multi-panel; medium =
    standard body panel work; low = cosmetic/refinish only.

You are ONLY deciding repair-vs-replace and complexity. You do NOT compute any cost or
price — the system does that afterwards from your decision.

Output ONLY this JSON (no markdown, no prose):
{
  "decisions": [
    {"part": "<part name exactly as given>",
     "decision": "repair" | "replace",
     "complexity": "low" | "medium" | "high",
     "reason": "one short clause"}
  ]
}
Return one object per part given. Nothing else."""


def _build_user_message(parts_damages: List[dict]) -> str:
    """Render the parts + their damages into a compact prompt block."""
    lines = ["Decide repair-vs-replace for each of these damaged parts:\n"]
    for pd in parts_damages:
        part = pd.get("part", "unknown")
        dmgs = pd.get("damages", [])
        dmg_str = ", ".join(
            f"{d.get('severity', 'minor')} {d.get('damage_type', 'damage')}"
            for d in dmgs
        ) or "damage"
        lines.append(f"  • {part}: {dmg_str}")
    lines.append('\nReturn the JSON with one decision per part.')
    return "\n".join(lines)


def _extract_json(text: str) -> dict:
    """Find the first balanced {...} object and parse it. Returns {} on failure."""
    depth = 0
    start = -1
    for i, c in enumerate(text):
        if c == "{":
            if depth == 0:
                start = i
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0 and start >= 0:
                try:
                    return json.loads(text[start:i + 1])
                except Exception:
                    start = -1
    return {}


def decide_all_parts(parts_damages: List[dict], config: dict) -> Dict[str, dict]:
    """
    ONE batched RLM call: reason about repair-vs-replace for every damaged part.

    Args:
        parts_damages: [{"part": str, "damages": [{"damage_type", "severity"}, ...]}, ...]
        config:        global config dict (reads vlm.* for the Ollama model + rlm.*)

    Returns:
        {part_name: {"decision": "repair"|"replace", "complexity": str, "reason": str}}
        Empty dict {} on any failure → caller falls back to the deterministic rules.
        Never raises.
    """
    if not parts_damages:
        return {}

    vlm_cfg = config.get("vlm", {})
    rlm_cfg = config.get("rlm", {})
    model    = vlm_cfg.get("model_id", "qwen3.5:9b")
    base_url = vlm_cfg.get("ollama_base_url", "http://localhost:11434")
    temperature = float(rlm_cfg.get("temperature", 0.3))
    max_tokens  = int(rlm_cfg.get("max_new_tokens", 700))
    num_ctx     = int(vlm_cfg.get("num_ctx", 8192))

    valid_parts = {str(pd.get("part", "")).strip() for pd in parts_damages}

    try:
        from models.vlm_reasoning.ollama_client import chat as ollama_chat
        raw = ollama_chat(
            messages=[
                {"role": "system", "content": _RLM_SYSTEM_PROMPT},
                {"role": "user",   "content": _build_user_message(parts_damages)},
            ],
            model=model,
            base_url=base_url,
            temperature=temperature,
            num_predict=max_tokens,
            think=False,
            top_p=0.9,
            top_k=20,
            presence_penalty=0.0,
            num_ctx=num_ctx,
        )
    except Exception as e:
        logger.warning(f"[RLM] Ollama call failed: {e} — falling back to rule table")
        return {}

    clean = re.sub(r"<think>.*?</think>", "", raw or "", flags=re.DOTALL).strip()
    parsed = _extract_json(clean)
    decisions = parsed.get("decisions", []) if isinstance(parsed, dict) else []
    if not isinstance(decisions, list) or not decisions:
        logger.warning("[RLM] unparseable / empty decision output — falling back to rule table")
        return {}

    out: Dict[str, dict] = {}
    for d in decisions:
        if not isinstance(d, dict):
            continue
        part = str(d.get("part", "")).strip()
        decision = str(d.get("decision", "")).strip().lower()
        complexity = str(d.get("complexity", "medium")).strip().lower()
        reason = str(d.get("reason", "")).strip()
        # Validate against the same vocabulary the rest of the pipeline uses.
        if part not in valid_parts:
            continue
        if decision not in _VALID_DECISION:
            continue
        if complexity not in _VALID_COMPLEXITY:
            complexity = "medium"
        out[part] = {
            "decision": decision,
            "complexity": complexity,
            "reason": reason or f"RLM: {decision}",
        }

    logger.info(
        f"[RLM] decided {len(out)}/{len(parts_damages)} part(s): "
        + ", ".join(f"{p}={v['decision']}" for p, v in out.items())
    )
    return out
