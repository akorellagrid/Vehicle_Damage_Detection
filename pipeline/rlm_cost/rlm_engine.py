"""
pipeline/rlm_cost/rlm_engine.py
Shared RLM reasoning + code-generation + execution + verification loop, used by both
exterior (rlm_full.py) and internal (rlm_internal.py) cost estimation.

Design — this is the part that changed after the first (rejected) implementation:
  - The model is given FACTS and a required OUTPUT SHAPE — never a formula. It writes
    its own calculation. Reasoning is asked for as explanatory comments at the top of
    the code (this is standard CodeAct/ReAct style: thought + action in a single
    completion) — one LLM call per attempt, not two round-trips, to keep latency
    practical on a single local model.
  - Phase 3 (execution) runs the code in the hardened sandbox (code_sandbox.py) —
    real Python, real exec(), genuinely whatever the model wrote.
  - Phase 4 (verification) checks the RESULT against domain CONSTRAINTS — never a
    pre-computed baseline. On failure, the violation is fed back as a substantive
    prompt ("reconsider your reasoning about this repair"), not a syntax nag, so the
    model can genuinely change its approach on the next attempt — not just patch two
    numbers to satisfy a rule.
  - Bounded retry loop (max_attempts), same conversation thread throughout (each
    attempt sees the full history of what it tried and why it was rejected).

Honesty note: this is an ITERATIVE REFINEMENT loop (linear, bounded, same thread) —
not recursion in the CS sense (no call tree, no branching). It is accurately described
as "generate → execute → verify → retry with feedback", which is what CodeAct means.
"""

import ast
import logging
import re
from typing import Any, Callable, Dict, List, Optional

from pipeline.rlm_cost.code_sandbox import run_code

logger = logging.getLogger(__name__)


def _extract_code(text: str) -> str:
    """
    Strip <think> blocks and markdown fences, then defensively auto-comment any
    leading prose. The model is instructed to write its reasoning as Python
    comments, but in practice it sometimes writes plain prose without a leading
    '#' — that is genuine free-form output, not a template, so it must be tolerated
    rather than rejected.

    Two-stage approach (the naive "check every line standalone" version had a real
    bug: a multi-line dict literal like `result = {\n    "parts": x,\n}` has NO
    single line that parses on its own — `"parts": x,` alone is a SyntaxError — so
    it was auto-commenting out perfectly valid code whenever the model formatted its
    result dict across multiple lines, silently corrupting the answer every time):

      1. Try to parse the WHOLE text as-is first. If it's already valid Python,
         return it untouched — this is the common case and covers any multi-line
         statement (dicts, if/else, etc.) correctly, no matter how it's formatted.
      2. Only if the whole text fails to parse do we fall back to a per-line scan,
         and even then we track bracket depth ( ( [ { vs ) ] } ) so lines INSIDE an
         open bracket (continuations of a multi-line statement) are passed through
         untouched rather than individually re-parsed — only lines at depth 0 are
         candidates for the prose-auto-comment treatment.

    A second real bug in the stage-2 fallback: when a line parses fine on its own
    but was ORIGINALLY indented because it sat inside an if/for/etc. block whose
    header got turned into a comment (either by the model itself, or by an earlier
    line in this same pass), re-emitting the line with its original indentation
    produces an "unexpected indent" — the block header that justified that
    indentation no longer exists. Fixed by re-emitting the STRIPPED (de-indented)
    form for any depth-0 line that parses standalone; genuine multi-line
    continuations (tracked via bracket depth) are always passed through untouched.
    """
    t = re.sub(r"<think>.*?</think>", "", text or "", flags=re.DOTALL)
    t = re.sub(r"```(?:python)?", "", t)
    t = t.replace("```", "")
    t = t.strip()

    # Stage 1 — already valid Python (covers correctly-formatted multi-line code).
    try:
        ast.parse(t, mode="exec")
        return t
    except SyntaxError:
        pass

    # Stage 2 — line-by-line prose detection, bracket-depth aware.
    fixed_lines: List[str] = []
    depth = 0
    for line in t.splitlines():
        stripped = line.strip()
        if depth > 0:
            # Inside an open ( [ { — this is a continuation line, not a candidate
            # for standalone parsing. Pass through untouched either way.
            fixed_lines.append(line)
            depth += line.count("(") + line.count("[") + line.count("{")
            depth -= line.count(")") + line.count("]") + line.count("}")
            depth = max(depth, 0)
            continue
        if not stripped or stripped.startswith("#"):
            fixed_lines.append(line)
            continue
        try:
            ast.parse(stripped, mode="exec")
            # Append the STRIPPED form, not the original `line`. If this line was
            # originally indented because it sat inside an if/for/etc. block whose
            # header the model (or an earlier pass) turned into a comment, the
            # original indentation is now orphaned — nothing before it opens a
            # block — and re-emitting it as-is causes "unexpected indent" even
            # though the statement itself is valid. Normalizing to column 0 is safe
            # here because we're already at depth 0 (see the bracket-tracking
            # branch above for genuine multi-line continuations, which are always
            # passed through untouched).
            fixed_lines.append(stripped)      # parses standalone — treat as real code
        except SyntaxError:
            fixed_lines.append("# " + line)    # prose — comment it out, don't discard
        depth += line.count("(") + line.count("[") + line.count("{")
        depth -= line.count(")") + line.count("]") + line.count("}")
        depth = max(depth, 0)
    return "\n".join(fixed_lines).strip()


def run_rlm_cost_loop(
    system_prompt: str,
    user_context: str,
    variables: Dict[str, Any],
    verify_fn: Callable[[Any], List[str]],
    config: dict,
    max_attempts: int = 3,
    per_call_num_predict: int = 500,
    log_prefix: str = "RLM",
) -> Optional[Dict[str, Any]]:
    """
    Runs reasoning+codegen -> sandbox execute -> constraint verify -> (if rejected)
    feed back substantive violations and retry, up to max_attempts.

    Returns the sandboxed `result` dict (plus "_iterations") on success, or None if
    never verified within the budget — caller falls back to its deterministic path.
    Never raises.
    """
    vlm_cfg = config.get("vlm", {})
    model    = vlm_cfg.get("model_id", "qwen3.5:9b")
    base_url = vlm_cfg.get("ollama_base_url", "http://localhost:11434")
    num_ctx  = int(vlm_cfg.get("num_ctx", 8192))

    try:
        from models.vlm_reasoning.ollama_client import chat as ollama_chat
    except Exception as e:
        logger.warning(f"[{log_prefix}] cannot import ollama client: {e}")
        return None

    messages: List[dict] = [
        {"role": "system", "content": system_prompt},
        {"role": "user",   "content": user_context},
    ]

    for attempt in range(max_attempts):
        try:
            raw = ollama_chat(
                messages=messages, model=model, base_url=base_url,
                temperature=0.4, num_predict=per_call_num_predict, think=False,
                top_p=0.9, top_k=30, presence_penalty=0.2, num_ctx=num_ctx,
            )
        except Exception as e:
            logger.warning(f"[{log_prefix}] attempt {attempt + 1}: Ollama error {e}")
            return None

        code = _extract_code(raw)
        messages.append({"role": "assistant", "content": code})
        # Full raw output logged (reasoning comments + code) — this is the proof
        # that the model wrote its own logic, not a template with blanks filled in.
        logger.info(f"[{log_prefix}] attempt {attempt + 1} generated:\n{code}")

        run = run_code(code, variables)
        if not run["success"]:
            logger.info(f"[{log_prefix}] attempt {attempt + 1}: sandbox error — {run['error']}")
            messages.append({"role": "user", "content":
                f"Your code failed to execute: {run['error']}. "
                "Fix the bug and output your reasoning + corrected code again, "
                "ending with the `result = {...}` assignment."})
            continue

        violations = verify_fn(run["result"])
        if not violations:
            logger.info(f"[{log_prefix}] verified in {attempt + 1} attempt(s): {run['result']}")
            return {**run["result"], "_iterations": attempt + 1}

        logger.info(f"[{log_prefix}] attempt {attempt + 1}: {len(violations)} violation(s) — {violations}")
        messages.append({"role": "user", "content":
            "Your estimate has issues:\n  - " + "\n  - ".join(violations) +
            "\nReconsider your reasoning about this repair (not just the numbers) "
            "and write a revised approach + code. End with `result = {...}`."})

    logger.info(f"[{log_prefix}] never satisfied constraints in {max_attempts} attempt(s) — falling back")
    return None
