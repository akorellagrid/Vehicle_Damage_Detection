# Setup & Installation Guide

How to get the full stack — Ollama VLM, Postgres, Temporal, FastAPI backend,
React/Vite frontend — running locally. Commands below are verified against
this repo as it currently stands (not the architecture-doc target state).

---

## Prerequisites

- **Python 3.10+** (tested on 3.11)
- **Node.js 18+** and npm
- **Docker + Docker Compose** (Postgres, optionally Temporal/Temporal UI/pgadmin)
- **Ollama** (the VLM brain — runs outside Docker)
- **Temporal CLI** (`brew install temporal`) — only if you run Temporal as a
  local dev server instead of via Docker Compose (see Step 3)

---

## 1. Ollama — VLM brain

The VLM is served by Ollama on `localhost:11434`, not loaded in-process.

```bash
ollama serve                 # keep running in its own terminal/background
ollama pull qwen3.5:9b       # model tag from configs/global_config.yaml -> vlm.model_id
```

Verify:
```bash
ollama list                  # should show qwen3.5:9b
curl http://localhost:11434/api/version
```

---

## 2. Postgres (Docker)

```bash
cd docker
docker compose up postgres -d
```

This starts `pgvector/pgvector:pg16` on host port **5433** (mapped from
container 5432), and auto-runs `backend/migrations/schema.sql` on first boot.
Credentials/db are `admin` / `secret` / `damage_ai` — already wired into
`.env.example`.

Optional: also bring up pgAdmin (`localhost:5050`) from the same compose file:
```bash
docker compose up postgres pgadmin -d
```

---

## 3. Temporal

The backend uses Temporal for async claim-assessment workflows
(`backend/app/temporal/`). Two ways to run it — pick one:

**Option A — Docker Compose (matches `docker/docker-compose.yml`):**
```bash
cd docker
docker compose up temporal temporal-ui -d
```
Temporal server on `localhost:7233`, Web UI on `http://localhost:8080`.

**Option B — local Temporal dev server (lighter, no Docker dependency):**
```bash
temporal server start-dev --ui-port 8080 --db-filename clusterdata.db
```
Same ports (`7233` for the server, `8080` for the UI), persists to a local
SQLite file instead of Postgres.

Either way, `.env` must have:
```env
TEMPORAL_HOST=localhost:7233
TEMPORAL_ENABLED=true
```
Set `TEMPORAL_ENABLED=false` to skip Temporal entirely — the backend falls
back to `asyncio.create_task` for job processing.

---

## 4. Environment file

```bash
cp .env.example .env
```

Defaults already match the Docker Compose Postgres setup and a local Temporal
server — no edits needed for local dev:
```env
DATABASE_URL=postgresql+psycopg2://admin:secret@localhost:5433/damage_ai
TEMPORAL_HOST=localhost:7233
TEMPORAL_ENABLED=true
```

---

## 5. Backend (FastAPI)

From the **repository root**:

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements-base.txt -r backend/requirements.txt

uvicorn backend.app.main:app --host 0.0.0.0 --port 8000 --reload
```

On startup the backend: creates DB tables if missing, pre-warms the VLM
(checks Ollama health), and connects/starts the Temporal client + worker.
Watch the log for `VLM pre-warm complete`.

SAM2 weights are already checked in at
`models/damage_detection/models/sam2.1_b.pt` (stock ultralytics SAM2,
referenced by `configs/global_config.yaml -> part_segmentation.sam2.weights_path`)
— no separate download needed.

Verify:
```bash
curl http://localhost:8000/health
```
Note: this currently always reports `"vlm_loaded": false` /
`"status": "warming_up"` due to a stale check in
`backend/app/routers/health.py` (imports a `pipeline.orchestrator._model`
that no longer exists) — cosmetic, the pipeline itself works.

---

## 6. Frontend (React + Vite)

```bash
cd frontend
npm install
npm run dev
```

→ `http://localhost:5173`. Talks to the backend via `VITE_API_URL` in
`frontend/.env` (defaults to `http://localhost:8000`).

---

## 7. End-to-end smoke test

```bash
curl -X POST http://localhost:8000/assess \
  -F "image=@data/examples/damage example 1.jpg" \
  -F "claim_id=TEST_001"
# → {"job_id": "...", "status": "processing"}

curl http://localhost:8000/job/<job_id>
# poll until {"status": "complete", "result": {...FinalDamageReport...}}
```

A complete run takes roughly 10–35s depending on how many tool calls the VLM
makes (cold Ollama load is slower on the first request).

---

## Run order summary

```bash
ollama serve &                                              # 1
cd docker && docker compose up postgres -d && cd ..          # 2
temporal server start-dev --ui-port 8080 &                   # 3 (or docker compose up temporal temporal-ui -d)
cp .env.example .env                                          # 4 (one-time)
source .venv/bin/activate && uvicorn backend.app.main:app --host 0.0.0.0 --port 8000 --reload &  # 5
cd frontend && npm run dev                                    # 6
```

## Troubleshooting

| Symptom | Fix |
|---|---|
| `RuntimeError: Ollama is not running or model '...' is not available` | `ollama serve` then `ollama pull qwen3.5:9b` |
| Backend can't reach Postgres on 5433 | `docker compose -f docker/docker-compose.yml ps` — confirm `postgres-db` is `healthy` |
| Temporal client fails to connect | Confirm something is listening on `7233`: `lsof -i :7233`. Or set `TEMPORAL_ENABLED=false` in `.env` to bypass |
| `/assess` job stuck in `processing` forever | Check backend log — VLM cold-load on first request can take 30–60s |
| Frontend 404s/CORS errors calling the API | Confirm `VITE_API_URL` in `frontend/.env` matches the backend's actual host:port |
