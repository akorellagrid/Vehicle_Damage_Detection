# Vehicle Damage Assessment — VLM Brain + Untrained CV Models

**Repo:** `https://github.com/griddynamics/veh_dmg_detection`  
**Active branch:** `MVP_Qwen_3.5_No_Models`

An automotive-claims MVP that inspects a photo of a damaged vehicle and returns a
structured, costed damage report — with a human-review gate.

The core idea: **a Vision-Language Model is the brain**, and **untrained,
off-the-shelf computer-vision models (YOLO + SAM2) are supporting tools** — never
the decision-maker. Nothing here is fine-tuned on damage data. The brain reasons;
the CV models only help with *where* (boxes/masks). Repair cost is computed
deterministically in the backend, not by the LLM.

---

## Why "VLM brain + untrained models"

Traditional pipelines train a damage detector (e.g. a YOLO fine-tuned on a damage
dataset). This MVP deliberately uses **no trained damage model**:

- **The VLM (`qwen3.5:9b` via Ollama) is the sole reasoning brain.** It looks at
  the raw pixels and decides *what* the damage is, *which part* it is on, and *how
  severe* it is — entirely from vision.
- **The untrained CV models add spatial grounding only — they emit no damage labels:**
  - **SAM2** (stock `sam2.1_b.pt`, ultralytics) — segments the damage regions the
    brain found into precise **masks**.
  - **YOLO** (stock `yolov8n.pt`, COCO) — optional untrained vehicle detector for
    car ROI. Available at `models/vehicle_detection/`; not in the default pipeline.

This keeps the system honest: an untrained model can never assert damage it was
never trained to recognise — only the VLM names damage, and only on what it can
actually see.

---

## Architecture (live flow)

```mermaid
graph TD
    A["Damage photo uploaded"] --> B["FastAPI backend (backend/app/main.py)"]
    B --> C["Orchestrator (pipeline/orchestrator.py)"]

    subgraph brain["VLM BRAIN — Qwen via Ollama (free-form)"]
        C --> D["PiAgent loop (models/vlm_reasoning/pi_agent.py)"]
        D --> D1["run_damage_detection — VLM classifies damage"]
        D --> D2["zoom_region / detect_part — verify uncertain damage"]
        D1 --> D3["Terminate → damage_items {type, part, severity, bbox_pct}"]
        D2 --> D3
    end

    D3 --> E["Backend cost — lookup_cost() over COST_DB (no LLM)"]
    D3 --> F["SAM2 (untrained) — masks on the VLM boxes"]
    F --> G["Merged union: VLM ∪ SAM2 (source-tagged boxes)"]

    E --> H["FinalDamageReport"]
    G --> H
    H --> I{"Approval (image-based, not cost)"}
    I -->|corroborated| J["AUTO_APPROVED"]
    I -->|uncorroborated / no result| K["ESCALATE_TO_HUMAN → review & correct"]
    H --> L["React/Vite frontend (frontend/)"]
```

**Pipeline stages** (`pipeline/orchestrator.py::run`):

1. **VLM brain loop** — Qwen runs a free-form agent loop. It chooses which tools to
   call, in any order, any number of times (or none), then `Terminate`s with its
   final `damage_items`. There is **no fixed workflow** and the LLM never computes
   cost.
2. **Backend cost** — each damage item is priced in plain Python via `COST_DB`
   (`models/vlm_reasoning/cost_db.py`). Deterministic, auditable, single source.
3. **SAM2 segmentation** — SAM2 is prompted by the VLM's damage boxes (never
   "segment-everything"), producing tight **masks** on the actual damage. The
   **merged union** (VLM boxes ∪ SAM2 mask-boxes) is rendered source-coloured.
4. **Approval (image-based)** — the report is `AUTO_APPROVED` when the VLM's final
   claims are corroborated by its own detection pass; otherwise `ESCALATE_TO_HUMAN`.
   **Cost never gates approval.**

---

## Multi-view assessment (2-4 photos)

A claim can be submitted as 1-4 photos (front/left/right/rear) instead of a single
image. Each uploaded view runs the **exact same** VLM brain loop above, independently
and sequentially (Ollama is single-threaded, so parallelising views buys nothing).
The per-view results are then merged by `pipeline/multi_view.py::build_multi_view_report`
into a `MultiViewDamageReport`:

- **`unified_damage_map`** — deduplicated damage across all views, priced once.
- **`impact_zones`** — adjacent damaged parts seen across views, flagged
  `structural` vs `localized`.
- **`contradictions`** — the same part reported at conflicting severities by
  different views, surfaced for human review rather than silently averaged.
- **`corroboration_map`** — what fraction of views confirmed each damaged part.

`POST /assess/multi-view` accepts any 1-4 of `front`/`left`/`right`/`rear`; poll the
same `GET /job/{id}` as single-image.

---

## Durable orchestration & human review (Temporal)

Both single-image and multi-view assessments run as **Temporal workflows**
(`backend/app/temporal/`), not bare background tasks — each VLM tool call (or, for
multi-view, each view's full pass) is its own durable, retryable activity, visible
as a timeline in the Temporal UI.

- **`ClaimAssessmentWorkflow`** — one activity per VLM turn / tool call
  (`zoom_region`, `run_damage_detection`, `detect_part`) for a single image.
- **`MultiViewAssessmentWorkflow`** — one activity per uploaded view (each view's
  entire VLM loop runs as a single activity), then a merge activity.
- **HITL escalation ladder** — when a report is `ESCALATE_TO_HUMAN`, the workflow
  parks in a durable wait for up to **72 hours** (24h × 3), sending a reminder at
  24h and 48h, and marking the job `review_expired` if nobody reviews it by 72h.
  An admin's Approve/Reject decision signals the waiting workflow directly, closing
  the wait immediately — both workflow types share the same signal/query names
  (`submit_review`, `get_result`), so the admin API doesn't need to know which
  workflow type a given job is.
- **Fallback** — setting `TEMPORAL_ENABLED=false` runs the same logic via plain
  `asyncio` background tasks (no Temporal server required) for local dev without
  Docker; the escalation ladder and per-activity retries are unavailable in that mode.

Admin review happens via the admin dashboard (`backend/app/routers/admin.py` +
`frontend/src/app/features/admin/`) — correcting detections, re-running the AI with
corrections, and approving/rejecting escalated claims, for both single-image and
multi-view jobs.

---

## Anti-hallucination contract

- **Untrained models emit no damage labels** — they cannot hallucinate damage they
  were never trained to recognise.
- **The VLM is corroborated against itself** — a final claim is trusted only if the
  VLM's independent detection pass saw the same damage class. Uncorroborated claims
  → human review.
- **Cost is deterministic** — priced from `COST_DB` in the backend, not invented by
  the LLM.

---

## Stack

| Layer | Technology |
|---|---|
| VLM brain | `qwen3.5:9b` via Ollama (`localhost:11434`) |
| Backend API | FastAPI (`backend/app/main.py`) |
| Durable orchestration | Temporal (`backend/app/temporal/`) — workflows + activities + HITL escalation timers |
| Frontend | React + Vite (MUI, Radix UI, Tailwind) |
| Database | PostgreSQL 16 + pgvector (`pgvector/pgvector:pg16`) via Docker |
| Image storage | BYTEA in PostgreSQL `claim_images` table — no filesystem dependency |
| Segmentation | SAM2 `sam2.1_b.pt` (stock ultralytics, backend-only) |
| Schema | Pydantic v2 (`pipeline/schema.py`) |

---

## Setup & Run

### Prerequisites

- Python 3.10
- Node.js 18+
- Docker + Docker Compose
- **Ollama** with the vision VLM:
  ```bash
  ollama serve                  # keep running in background
  ollama pull qwen3.5:9b
  ```
- SAM2 weight at `models/part_segmentation/weights/sam2.1_hiera_base_plus.pt`
  (stock ultralytics SAM2 — download separately if not present via Git LFS).
- **Temporal** server (durable workflow orchestration) — runs via Docker Compose
  alongside Postgres; no separate install needed. Skip this by setting
  `TEMPORAL_ENABLED=false` to fall back to plain `asyncio` background tasks
  (no escalation timers, no per-activity retries — local-dev convenience only).

### Environment

Create a `.env` file at the repo root (gitignored):

```env
DATABASE_URL=postgresql+psycopg2://admin:secret@localhost:5433/damage_ai
```

### 4-terminal startup

```bash
# Terminal 1 — VLM brain
ollama serve

# Terminal 2 — PostgreSQL + Temporal (Docker)
cd docker && docker compose up postgres temporal -d
# Temporal Web UI → http://localhost:8080 (optional: docker compose up temporal-ui -d)

# Terminal 3 — Backend API (also starts the in-process Temporal worker)
source .venv/bin/activate
pip install -r backend/requirements.txt
uvicorn backend.app.main:app --host 0.0.0.0 --port 8000 --reload

# Terminal 4 — Frontend
cd frontend && npm install && npm run dev
# → http://localhost:5173
```

First request is slower while the VLM loads into memory; subsequent runs are faster.
Set `TEMPORAL_ENABLED=false` in the backend's environment to skip Terminal 2's
`temporal` service entirely and run the legacy `asyncio`-only fallback instead.

### Quick CLI check (no UI)

```bash
python - <<'PY'
import yaml, json
from pipeline.orchestrator import run
cfg = yaml.safe_load(open("configs/global_config.yaml"))
rep = run("data/uploads/<some_image>.jpg", cfg)
print("approval:", rep["approval_decision"], "| INR", rep["total_min"], "-", rep["total_max"])
print("tools used:", [it["tool"] for it in rep["iterations"]])
PY
```

### Health check

```bash
curl http://localhost:8000/health
```

---

## Repo structure (key paths)

```
models/vlm_reasoning/
  pi_agent.py        ← VLM brain: free-form agent loop, tools, prompts
  ollama_client.py   ← Ollama HTTP client (vision messages)
  cost_db.py         ← COST_DB + lookup_cost() (single pricing source)
models/part_segmentation/
  infer.py           ← SAM2 segmentation (untrained, backend-only)
models/vehicle_detection/
  __init__.py        ← stock YOLOv8 vehicle ROI (untrained, optional)
pipeline/
  orchestrator.py    ← run(): brain loop → backend cost → SAM2 masks → approval
  multi_view.py      ← build_multi_view_report(): merges per-view reports
  schema.py          ← Pydantic contracts (FinalDamageReport, SessionState, etc.)
backend/app/
  main.py            ← FastAPI app, CORS, startup warmup, Temporal worker lifespan
  routers/           ← /assess /assess/multi-view /job /session /admin/* /images ...
  temporal/
    workflows/       ← ClaimAssessmentWorkflow, MultiViewAssessmentWorkflow
    activities/      ← per-tool-call (vlm_loop.py) and per-view (multi_view_loop.py)
                         activities, persistence, HITL notify
    worker.py        ← registers workflows/activities; runs in-process or standalone
  models.py          ← SQLAlchemy ORM (users, vehicles, claims, claim_images, ...)
  migrations/
    schema.sql       ← PostgreSQL init script (mounted by Docker Compose)
frontend/
  src/               ← React/Vite UI (MUI + Radix UI + Tailwind)
  src/app/features/admin/ ← admin review dashboard (correct, re-run, approve/reject)
docker/
  docker-compose.yml ← postgres (pgvector:pg16, port 5433) + temporal + temporal-ui + pgadmin
configs/global_config.yaml  ← model id, sampling params, SAM2 weights, thresholds
```

---

## Configuration (`configs/global_config.yaml`)

- `vlm.model_id: qwen3.5:9b` — Ollama brain tag (vision-capable).
- `vlm.thinking: false` — thinking mode **must** stay off; enabling it spends the
  full token budget on `<think>` and the JSON action is never emitted.
- Instruct sampling: `temperature 0.7`, `top_p 0.8`, `top_k 20`,
  `presence_penalty 1.5`, `num_ctx 8192` — Qwen Best Practices.
- `part_segmentation.sam2.weights_path` — stock SAM2 weight for mask generation.

---

## Known limitation

Because the system is fully **untrained**, bounding-box *placement* is approximate —
the boxes/masks land on the right damage area but are not pixel-tight, since they
follow the VLM's coordinates (a 9B VLM's weak spot). **Damage type, part, severity,
and cost are reliable.** Pixel-tight localisation would require a trained damage
detector, which is intentionally out of scope for this untrained MVP.
