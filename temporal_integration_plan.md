# Temporal Integration — Implementation Plan

> **Status:** ✅ IMPLEMENTED (branch `MVP_Qwen_3.5_No_Models`)
> CLAUDE.md updated — Temporal is now an approved stack component.
> All phases complete. See §6 for known issues and post-MVP work.

---

## 1. Why (the problem it solves)

Before Temporal, jobs lived only in memory:

```python
state.jobs[job_id] = {"status": "queued", ...}
asyncio.create_task(run_assessment_job(job_id, ...))   # lost if uvicorn restarts
```

Two concrete problems Temporal fixes:

1. **Durability** — if the server restarts mid-inference, the job is lost. Temporal
   persists workflow state in its own DB and resumes after a crash.
2. **HITL escalation had no timer** — an `ESCALATE_TO_HUMAN` session sat in
   `state.sessions` forever. Temporal gives durable 24h × 3 timers + signals for
   human review.

**Bonus gained during implementation:** each VLM tool call is now a separate
Temporal activity → visible as individual bars in the Temporal timeline UI.

---

## 2. Core mapping (actual implementation)

| Concept | Temporal primitive | Replaced |
|---|---|---|
| One claim assessment | `ClaimAssessmentWorkflow` | `run_assessment_job` coroutine |
| Load image from DB | `get_image_activity` | inline bytes read |
| Build initial VLM context | `init_conversation_activity` | PiAgent constructor |
| Single VLM inference pass | `vlm_turn_activity` | PiAgent inner loop body |
| `run_damage_detection` tool | `run_damage_detection_activity` | PiAgent._dispatch_action |
| `zoom_region` tool | `zoom_region_activity` | PiAgent._dispatch_action |
| `detect_part` tool | `detect_part_activity` | PiAgent._dispatch_action |
| SAM2 + cost + report | `finalize_report_activity` | orchestrator stages 2–5 |
| Save images to Postgres | `persist_images_activity` (idempotent) | `_persist_generated_images` |
| Log report | `persist_report_activity` | nothing |
| Human review submit | workflow **signal** `submit_review` | mutating `state.sessions` |
| 24h / 48h / 72h escalation | `workflow.wait_condition` + timers | nothing |
| Job status / polling | `workflow_id = job_id` + query | `state.jobs` dict |
| Reviewer notification | `notify_activity` (logs only, MVP) | nothing |

**Architecture decision:** the workflow orchestrates the VLM loop step by step.
Each tool call is a separate activity so Temporal's timeline shows the full
reasoning trace. The original monolithic `assess_damage_activity` (wrapping
`orchestrator.run()`) is kept in `activities/assessment.py` as the
`TEMPORAL_ENABLED=false` fallback but is not registered in the worker.

---

## 3. Actual file structure

```
backend/app/temporal/
  __init__.py
  shared.py                      ← TASK_QUEUE + dataclasses (AssessInput,
                                    AssessResult, NotifyInput, WorkflowState)
  client.py                      ← get_temporal_client() singleton
  worker.py                      ← start_worker() / stop_worker() (FastAPI lifespan)
                                    + __main__ standalone entrypoint
  activities/
    __init__.py
    vlm_loop.py                  ← per-step VLM activities (get_image,
                                    init_conversation, vlm_turn,
                                    run_damage_detection, zoom_region,
                                    detect_part, finalize_report)
    assessment.py                ← legacy monolithic activity (unused by worker,
                                    kept for reference / TEMPORAL_ENABLED=false path)
    persistence.py               ← persist_images_activity, persist_report_activity
    notify.py                    ← notify_activity (logs only, MVP)
  workflows/
    __init__.py
    claim_assessment.py          ← ClaimAssessmentWorkflow: VLM loop +
                                    HITL timers + signal + queries
```

### State between activities

Conversation state is persisted to two temp files per job (local filesystem, MVP assumption):

| File | Content | Why separate |
|---|---|---|
| `/tmp/vda_{job_id}_state.json` | text metadata: tool_steps, vlm_detections, warnings | small, fast JSON |
| `/tmp/vda_{job_id}_msgs.pkl` | full messages list with base64 images | pickle ~10× faster than JSON for binary-like strings |
| `/tmp/vda_{job_id}_image.jpg` | original image | activities need a file path |

`finalize_report_activity` deletes all three files on completion.

---

## 4. Phase status

### Phase 0 — Decide & isolate ✅
- Mentor approved; CLAUDE.md updated (Temporal added to approved stack).
- All new code in `backend/app/temporal/`. `pipeline/` and `models/` not restructured.

### Phase 1 — Local infra ✅
`docker/docker-compose.yml` additions (implemented):

```yaml
temporal:
  image: temporalio/auto-setup:1.25.0
  depends_on:
    postgres:
      condition: service_healthy
  environment:
    DB: postgres12
    POSTGRES_USER: admin
    POSTGRES_PWD: secret
    POSTGRES_SEEDS: postgres
    DEFAULT_NAMESPACE_RETENTION: 72h
  ports:
    - "7233:7233"
  healthcheck:
    test: ["CMD", "tctl", "--address", "temporal:7233", "cluster", "health"]
    interval: 15s
    retries: 10

temporal-ui:
  image: temporalio/ui:2.31.0
  environment:
    TEMPORAL_ADDRESS: temporal:7233
    TEMPORAL_CORS_ORIGINS: http://localhost:5173,...
  ports:
    - "8080:8080"
```

`api` service `depends_on` temporal with `service_healthy`.

`backend/requirements.txt` addition:
```
temporalio>=1.7.0
```

### Phase 2 — Code structure ✅
All files created as listed in §3. Key design decisions:

- **`session_id = job_id = workflow_id`** — eliminates a separate lookup table.
  Image endpoints and session editing routes work without changes.
- **`TEMPORAL_ENABLED` env var** — set `false` to fall back to legacy
  `asyncio.create_task` path. Defaults to `true`.
- **Sandbox passthrough** — Temporal's sandbox intercepts package imports.
  `backend`, `pipeline`, `models`, `fastapi`, `sqlalchemy`, `pydantic`, `anyio`,
  `sniffio` are all passed through via `SandboxedWorkflowRunner`.
- **Async heartbeat** — `assess_damage_activity` (legacy) and the
  `vlm_turn_activity` fire heartbeats via `asyncio.create_task` instead of
  daemon threads (`activity.heartbeat()` uses `contextvars`; spawned threads
  don't inherit the activity context and heartbeats silently fail).
- **Tool progress in heartbeat** — `assess_damage_activity` emits a structured
  dict `{tool, iteration, summary, ok, elapsed_s}` in every heartbeat so
  in-flight tool progress is visible in the Temporal event history.

### Phase 3 — Wire FastAPI ✅

`POST /assess` (`routers/assessment.py`):
```python
# Save original image to DB first (avoids the ~2MB Temporal payload cap).
db.add(ClaimImage(job_id=job_id, image_type="original", data=image_bytes))
db.commit()
# Start workflow — job_id IS the workflow_id.
await client.start_workflow(
    ClaimAssessmentWorkflow.run, AssessInput(job_id=job_id, ...),
    id=job_id, task_queue=TASK_QUEUE,
)
```

`GET /job/{job_id}` — queries workflow state instead of `state.jobs`:
```python
handle = client.get_workflow_handle(job_id)
state = await handle.query(ClaimAssessmentWorkflow.get_result)
```

`POST /session/{id}/approve` — signals the workflow:
```python
await handle.signal(ClaimAssessmentWorkflow.submit_review, "HUMAN_APPROVED")
```

`GET /job/{id}/masked_image` etc. — removed `_require_job(state.jobs)` guard;
DB query returns 404 naturally when no image exists.

### Phase 4 — Per-activity timeline (beyond original plan) ✅

The original plan used one `assess_damage_activity` wrapping `orchestrator.run()`.
This was replaced with per-step activities so every VLM tool call appears as a
distinct bar in the Temporal timeline:

```
Typical workflow timeline (AUTO_APPROVED):
  init_conversation      ~0.5s
  vlm_turn               ~8-13s   ← first Ollama inference
  run_damage_detection   ~15-20s  ← internal VLM detection pass
  vlm_turn               ~12-18s
  zoom_region            ~0.02s
  vlm_turn               ~12s     ← Terminate
  finalize_report        ~1-2s    ← SAM2 + cost
  persist_images         ~0.1s
  persist_report         ~0.01s
  ─────────────────────────────
  Total                  ~55-75s
```

Iteration log enrichment — `TrajectoryStep` (schema.py) now captures:
- `thought` — VLM reasoning sentence per iteration
- `uncertainty` — open questions flagged by VLM
- `vlm_elapsed_s` — Ollama inference time
- `tool_elapsed_s` — tool execution time

These flow into the `iterations` list in `FinalDamageReport` and are visible
in the frontend iteration-logs panel.

---

## 5. Retry policies (actual values)

| Activity | `start_to_close_timeout` | `max_attempts` | Notes |
|---|---|---|---|
| `get_image` | 30s | 5 | idempotent DB read |
| `init_conversation` | 30s | 5 | idempotent |
| `vlm_turn` | 90s | 1 | loop has its own JSON-parse retry |
| `run_damage_detection` | 120s | 2 | includes internal VLM call |
| `zoom_region` | 30s | 2 | fast CPU op |
| `detect_part` | 60s | 2 | fast CPU op |
| `finalize_report` | 120s | 2 | SAM2 GPU op |
| `persist_images` | 60s | 5 | idempotent upsert |
| `persist_report` | 10s | 3 | log only |
| `notify_activity` | 30s | 3 | log only |

---

## 6. Pitfalls encountered (read before modifying)

1. **`SandboxedWorkflowRunner` import path changed in v1.26+**
   Moved from `temporalio.worker` → `temporalio.worker.workflow_sandbox`.
   Always import as:
   ```python
   from temporalio.worker.workflow_sandbox import SandboxedWorkflowRunner, SandboxRestrictions
   ```

2. **Sandbox crash on `backend.app.__init__` import**
   `backend/app/__init__.py` has `from .main import app` which transitively
   imports FastAPI → anyio → sniffio → `_ThreadLocal()`. The Temporal sandbox
   intercepts this and crashes. Fix: `SandboxRestrictions.default.with_passthrough_modules(
   "backend", "pipeline", "models", "shared", "fastapi", "sqlalchemy", "pydantic",
   "anyio", "sniffio")` in `worker.py`.

3. **Heartbeat threading.local issue**
   `activity.heartbeat()` uses `contextvars`. A daemon thread spawned with
   `threading.Thread` does NOT inherit the activity's `contextvars` context, so
   all heartbeats fail silently. The worker sees no heartbeat and triggers
   heartbeat timeout. Fix: `asyncio.create_task(_heartbeat_loop())` — same
   event loop, same context.

4. **`WorkflowAlreadyStartedError` import path**
   In newer SDK: `from temporalio.exceptions import WorkflowAlreadyStartedError`
   (not `temporalio.client`).

5. **Sync activities need `activity_executor`**
   Any `@activity.defn` on a sync `def` (not `async def`) requires:
   ```python
   Worker(..., activity_executor=ThreadPoolExecutor(max_workers=N))
   ```
   Without it: `ValueError: Activity X is not async so an activity_executor must be present`.

6. **State file performance**
   Storing the full messages list (with base64 images) in a single JSON file causes
   slow r/w as the conversation grows. Messages live in a separate `.pkl` sidecar;
   the main `_state.json` stays <5KB text-only.

7. **Image endpoints used `state.jobs` guard**
   `_require_job(job_id)` in `routers/images.py` checked `state.jobs` which is
   never populated in the Temporal path. Removed the guard — DB query returns 404
   naturally.

8. **`ESCALATE_TO_HUMAN` workflows stay Running for up to 72h**
   This is expected. The VLM assessment completes in ~1 min (all activities ✓),
   then the workflow waits for a reviewer signal on the 24h×3 ladder. Use
   "Request Cancellation" in Temporal UI or approve via the app to close early.

---

## 7. Post-MVP work

- **`notify_activity`** logs only. Post-MVP: integrate real email/SMS/push via a
  notification service.
- **Multi-machine workers** — state files in `/tmp` break if the activity runs on
  a different machine than where `init_conversation` ran. Fix: store state in
  Postgres or Redis instead of local filesystem.
- **Workflow search attributes** — add custom search attributes (`claim_id`,
  `approval_decision`) so you can query workflows from the Temporal UI by field.
- **Longer workflow retention** — currently 72h (`DEFAULT_NAMESPACE_RETENTION`).
  Raise to 30d for production audit trail.
- **Standalone worker process** — today the worker runs in-process with FastAPI
  (`start_worker()` in lifespan). Post-MVP: run `python -m backend.app.temporal.worker`
  as a separate process/container so the API and ML worker scale independently.
- **`orchestrator.run()` cleanup** — once the `TEMPORAL_ENABLED=false` legacy path
  is removed, `orchestrator.run()` and `services/assessment.py` can be deleted.
  The helper functions (`_sam2_damage`, `_draw_boxes`, etc.) stay — imported by
  `finalize_report_activity`.
