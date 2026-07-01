# User Incident Summary → Damage Corroboration (Story Verification)

> Full flow of the "claimant incident description vs detected damage" consistency layer.
> Self-contained so it can be re-implemented in another codebase. Source of truth:
> `pipeline/incident_match.py`, wired in `orchestrator.run` (single) and
> `multi_view.build_multi_view_report` (multi/grid).

---

## 1. What it is (one line)

The claimant writes a free-text **incident summary** ("rear-ended at a stoplight, low
speed"). After the vision pipeline has detected the damage, a **text-only** LLM call
scores **how well the detected damage corroborates that story** (0–100) and whether the
**extent** is physically plausible for the described cause. The backend maps that score
to a **verdict tier** that can soft-flag the claimant or **force human escalation**.

It is **fraud/consistency triage**: does the picture match the story?

Two independent judgments:
1. **CONSISTENCY** — does the *location/type* of damage match the cause? (a "rear-end"
   should show REAR damage; front-bumper crumple contradicts it).
2. **FEASIBILITY** — is the *magnitude/severity* plausible for the cause? ("light bump"
   but severe structural crumple = implausible; "high-speed collision" but only a scratch
   = also implausible).

---

## 2. End-to-end data flow

```
┌─ FRONTEND ────────────────────────────────────────────────────────────────┐
│ InspectionPage: <textarea> incidentDescription  (state, line ~99/844)      │
│   → api.ts assessDamage / assessDamageMulti / assessGrid                    │
│     if incidentDescription.trim(): form.append("incident_description", …)   │
└──────────────────────────────┬─────────────────────────────────────────────┘
                               │ multipart POST
┌─ ENDPOINT ────────────────────▼────────────────────────────────────────────┐
│ /assess            incident_description = Form(default=None)                │
│ /assess/multi-view incident_description = Form(default=None)                │
│ /assess/grid       incident_description = Form(default=None)                │
│   → threaded into the workflow / async job runner                          │
└──────────────────────────────┬─────────────────────────────────────────────┘
                               │
┌─ ORCHESTRATION ───────────────▼────────────────────────────────────────────┐
│ Single image  : orchestrator.run(image, …, incident_description=...)        │
│                 → runs the incident check INSIDE run() (Stage after cost)   │
│ Multi-view/Grid: each view's run() is called with incident_description=None │
│                 (NO per-view check) — the check runs ONCE on the UNIFIED    │
│                 damage map in build_multi_view_report(…, incident_description)│
└──────────────────────────────┬─────────────────────────────────────────────┘
                               │
┌─ THE CHECK (pipeline/incident_match.evaluate_incident) ──────────────────────┐
│ empty description → return None (opt-in; skipped)                            │
│ else: build prompt(description, damage_summary) → ONE stateless Qwen call    │
│       (text-only, temp 0, think off, num_predict 400)                        │
│   parse {match_score, feasibility, reasoning, discrepancies}                 │
│   BACKEND maps score → verdict tier (deterministic, config thresholds)       │
└──────────────────────────────┬─────────────────────────────────────────────┘
                               │ IncidentAssessment dict
┌─ EFFECT ─────────────────────▼──────────────────────────────────────────────┐
│ verdict == "fail"          → approval = ESCALATE_TO_HUMAN  + INCIDENT_MISMATCH│
│ verdict == "minor_mismatch"→ soft user_flag + INCIDENT_PARTIAL warning        │
│ verdict == "pass"          → nothing                                          │
│ attached to report.incident_assessment (IncidentAssessment)                  │
└──────────────────────────────┬─────────────────────────────────────────────┘
                               │
┌─ DISPLAY ────────────────────▼──────────────────────────────────────────────┐
│ InspectionPage IncidentAssessmentCard:                                       │
│   match_score/100 · feasibility · verdict · discrepancies                    │
│ inspectionStore persists report.incident_assessment                          │
└──────────────────────────────────────────────────────────────────────────────┘
```

**Key architectural point:** the check happens **AFTER** damage detection, on the
*already-extracted* damage list — it is pure text reasoning over `{description, damages}`.
No image is sent. It cannot detect damage; it only *judges the story against the damage
the vision pipeline already found*.

---

## 3. The core module — `pipeline/incident_match.py`

### 3.1 Signature
```python
def evaluate_incident(description: Optional[str], damages: List[dict], config: dict) -> Optional[dict]
```
- `description`: claimant's free text. Empty/None → returns `None` (feature is opt-in).
- `damages`: list of `{damage|damage_type, part, severity}` (the detected/unified items).
- Returns an `IncidentAssessment`-shaped dict, or `None` (never raises).

### 3.2 Damage summary (input to the prompt)
```python
def _summarize(damages) -> str:
    # each item → "  - {severity} {damage} on {part}"  (underscores → spaces)
    # empty list → "  - (no visible damage detected)"
```

### 3.3 The prompt (text-only, no image)
```
You are auditing a vehicle insurance claim for consistency. You are given the claimant's
incident description and the list of damage the system actually detected on the car.

Claimant's incident description:
"{description}"

Damage detected on the vehicle:
{damage_summary}

Judge two things from TEXT ALONE (do not assume damage that is not listed):
  1. CONSISTENCY — does the detected damage match what the described incident would cause?
  2. FEASIBILITY — is the EXTENT/severity physically plausible for the described cause?

Output ONLY this JSON:
{
  "match_score": 0-100,            // 100 = fully matches; 0 = contradicts
  "feasibility": "plausible | implausible | uncertain",
  "reasoning": "one or two sentences",
  "discrepancies": ["specific mismatches; [] if none"]
}
```

### 3.4 LLM call params (deterministic, cheap)
```python
ollama_chat(messages=[{role:user, content:prompt}],
            model=vlm.model_id, base_url=vlm.ollama_base_url,
            temperature=0.0, num_predict=400, think=False,
            top_p=1.0, top_k=1, presence_penalty=0.0, num_ctx=vlm.num_ctx)
```
- **temp 0 / top_k 1** → deterministic audit (same input → same verdict).
- **think=False** + `<think>` stripped from the response before JSON parse.
- One stateless call; ~one extra Qwen round-trip total (not per damage).

### 3.5 Parsing + scoring (robust)
- Strip `<think>…</think>`, regex-extract the first `{…}`, `json.loads`.
- Unparseable / missing `match_score` → return `None` (skip the feature, don't block).
- `score` clamped to `[0, 100]`; `feasibility` validated to the 3 enum values;
  `discrepancies` capped at 8 strings.

### 3.6 Verdict tiering (BACKEND-decided, NOT the model)
```python
pass_t = incident_match.pass_threshold (default 75)
fail_t = incident_match.fail_threshold (default 40)

if score >= pass_t:
    verdict = "minor_mismatch" if feasibility == "implausible" else "pass"
elif score >= fail_t:
    verdict = "minor_mismatch"
else:
    verdict = "fail"
```
**The model only scores; the backend decides the action.** Crucially, an **implausible
extent caps the tier at `minor_mismatch` even on a high score** — the *story* may match
(right location) but the *magnitude* can't (a light bump can't crumple a frame).

### 3.7 Return shape
```python
{
  "provided": True,
  "match_score": int 0-100,
  "verdict": "pass" | "minor_mismatch" | "fail",
  "feasibility": "plausible" | "implausible" | "uncertain",
  "reasoning": str,
  "discrepancies": [str, ...],     # ≤ 8
  "user_flag": verdict == "minor_mismatch",   # soft flag to claimant
  "escalated": verdict == "fail",             # forces human review
}
```

---

## 4. How it affects the result (approval coupling)

Identical logic in both `orchestrator.run` (single) and `build_multi_view_report` (multi/grid):

```python
incident_assessment = evaluate_incident(description, damages, config)
if incident_assessment:
    if incident_assessment["verdict"] == "fail":
        approval = "ESCALATE_TO_HUMAN"                      # OVERRIDE approval
        warnings.append(f"INCIDENT_MISMATCH: description does not match the detected "
                        f"damage (match {score}/100) — escalated. " + "; ".join(disc[:3]))
    elif incident_assessment["verdict"] == "minor_mismatch":
        warnings.append(f"INCIDENT_PARTIAL: description partially matches the damage "
                        f"(match {score}/100) — flagged for the claimant.")
# attached: report.incident_assessment = IncidentAssessment(**incident_assessment)
```

- **fail** → hard override → `ESCALATE_TO_HUMAN` (joins the other escalation triggers:
  uncorroborated damage, structural impact zone, teardown). Cost never gates approval.
- **minor_mismatch** → no approval change; a soft `INCIDENT_PARTIAL` warning + `user_flag`.
- **pass** → no effect.

The verdict is one input to the overall approval decision, not the only one.

---

## 5. Where it runs — single vs multi-view/grid (IMPORTANT)

- **Single image** (`orchestrator.run`): the check runs **inside** `run()`, after cost,
  over that image's `costed` damage items (`{damage, part, severity}`).

- **Multi-view & Grid**: each per-view `run()` is invoked with
  `incident_description=None` → **no per-view check**. The check runs **ONCE** in
  `build_multi_view_report(per_view_reports, …, incident_description=...)`, over the
  **unified, de-duplicated damage map** (`unified_damage_map`). Rationale: judge the
  story against the *whole vehicle's* damage, not each view in isolation (a rear-end
  shows nothing in the front view — per-view checks would false-flag).

So: **one incident evaluation per claim**, against the most complete damage list available.

---

## 6. Schema (`pipeline/schema.py` → `IncidentAssessment`)

```python
class IncidentAssessment(BaseModel):
    provided: bool = True
    match_score: int = 0              # 0-100
    verdict: str = "pass"             # pass | minor_mismatch | fail
    feasibility: str = "uncertain"    # plausible | implausible | uncertain
    reasoning: str = ""
    discrepancies: List[str] = []
    user_flag: bool = False           # minor_mismatch → soft claimant flag
    escalated: bool = False           # fail → forced ESCALATE_TO_HUMAN
```
Carried on both `FinalDamageReport.incident_assessment` and
`MultiViewDamageReport.incident_assessment` (nullable — absent when no description).

---

## 7. Config (`configs/global_config.yaml`)

```yaml
incident_match:
  pass_threshold: 75   # score ≥ 75 → pass (unless feasibility=implausible → minor_mismatch)
  fail_threshold: 40   # 40 ≤ score < 75 → minor_mismatch ; score < 40 → fail (escalate)
```
Thresholds are read per call (`evaluate_incident` reads `config["incident_match"]`).
The LLM uses the `vlm:` block for model/base_url/num_ctx.

---

## 8. Frontend (collect + display)

**Collect** (`InspectionPage.tsx`):
- `const [incidentDescription, setIncidentDescription] = useState("")` — a `<textarea>`.
- Passed through `assessDamage` / `assessDamageMulti` / `assessGrid` opts; `api.ts` appends
  `incident_description` to the form only if non-empty.

**Display** (`InspectionPage.IncidentAssessmentCard`):
- reads `multiReport?.incident_assessment` (multi) or `incidentAssessment` (single, from
  `inspectionStore`).
- Renders `match_score/100`, `feasibility`, verdict, and `discrepancies`.

**TS type** (`api.ts`):
```ts
interface IncidentAssessment {
  provided: boolean; match_score: number; verdict: string; feasibility: string;
  reasoning: string; discrepancies: string[]; user_flag: boolean; escalated: boolean;
}
```
Persisted on the claim via `inspectionStore` (`report.incident_assessment`).

---

## 9. Design decisions / gotchas (so you don't re-trip them)

1. **Text-only, post-detection.** It never sees the image — it reasons over the extracted
   damage list. It's a corroboration layer, not a detector. Garbage detection in → garbage
   corroboration out.
2. **Model scores, backend decides.** Tier mapping is deterministic config logic, NOT the
   LLM. This keeps the action auditable and tunable without re-prompting.
3. **Feasibility caps the tier.** A high match_score with `implausible` extent is forced
   to `minor_mismatch` — separates "right story" from "right magnitude."
4. **Opt-in + fail-open.** No description → `None`. LLM error / unparseable → `None`
   (skipped). It NEVER blocks or crashes the pipeline; absence ≠ failure.
5. **One call per claim.** Multi-view runs it once over the unified map (not per view) to
   avoid false flags from views that legitimately show no damage for the described cause.
6. **Deterministic sampling** (temp 0, top_k 1) so the same claim audits identically.
7. **Approval is a hard override on fail** but only contributes a warning on minor_mismatch.

---

## 10. Portable re-implementation recipe (minimal)

To drop this into another stack:

```
INPUT  : description: str, damages: [{type, part, severity}]
1. if not description.strip(): return None            # opt-in
2. damage_summary = "\n".join(f"- {sev} {type} on {part}")  (or "(none)")
3. prompt = AUDIT_PROMPT.format(description, damage_summary)   # §3.3
4. resp = LLM(prompt, temperature=0, max_tokens≈400, json-ish)  # deterministic, text-only
5. parse {match_score 0-100, feasibility, reasoning, discrepancies}
       (strip think-tags; regex first {…}; on fail → return None)
6. tier (backend, config thresholds):
       score≥PASS  → "minor_mismatch" if feasibility=="implausible" else "pass"
       score≥FAIL  → "minor_mismatch"
       else        → "fail"
7. return {match_score, verdict, feasibility, reasoning, discrepancies,
           user_flag = verdict=="minor_mismatch", escalated = verdict=="fail"}
OUTPUT : feed into your approval gate —
         fail      → force human review
         minor     → soft flag + warning
         pass      → nothing
```

Dependencies: an LLM chat endpoint + a thresholds config. No vision, no extra models.
Run it once, after detection, over the most complete damage list you have.

---

## 11. File map (this feature)

| File | Role |
|---|---|
| `pipeline/incident_match.py` | `evaluate_incident` + prompt + tiering (the whole check) |
| `pipeline/orchestrator.py` (~1257-1278, 1357) | single-image: calls it post-cost; approval override; attach to report |
| `pipeline/multi_view.py` (~445-462, 579) | multi/grid: calls it ONCE over unified map; same override |
| `pipeline/schema.py` | `IncidentAssessment` model + on both report types |
| endpoints (`assessment.py`, `multi_view.py`) | accept `incident_description` form field |
| temporal (`shared.py`, workflows, `vlm_loop`, `multi_view_loop`) | thread description through |
| `configs/global_config.yaml` → `incident_match` | `pass_threshold`, `fail_threshold` |
| frontend `InspectionPage.tsx`, `api.ts`, `inspectionStore.ts` | collect textarea, send, display card |
```
