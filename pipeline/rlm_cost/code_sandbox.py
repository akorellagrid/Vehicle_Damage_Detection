"""
pipeline/rlm_cost/code_sandbox.py
Hardened Python executor for RLM-generated cost code (Phase 3: Execution).

Runs LLM-written arithmetic in a locked-down environment:
  • AST pre-screen: rejects imports, dunder access, and dangerous calls
    (open/exec/eval/__import__/compile/getattr/...) BEFORE running anything.
  • Restricted globals: only the injected data + a tiny safe-builtins set (math ops).
    No file, no network, no os, no import.
  • Thread timeout: best-effort cap so a runaway loop cannot hang the pipeline.

Returns a plain dict {success, result, error} — never raises.

SECURITY NOTE: this is a best-effort sandbox suitable for a local MVP. It blocks the
common escape vectors but is NOT a substitute for OS-level isolation (containers/seccomp)
in production. RLM here only ever computes arithmetic over injected numbers.
"""

import ast
import logging
import threading
from typing import Any, Dict

logger = logging.getLogger(__name__)

# Only these names may be called/used. Everything else is blocked at AST time.
_SAFE_BUILTINS: Dict[str, Any] = {
    "min": min, "max": max, "abs": abs, "round": round, "sum": sum,
    "int": int, "float": float, "len": len, "sorted": sorted,
    "range": range, "dict": dict, "list": list, "tuple": tuple,
    "True": True, "False": False, "None": None,
}

# AST node types that are outright forbidden.
_FORBIDDEN_NODES = (
    ast.Import, ast.ImportFrom,       # no imports
    ast.With, ast.AsyncWith,          # no context managers (file handles)
    ast.Lambda,                        # keep it simple/inspectable
    ast.Global, ast.Nonlocal,
    ast.While,                         # no unbounded loops — for-loops only
    ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef,  # straight-line/branching only
)

# Names that must never appear (escape vectors).
_FORBIDDEN_NAMES = frozenset({
    "open", "exec", "eval", "compile", "__import__", "getattr", "setattr",
    "delattr", "globals", "locals", "vars", "input", "help", "exit", "quit",
    "os", "sys", "subprocess", "socket", "requests", "importlib", "builtins",
})

_TIMEOUT_S = 8.0  # a bit more headroom now that generated code is genuinely free-form


def _screen_ast(code: str) -> str:
    """Return '' if the code is safe, else a rejection reason."""
    try:
        tree = ast.parse(code, mode="exec")
    except SyntaxError as e:
        return f"syntax error: {e}"

    for node in ast.walk(tree):
        if isinstance(node, _FORBIDDEN_NODES):
            return f"forbidden construct: {type(node).__name__}"
        # Block any dunder attribute access (e.g. ().__class__.__bases__ escapes).
        if isinstance(node, ast.Attribute) and node.attr.startswith("__"):
            return f"forbidden dunder access: {node.attr}"
        # Block forbidden names anywhere they're referenced.
        if isinstance(node, ast.Name) and node.id in _FORBIDDEN_NAMES:
            return f"forbidden name: {node.id}"
    return ""


def run_code(code: str, variables: Dict[str, Any], timeout_s: float = _TIMEOUT_S) -> Dict[str, Any]:
    """
    Execute `code` with `variables` injected as globals. The code MUST assign a
    variable named `result` (expected: a dict). Returns:
        {"success": bool, "result": Any | None, "error": str}
    Never raises.
    """
    reason = _screen_ast(code)
    if reason:
        return {"success": False, "result": None, "error": f"blocked by sandbox — {reason}"}

    safe_globals: Dict[str, Any] = {"__builtins__": _SAFE_BUILTINS}
    safe_globals.update(variables)          # inject the real cost data
    box: Dict[str, Any] = {}

    def _target():
        try:
            exec(compile(code, "<rlm_code>", "exec"), safe_globals, box)
        except Exception as e:                       # noqa: BLE001 — report, don't crash
            box["__error__"] = f"{type(e).__name__}: {e}"

    t = threading.Thread(target=_target, daemon=True)
    t.start()
    t.join(timeout_s)
    if t.is_alive():
        return {"success": False, "result": None,
                "error": f"execution timed out after {timeout_s}s"}

    if "__error__" in box:
        return {"success": False, "result": None, "error": box["__error__"]}
    if "result" not in box:
        return {"success": False, "result": None,
                "error": "code did not assign a `result` variable"}
    return {"success": True, "result": box["result"], "error": ""}
