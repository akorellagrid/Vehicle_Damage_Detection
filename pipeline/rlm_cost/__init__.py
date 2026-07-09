"""
pipeline/rlm_cost/
RLM (Recursive Language Model) cost package — fully isolated.

Three entry points:
  decide_all_parts()        — batched repair-vs-replace reasoning (all exterior
                               parts, one call). Cost arithmetic untouched.
  compute_cost_rlm()         — EXTERIOR part cost. The model reasons about the
                               repair and WRITES its own Python to compute it (no
                               formula is handed to it) — see rlm_full.py.
  compute_internal_cost_rlm() — INTERNAL (hidden) component cost, same reasoning +
                               code-gen pattern, scoped to cost only — probability
                               stays the deterministic noisy-OR model. See
                               rlm_internal.py.

All three run through the shared reasoning->codegen->execute->verify->retry loop in
rlm_engine.py: generate+execute in a hardened sandbox (code_sandbox.py), verify by
domain CONSTRAINTS (constraints.py) — never a pre-computed baseline — and retry with
substantive feedback on failure, up to a bounded attempt count.

Toggles: configs/global_config.yaml → rlm.enabled, rlm.mode, rlm.apply_to_internal.
Delete this package and set rlm.enabled=false → the pipeline reverts to the
deterministic replace_score rules / internal_cost_breakdown with zero other changes.
"""

from pipeline.rlm_cost.rlm_decision import decide_all_parts
from pipeline.rlm_cost.rlm_full import compute_cost_rlm
from pipeline.rlm_cost.rlm_internal import compute_internal_cost_rlm

__all__ = ["decide_all_parts", "compute_cost_rlm", "compute_internal_cost_rlm"]
