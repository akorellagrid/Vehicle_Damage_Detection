# View Detection (Stage 0 Corner-View Classification) — Full Flow

> How the pipeline figures out **which corner of the car a photo shows** and uses that to
> (a) correct mislabeled part sides, (b) flag impossible parts, and (c) weight cross-view
> corroboration. Self-contained for re-implementation elsewhere. Source of truth:
> `models/vlm_reasoning/pi_agent.classify_view` + `pipeline/view_parts.py`, wired in
> `orchestrator.run` (Stage 0 + Stage 1b), `multi_view.build_multi_view_report`, and the
> grid `_classify_cells`.

---

## 1. What it is (one line)

Before damage detection, a **stateless, deterministic VLM call** classifies the photo as
one of **four corner views** — `front_left | front_right | back_left | back_right` (or
`ambiguous`). That label fixes **which parts can physically appear in the frame**, which
is then used to **mirror side-mislabeled parts**, **flag impossible parts**, and **weight
cross-view agreement** (only views that can actually *see* a part get to corroborate or
contradict it).

It is a **perception prior**, not a detector — it constrains/repairs the damage labels the
brain produces.

---

## 2. The core insight (why corner views, why two axes)

VLMs (and humans) reliably get the car's **abstract left/right wrong** — "driver side"
flips with orientation. So the model is **never asked left/right directly**. Instead it
reports **two independent PERCEPTUAL facts** about the *picture*:

1. **END** — is the **FRONT** or the **BACK** of the car toward the camera?
   (grille/headlights/hood vs taillights/tailgate/exhaust)
2. **NOSE_DIRECTION** — which **half of the image** is the car's front **tip** in
   (the grille/front-bumper side)?

The car's **visible side == nose_direction for BOTH ends** (empirically: a front-right ¾
and a rear-right ¾ both show the right side with the nose toward image-right). So the
backend **derives** `side = nose_direction` and composes the corner view — sidestepping the
left/right confusion the model can't do reliably.

```
corner_view = f"{end}_{side}"   where side = nose_direction
```

---

## 3. The call — `classify_view(image_path, config)`

`models/vlm_reasoning/pi_agent.py`

### 3.1 Returns
```python
{
  "view": "front_left|front_right|back_left|back_right|ambiguous",
  "end":  "front|back",   "side": "left|right",  "nose_direction": "left|right",
  "end_confidence": float, "side_confidence": float,   # side_confidence == nose_confidence
  "landmarks": [str, ...],
}
```

### 3.2 LLM params (DETERMINISTIC — critical)
```python
ollama_chat(messages=[{role:user, content:VIEW_CLASSIFY_PROMPT, images:[b64]}],
            model=vlm.model_id, base_url=vlm.ollama_base_url,
            temperature=0.0, num_predict=200, think=False,
            top_p=1.0, top_k=1, presence_penalty=0.0, num_ctx=vlm.num_ctx)
```
- **temp 0 / top_k 1 (greedy).** A pre-check that flips run-to-run on the same pixels is
  useless (observed: same image → "front 0.2" then "front 0.9"). The agent loop runs hot
  (0.1–0.7) for exploration; this pre-check must be stable.
- Image resized to `image_max_dim` (640) before the call.

### 3.3 Logic (compose + confidence gate)
```python
end  = parsed.end   in {front, back}   else ""
nose = parsed.nose_direction in {left, right} else ""
side = nose if (end and nose) else ""

# BOTH axes present AND confident → commit; else ambiguous
if end and side and end_c >= 0.5 and nose_c >= 0.5:   # _VIEW_CONF_FLOOR = 0.5
    view = f"{end}_{side}"
else:
    view = "ambiguous"
```
- A low-confidence axis collapses the whole result to **`ambiguous`** → downstream applies
  **no part constraint** (fail-open; never trust a bad label).
- Any failure (VLM error, unparseable JSON) → `ambiguous` fallback. **Never raises.**

### 3.4 The prompt (`VIEW_CLASSIFY_PROMPT`, abridged)
```
You are looking at ONE photo of a car. Answer two SIMPLE perceptual questions. Do NOT
reason about the car's "driver side" or its own left/right — that flips with orientation.

1. END — is the FRONT or BACK toward the camera?
   FRONT cues: grille, angular headlights, hood, fog lamps, front plate.
   BACK cues:  taillights (red, wrapping the corner), trunk/tailgate seam, rear
               windshield/wiper, reverse lights, exhaust.

2. NOSE_DIRECTION — which HALF of the photo is the very FRONT TIP in (grille/front bumper)?
   • Answer with the side the GRILLE / front bumper sits in.
   • IGNORE where the long body stretches — only the front tip matters.
     (grille in RIGHT half, doors trailing LEFT → nose_direction = "right")
   • Back view (no grille): the nose is the far end; say which side it recedes toward.

Output ONLY: {end, nose_direction, end_confidence, nose_confidence, landmarks}
If an axis is genuinely unclear (dead-on shot / tight close-up): pick the likelier value
but give it LOW confidence (<0.5) so the backend treats that axis as ambiguous.
```

---

## 4. The part-visibility map — `pipeline/view_parts.py`

A corner view = one END × one SIDE → the set of parts that can appear in it.

```python
VIEWS = ("front_left", "front_right", "back_left", "back_right")

_FRONT_PARTS = {front_bumper, hood, grill, windshield, headlight, fog_lamp, radiator_support}
_REAR_PARTS  = {rear_bumper, rear_windshield, trunk_lid, tailgate, taillight, quarter_panel}
_LEFT_PARTS  = {left_fender, front_left_door, rear_left_door, front_left_window, rear_left_window}
_RIGHT_PARTS = {right_fender, front_right_door, rear_right_door, front_right_window, rear_right_window}
_SHARED_PARTS= {roof_panel, side_mirror, wheel, tire, rocker_panel}   # any corner

allowed_parts(view) = END[end] ∪ SIDE[side] ∪ SHARED   # None for ambiguous (= no constraint)
```

### 4.1 `reconcile_part(part, view) -> (part, needs_review)`
The repair function applied to each detected part:
```
ambiguous view              → (part, False)            # no constraint
part already plausible      → (part, False)
only its MIRROR plausible   → (mirrored_part, False)   # SIDE corrected (the common mislabel)
neither plausible           → (part, True)             # END mismatch → keep but FLAG
```
`_mirror`: swaps the side token (`left_fender ↔ right_fender`). This is the core fix — the
VLM frequently nails the part but flips its side; the known corner view lets us correct it
deterministically. A part that can't appear in the view at all (e.g. a front part in a
back view) is kept but flagged `needs_review` (a corner shot can legitimately catch a
sliver of the far end, so it's not dropped).

---

## 5. Downstream uses

### 5.1 Single image — Stage 1b (`orchestrator.run`)
After detection, before grouping/cost:
```python
if view != "ambiguous" and damage_items:
    for item in items:
        fixed, needs_review = reconcile_part(item.part, view)
        item.part = fixed                 # mirror side mislabels
        if needs_review: item.needs_review = True; flag WARNING VIEW_PART_MISMATCH
```
- Stage 0 sets `view`; Stage 1b applies `reconcile_part` to every item.
- The `view` + `view_confidence` are attached to the `FinalDamageReport`.
- `skip_view_reconcile=True` (grid inner pass) → `view="ambiguous"` → Stage 1b is a no-op.

### 5.2 Multi-view — visibility-weighted corroboration (`multi_view.py`)
Each per-view report carries its Stage-0 `view`. In the merge:
```python
_VISIBLE_WEIGHT = 1.0   # the view can physically SEE the part
_BLIND_WEIGHT   = 0.3   # the view can't (down-weighted, never out-votes a seeing view)

_can_see(part, view) = (allowed_parts(view) is None) or (part in allowed_parts(view))
```
- `_merge_views` weights each observation by `_can_see` → **corroboration** and
  **contradiction** only count views that actually had eyes on the part. A `front_bumper`
  reported by a `back_right` photo is kept but at 0.3 weight, so it never corroborates or
  out-votes a legitimate front view.
- `_build_corroboration_map`: a part's score counts only **seeing** views (≥0.5 weight).
- `_find_contradictions`: severity disagreement only "debated" among views that can see it.
- `_build_unified_damage_map`: if any seeing view reported a part, **blind-view damage
  classes are dropped** (a cross-view hallucination can't inflate cost); if NO view could
  see it, everything is kept (never silently lose a damaged part).
- `per_view_views` (slot → classified corner view) is surfaced for the UI grid label.

### 5.3 Grid — `_classify_cells` (`orchestrator.run_composite`)
- The collage's inner `run()` is called with `skip_view_reconcile=True` (no whole-grid
  classify — meaningless on a 4-panel image).
- Per cell, the view is resolved by: **`known_views`** (Mode B: caller stitched with known
  corner labels) OR **`_classify_cells`** (Mode A: crop each quadrant, run `classify_view`
  on the crop). Each demuxed detection is then `reconcile_part`-ed against its cell's view.

---

## 6. Schema / output fields

- `FinalDamageReport.view: str` and `view_confidence: float` (min of end/side confidence).
- `MultiViewDamageReport.per_view_views: Dict[slot, corner_view]` (UI grid labels).
- Each per-view detection's `needs_review` may be set by Stage 1b.
- Frontend shows the corner view as a chip per panel (`front-left`, etc.; "view unclear"
  when ambiguous).

---

## 7. Config

```yaml
vlm:
  image_max_dim: 640        # classify_view resizes to this before the call
  model_id / ollama_base_url / num_ctx   # used for the stateless call
# _VIEW_CONF_FLOOR = 0.5    # hardcoded in pi_agent — per-axis confidence floor → ambiguous
```
No dedicated config block — it reuses `vlm:` and the in-code `0.5` floor.

---

## 8. Design decisions / gotchas

1. **Two perceptual axes, derive side.** Never ask the model abstract left/right — ask
   END + NOSE_DIRECTION (picture facts) and derive `side = nose`. This is THE trick.
2. **Deterministic (temp 0).** A flickering pre-check is worse than none.
3. **Confidence floor → ambiguous → fail-open.** Below 0.5 on either axis → no constraint.
   Better to skip the repair than apply a wrong one.
4. **Side mislabels are MIRRORED, end mismatches are FLAGGED (not dropped).** A corner
   photo can legitimately show a sliver of the far end.
5. **Visibility weighting, not hard filtering.** Blind-view observations are down-weighted
   (0.3), not deleted — so they survive when no seeing view exists, but never out-vote one.
6. **Never raises.** Any failure → `ambiguous`. The pipeline always proceeds.
7. **`skip_view_reconcile`** turns the whole thing off for the grid inner pass (per-cell
   classification handles grid instead).

---

## 9. Portable re-implementation recipe

```
INPUT: image
1. resize image to ~640px.
2. LLM (temp 0, greedy, vision) with the 2-axis prompt → {end, nose_direction, *_confidence}.
3. side = nose_direction.
   if end∈{front,back} and side∈{left,right} and both_conf ≥ 0.5:
        view = f"{end}_{side}"
   else view = "ambiguous"
4. allowed_parts(view) = END_parts ∪ SIDE_parts ∪ SHARED_parts   (None if ambiguous)
5. reconcile_part(part, view):
        in allowed → keep
        mirror in allowed → swap side
        else → keep + flag needs_review
        ambiguous → keep
USE:
  - single image: reconcile every detected part; flag impossibles.
  - multi-view: weight each observation by can_see(part, view) (1.0 vs 0.3); only seeing
    views corroborate / contradict; drop blind-view classes when a seeing view exists.
```
Dependencies: a vision LLM + a per-corner part-visibility table. No extra models.

---

## 10. File map (this feature)

| File | Role |
|---|---|
| `models/vlm_reasoning/pi_agent.py` | `classify_view`, `VIEW_CLASSIFY_PROMPT`, `_VIEW_CONF_FLOOR` |
| `pipeline/view_parts.py` | `VIEWS`, part sets, `allowed_parts`, `reconcile_part`, `_mirror` |
| `pipeline/orchestrator.py` (Stage 0 ~831-858, Stage 1b ~937-955) | classify + per-item reconcile; attach `view`/`view_confidence` |
| `pipeline/orchestrator.py` `run_composite` / `_classify_cells` | grid per-cell classification |
| `pipeline/multi_view.py` | `_can_see`, `_VISIBLE_WEIGHT/_BLIND_WEIGHT`, `_merge_views`, corroboration/contradiction/unified weighting, `per_view_views` |
| `pipeline/schema.py` | `FinalDamageReport.view/view_confidence`, `MultiViewDamageReport.per_view_views` |
| frontend `InspectionPage` / `ClaimReportSections` | per-panel corner-view chip |
```
