# RLM (Recursive Language Model) Cost Reasoning — Implementation Guide

> Audience: an engineer replicating this on a different checkout / machine.
> Everything here reflects the code as it actually runs today (verified with a
> live end-to-end pipeline run, not just unit tests). No aspirational content.

---

## 1. What RLM Actually Is Here (and isn't)

The magazine/architecture diagram this project is matched against defines RLM as:

```
Phase 1 Reasoning → Phase 2 Code Generation → Phase 3 Sandboxed Execution → Phase 4 Synthesis
```
in an iterative/recursive loop.

This is genuinely implemented as:

1. **Reasoning + Code Generation are one LLM call** (CodeAct/ReAct style — the
   model outputs reasoning as Python comments immediately followed by its own
   Python code in the same completion). This is a latency decision, not a
   shortcut: a single local 9B model on one Mac cannot afford two round-trips
   per part.
2. **Execution** is real `exec()` of the model's own code in a hardened AST
   sandbox — never a fill-in-the-blank template. The model decides the
   variables, the arithmetic, the structure.
3. **Synthesis (verification)** checks the *result* against domain
   **constraints** (plausibility rules), never against a pre-computed
   deterministic baseline. Baseline-anchored verification would make the loop
   circular (the "RLM" would just be reproducing the rule table it's supposed
   to replace) — this was explicitly caught and rejected during development.
4. **Iteration** is a bounded, linear retry loop (`max_attempts`, same
   conversation thread, full history retained) — **not** recursion in the CS
   call-tree/branching sense. This is called out honestly in code comments.
   Accurate description: "generate → execute → verify → retry-with-feedback."

### First implementation attempt (rejected — for context)

The first "full mode" build gave the model a **fixed 7-line formula** with only
`body_hours` / `refinish_hours` as blanks to fill. That is not RLM — the model
never reasoned about or wrote the calculation itself. It was caught during
review and rebuilt from scratch to the design above. If you're replicating
this, do not regress to that pattern — the whole point is the model owns the
calculation, not just two numbers inside someone else's formula.

---

## 2. Two Independent RLM Applications

| Scope | Module | What's reasoned | What's NOT touched |
|---|---|---|---|
| Exterior parts (repair/replace decision) | `rlm_decision.py` | repair vs. replace + complexity, per part, one batched call | cost arithmetic (deterministic `_rollup` unless full mode overrides) |
| Exterior parts (full cost) | `rlm_full.py` | the entire cost calculation — parts/labour/paint/hours | nothing; this is the terminal cost when it succeeds |
| Internal/hidden components (cost only) | `rlm_internal.py` | repair cost for a component that already survived the confidence threshold | **probability/likelihood** — stays the deterministic noisy-OR model in `internal_damage_db.py`. RLM is never allowed to second-guess whether a hidden component is damaged, only what it costs to fix if it is. |

Both exterior and internal RLM share the same engine (`rlm_engine.py`),
sandbox (`code_sandbox.py`), and verification pattern (`constraints.py`) —
only the system prompt, input facts, and constraint bands differ.

---

## 3. File Map

```
pipeline/rlm_cost/
├── __init__.py        exports decide_all_parts, compute_cost_rlm, compute_internal_cost_rlm
├── rlm_engine.py       shared reasoning→codegen→execute→verify→retry loop (Phase 1-4 driver)
├── code_sandbox.py     Phase 3 — hardened AST-screened Python executor
├── constraints.py      Phase 4 — check_constraints() (exterior), check_internal_constraints() (internal)
├── rlm_decision.py     exterior repair-vs-replace decision (Phase 1-2 only, structured JSON not free code)
├── rlm_full.py         exterior FULL cost — model writes its own cost code
└── rlm_internal.py     internal/hidden component cost — model writes its own cost code
```

Wired in from:
- `backend/app/temporal/activities/vlm_loop.py` — `finalize_report_activity`,
  the **actual live path** for single-image claims. Calls `decide_all_parts`
  and (if `rlm.mode == "full"`) `compute_cost_rlm` per part.
- `pipeline/orchestrator.py` — `_compute_internal_damage(...)`, called by
  **both** the single-image path (via `vlm_loop.py`) and the multi-view
  orchestrator path. Calls `compute_internal_cost_rlm` per surviving internal
  component.
- `backend/app/temporal/workflows/claim_assessment.py` — `finalize_report_activity`
  timeout bumped `120s → 240s` because genuine per-part reasoning+codegen is
  slower than a fixed formula (see §7).

---

## 4. Phase-by-Phase Mechanics

### Phase 1 + 2 — Reasoning + Code Generation (`rlm_engine.py::run_rlm_cost_loop`)

One Ollama chat call per attempt. The system prompt (different per scope, see
§5) gives the model:
- **FACTS only** as pre-defined variables (real prices/rates from `labor_db`
  or live-scraped prices — never a formula).
- A **required output shape**: `result = {...}` dict with specific keys.
- Explicit instruction: write 2-4 lines of reasoning **as Python comments**,
  then write your own code.

```python
raw = ollama_chat(
    messages=messages, model=model, base_url=base_url,
    temperature=0.4, num_predict=per_call_num_predict, think=False,
    top_p=0.9, top_k=30, presence_penalty=0.2, num_ctx=num_ctx,
)
```
`think=False` is critical — same reason as the main VLM loop: thinking mode
burns the whole token budget on `<think>` and never emits code.

**Code extraction (`_extract_code`)** strips `<think>` blocks and markdown
fences, then defensively walks each line: if a line fails `ast.parse(line,
mode="exec")` and isn't already a `#` comment, it gets auto-prefixed with `#`.

> **Why this exists (real bug, not defensive coding for its own sake):**
> during live testing the model sometimes writes its opening reasoning as
> plain prose without a leading `#` (e.g. `This is a replacement job for a
> rear windshield...` as line 1, no comment marker). That is genuine free-form
> output — not a bug in the model's task-following, and it must be tolerated,
> not rejected. Un-prefixed prose fails `ast.parse` as a standalone statement
> (real code always parses fine and passes through untouched), so it gets
> auto-commented. This was caught and fixed via live testing.

The full raw model output (reasoning + code, verbatim) is logged at INFO —
this is the audit trail proving the model is actually reasoning per-call, not
templating. Example from a real run (`rear_windshield`, attempt 1 — this one
actually failed and shows the model debating itself mid-comment):

```
# This is a replacement job for a rear windshield with severe shattering...
parts_cost = int(parts_price * 1.0)
labour_hours = 0.5
body_rate_used = body_rate * (typical_body_hours / typical_body_hours) if typical_body_hours > 0 else 0
paint_cost = int(material_rate * refinish_hours) + int(body_rate * labour_hours) if decision == 'replace' ...
# Correction based on strict "repair vs replace" logic provided in facts:
# ...
```
→ `NameError: name 'refinish_hours' is not defined` (the model referenced a
variable it never assigned). The sandbox caught it, the error was fed back
verbatim, and attempt 2 fixed it and verified. **A template cannot produce a
`NameError`** — this is direct evidence the code is genuinely model-authored.

### Phase 3 — Sandboxed Execution (`code_sandbox.py::run_code`)

```python
_FORBIDDEN_NODES = (
    ast.Import, ast.ImportFrom, ast.With, ast.AsyncWith, ast.Lambda,
    ast.Global, ast.Nonlocal, ast.While,
    ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef,
)
_FORBIDDEN_NAMES = frozenset({
    "open", "exec", "eval", "compile", "__import__", "getattr", "setattr",
    "delattr", "globals", "locals", "vars", "input", "help", "exit", "quit",
    "os", "sys", "subprocess", "socket", "requests", "importlib", "builtins",
})
_TIMEOUT_S = 8.0
```
Flow: AST pre-screen (rejects forbidden nodes/names/dunder access) →
`exec(compile(code, ...), safe_globals, box)` in a daemon thread with an 8s
join timeout → expects `box["result"]` to exist. Returns
`{"success": bool, "result": Any, "error": str}`, never raises.

`_SAFE_BUILTINS` allowlist: `min, max, abs, round, sum, int, float, len,
sorted, range, dict, list, tuple, True, False, None` — plain arithmetic and
straight-line/for-loop code only. No imports, no file/network access, no
function or class defs, no `while` (bounded loops only), no dunder escapes.

This is a **best-effort MVP sandbox**, not OS-level isolation — acceptable
because RLM only ever computes arithmetic over injected numbers, never touches
real files/network from inside the sandboxed code.

### Phase 4 — Constraint Verification (`constraints.py`) — no baseline, ever

This is the piece that makes the loop non-circular. Two constraint sets:

**Exterior (`check_constraints(result, reference_parts_price, decision)`)**
| Code | Rule |
|---|---|
| C1 | result is a dict with numeric parts/labour/paint/total |
| C2 | `parts+labour+paint == total` (±1 rupee) |
| C3 | all values ≥ 0, total > 0 |
| C4 | total within ₹500–₹500,000 |
| C5 | **parts anchor**: on replace, parts within ±30% of the reference (live-scrape/labor_db) part price; on repair, parts ≤ 40% of reference |
| C6 | total ≤ 8× the reference part price |
| C7 | body_hours within 0.3–40 |
| C8 | refinish_hours within 0–20 |

**Internal (`check_internal_constraints(result, category, reference_cost_min, reference_cost_max)`)**
| Code | Rule |
|---|---|
| I1 | result is a dict with numeric parts/labour/total |
| I2 | `parts+labour == total` (±1 rupee) |
| I3 | all values ≥ 0, total > 0 |
| I4 | total within the category plausibility band |
| I5 | parts within 10%-400% of the reference midpoint |
| I6 | labour_hours within category-appropriate bounds |

Category bands (`_CATEGORY_BANDS`), derived from the real spread of
`INTERNAL_COMPONENT_DB` raw costs:
```python
{"structural": (4000, 80000), "core": (1500, 50000),
 "bracket": (400, 15000), "trim": (150, 5000)}
```

**The only external anchor is a reference price** (from `labor_db` /
live-scrape for exterior, from `internal_damage_db` for internal) used as a
*loose sanity band*, not a target to match. The model has real latitude
within that band — it is not being steered to reproduce a specific number.

On violation, `run_rlm_cost_loop` feeds back **substantive text**, not a
syntax nag:
```
"Your estimate has issues:\n  - <violation 1>\n  - <violation 2>\n"
"Reconsider your reasoning about this repair (not just the numbers) "
"and write a revised approach + code. End with `result = {...}`."
```
This is what makes retries meaningful — the model is asked to reconsider its
approach, not just patch two numbers to dodge a rule.

On sandbox failure, the feedback is the raw exception:
```
f"Your code failed to execute: {run['error']}. Fix the bug and output your "
"reasoning + corrected code again, ending with the `result = {...}` assignment."
```

If `max_attempts` is exhausted without a passing result, `run_rlm_cost_loop`
returns `None` and the caller falls back to its deterministic path — never
raises, never blocks the report.

---

## 5. The Three System Prompts

### 5a. `rlm_decision.py` — repair vs. replace (structured, not free code)

This is intentionally **not** free-form code generation — it's Phase 1-2 in a
constrained JSON form (`{"decisions": [{"part", "decision", "complexity",
"reason"}, ...]}`), one batched call for *all* damaged parts at once. This is
the RLM-lite safety choice for the decision axis: the model decides, the
backend (`repair_replace._rollup`) still executes the deterministic cost
formula on top of that decision (Phase 3-4 happen in the caller, using the
existing rule-based cost math — this module never computes cost).

### 5b. `rlm_full.py` — `_EXTERIOR_SYSTEM` (exterior cost, free-form code)

Facts given: `parts_price, body_rate, paint_rate, material_rate,
repair_parts_factor, difficulty, decision, damage_type, severity,
typical_body_hours, typical_refinish_hours`.

No formula. Required output:
```python
result = {"parts": <int INR>, "labour": <int INR>, "paint": <int INR>,
          "total": <int INR>, "body_hours": <float>, "refinish_hours": <float>}
```
Bounds stated in-prompt (mirrors C7/C8): body_hours ∈ [0.3, 40], refinish_hours ∈ [0, 20].

### 5c. `rlm_internal.py` — `_INTERNAL_SYSTEM` (internal cost, free-form code, cost-only scope)

Facts given: `reference_cost_min, reference_cost_max, category, damage_type,
severity`. Explicitly no formula. Required output:
```python
result = {"parts": <int INR>, "labour": <int INR>, "total": <int INR>,
          "labour_hours": <float>}
```
The docstring in this file is explicit about scope: *"Scope is COST ONLY —
probability/confidence stays the deterministic noisy-OR model... RLM here
only reasons about repair cost GIVEN a component has already survived the
confidence threshold."* If you extend this, do not let it touch
`base_likelihood()` / `combine_noisy_or()` in `internal_damage_db.py`.

Keep vocabulary in sync: if you add a `category` value, you must add a
matching entry to `_CATEGORY_BANDS` in `constraints.py` or it silently falls
back to `_DEFAULT_INTERNAL_BAND = (400, 30000)`.

---

## 6. Wiring — Exterior (`vlm_loop.py::finalize_report_activity`)

```python
_rlm_enabled = bool(cfg.get("rlm", {}).get("enabled", False))
_rlm_mode    = str(cfg.get("rlm", {}).get("mode", "decision")).lower()

if _rlm_enabled and by_part:
    _rlm_decisions = decide_all_parts(_parts_damages, cfg)   # one batched call

for part, items in by_part.items():
    pa = assess_part(part, dmgs, decision_override=_rlm_decisions.get(part))
    # ... live pricing override (see LIVE_PRICING_IMPLEMENTATION.md) sets
    # pa["cost_min"/"cost_max"/"pricing_source"] BEFORE RLM full mode runs,
    # so RLM's C5 parts anchor uses the freshest available reference price.

    if _rlm_enabled and _rlm_mode == "full":
        _ref_price = (live price midpoint) or (labor_db.parts_price)
        _rlm_c = compute_cost_rlm(
            part=part, decision=pa["decision"], part_static=lookup_part_labor(part),
            rates=cost_yaml["rates"], reference_parts_price=_ref_price,
            repair_parts_factor=cost_yaml["repair_parts_factor"],
            estimate_band=cost_yaml["estimate_band"], config=cfg,
            damage_type=dmgs[0]["damage_type"], severity=pa["severity"])
        if _rlm_c:
            pa["cost_min"], pa["cost_max"] = _rlm_c["cost_min"], _rlm_c["cost_max"]
            pa["pricing_source"] = "rlm"
            pa["reason"] = _rlm_c["reason"]
            # breakdown reconciled from RLM's own parts/labour/paint/hours
```

Key point: **RLM's reference price comes from whatever pricing source already
won** (live-scrape > cache > cost_db/labor_db) — RLM and live pricing compose,
they don't compete. If `rlm.mode == "decision"` (not `"full"`), only the
repair/replace call runs and cost math stays fully deterministic.

## 7. Wiring — Internal (`orchestrator.py::_compute_internal_damage`)

Called from both the single-image path (`vlm_loop.py` imports and calls this
exact function) and the multi-view orchestrator path — one edit covers both.

```python
_rlm_cfg = config.get("rlm", {})
_rlm_internal_enabled = bool(_rlm_cfg.get("enabled", False)) and bool(_rlm_cfg.get("apply_to_internal", False))
_rlm_int_budget_s = float(_rlm_cfg.get("internal_time_budget_s", 60.0))
_rlm_int_t_start = time.monotonic()

# inside the per-component loop, AFTER live-pricing override:
_rlm_int_budget_left = _rlm_int_budget_s - (time.monotonic() - _rlm_int_t_start)
if _compute_internal_rlm is not None and _rlm_int_budget_left > 0:
    _cat = component_category(comp)          # "structural"|"core"|"bracket"|"trim"
    _rc = _compute_internal_rlm(
        component=comp, category=_cat,
        reference_cost_min=_raw_min, reference_cost_max=_raw_max,
        damage_type=lookup_internal_cost(comp)["damage_type"],
        severity=owner_sev, config=config)
    if _rc:
        _raw_min, _raw_max = _rc["cost_min"], _rc["cost_max"]
        _price_src = "rlm"
        rr["reason"] = _rc["reason"]
elif _rlm_int_budget_left <= 0:
    logger.info(f"[RLM-INTERNAL] time budget exhausted — {comp} using internal_db cost")
```

`component_category()` was extracted out of `base_likelihood()` in
`internal_damage_db.py` specifically so it could be reused here — the same
category classification drives both the probability prior (unchanged) and the
RLM cost band (new), without RLM touching the probability path itself.

The hard time budget (`internal_time_budget_s`, default 60s) exists because a
single exterior finding can implicate 10-12 internal candidates — without a
cap, internal RLM alone could blow the `finalize_report_activity` timeout.

---

## 8. Config — `configs/global_config.yaml`

```yaml
rlm:
  enabled: true          # master switch. false → 100% original deterministic behavior.
  mode: "full"           # "decision" = repair/replace reasoning only, deterministic cost math
                          # "full"     = model also writes its own cost code (exterior)
  temperature: 0.3       # decision-mode batched call
  max_new_tokens: 700    # decision-mode batched call
  max_attempts: 3        # full-mode reasoning+codegen retries before fallback (exterior)
  apply_to_internal: false      # opt-in: internal components also get RLM cost reasoning
  internal_max_attempts: 2      # fewer attempts than exterior — keep it fast
  internal_time_budget_s: 60    # hard wall-clock cap on TOTAL internal-RLM time per report
```

Reverting fully: set `rlm.enabled: false`. Every call site checks this flag
first and falls straight to the pre-existing deterministic paths
(`repair_replace._rollup` for exterior, `internal_cost_breakdown` for
internal) — no other code changes needed.

Temporal timeout (`backend/app/temporal/workflows/claim_assessment.py`,
`finalize_report_activity`): bumped `120s → 240s`. Genuine per-part
reasoning+codegen (~10-15s/call, up to `max_attempts` retries each) needs more
headroom than a fixed-template lookup did. If you re-enable `apply_to_internal`
by default, also re-check this timeout against your `internal_time_budget_s`.

---

## 9. Model / Latency

- Same model as the vision brain: `qwen3.5:9b` via Ollama — **not** a second
  model. This was a deliberate choice to avoid RAM pressure on a single
  16GB Mac running everything (VLM detection + RLM reasoning) locally.
- `think: false` on every RLM call (same reasoning as the main VLM loop).
- Observed live latency (real pipeline run, 4 exterior parts): ~8-12s/part for
  a 1-attempt success, ~24s for the 2-attempt retry case. Total finalize step
  for 4 parts: ~60s, well inside the 240s activity timeout.
- Internal RLM is comparably fast per component (~5-9s) but is capped by
  `internal_time_budget_s` regardless of how many components are implicated.

---

## 10. Verified Live (real pipeline run, not just unit tests)

Ran a real image through `/assess` → Temporal workflow → `finalize_report_activity`
end to end. Results (job completed in ~2.5 min, `AUTO_APPROVED`):

```
[RLM] decided 4/4 part(s): front_right_window=replace, rear_windshield=replace,
                            roof_panel=repair, front_right_door=repair
[RLM-EXT:front_right_window] verified in 1 attempt(s)
[RLM-EXT:rear_windshield]    attempt 1: sandbox error — NameError: name 'refinish_hours' is not defined
[RLM-EXT:rear_windshield]    verified in 2 attempt(s)   ← self-corrected after real feedback
[RLM-EXT:roof_panel]         verified in 1 attempt(s)
[RLM-EXT:front_right_door]   verified in 1 attempt(s)
```
All 4 `damage_part_map` entries carried `"pricing_source": "rlm"` and a
`decision_reason` like `"[RLM] repair — 6.0h body + 3.0h paint
(model-reasoned), verified by constraints in 1 iteration(s)"`. No crash, no
fallback, no timeout.

---

## 11. Known Real Bugs Found & Fixed (keep these fixes if replicating)

1. **Prose without `#` breaks the sandbox parser.** The model sometimes opens
   with plain-text reasoning, no leading `#`. Fixed by the defensive
   auto-comment pass in `_extract_code()` (§4, Phase 1+2). Without this fix,
   any un-prefixed reasoning line causes an immediate `ast.parse` SyntaxError
   and wastes an attempt.
2. **Float precision leaking into user-facing text.** `refinish_hours:
   2.8000000000000003` leaked into the `reason` string because rounding was
   applied to the stored dict value but the f-string used the raw unrounded
   variable. Fixed by rounding `body_hours`/`refinish_hours`/`labour_hours`
   at the point of variable assignment, **before** building the reason string
   — in both `rlm_full.py` and `rlm_internal.py`.

---

## 12. Replicating on a Fresh System — Checklist

1. Copy `pipeline/rlm_cost/` wholesale (6 files + `__init__.py`).
2. Ensure `models/vlm_reasoning/ollama_client.py::chat()` exists with the same
   signature (`messages, model, base_url, temperature, num_predict, think,
   top_p, top_k, presence_penalty, num_ctx`) — `rlm_engine.py` imports it.
3. Ensure Ollama is running locally with `qwen3.5:9b` pulled — no separate
   model needed.
4. Add the `rlm:` block to `configs/global_config.yaml` (§8).
5. Wire `decide_all_parts` / `compute_cost_rlm` into your cost-finalization
   activity (mirror §6) and `compute_internal_cost_rlm` into your internal
   damage stage (mirror §7) — both fail-open by design, so a partial/broken
   wiring degrades to deterministic cost, not a crash.
6. If using Temporal, bump the relevant activity's `start_to_close_timeout`
   to account for per-part reasoning+codegen latency (§8/§9).
7. Test the sandbox in isolation first (`code_sandbox.run_code`) before
   wiring the full loop — confirms your Python version's `ast` module behaves
   the same (this was built/tested on Python 3.10, matching the project's
   hard requirement).
