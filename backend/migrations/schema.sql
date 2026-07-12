-- =====================================================
-- VEHICLE DAMAGE AI — DATABASE INITIALIZATION SCRIPT
-- Matches backend/app/models.py exactly.
-- DB: damage_ai  |  User: admin  |  Image: pgvector/pgvector:pg16
--
-- Tables are created with IF NOT EXISTS so re-running is safe.
-- The ORM (SQLAlchemy create_all) will also run on startup and is
-- idempotent — both sources produce the same schema.
-- =====================================================

CREATE EXTENSION IF NOT EXISTS vector;

-- =====================================================
-- USERS
-- Phone is the login credential; email is used for password reset
-- and analysis-complete notifications.
-- =====================================================
CREATE TABLE IF NOT EXISTS users (
    id          VARCHAR PRIMARY KEY,
    name        VARCHAR NOT NULL,
    phone       VARCHAR NOT NULL,
    email       VARCHAR,
    password_hash VARCHAR NOT NULL,
    created_at  TIMESTAMPTZ DEFAULT NOW(),
    CONSTRAINT uq_users_phone UNIQUE (phone),
    CONSTRAINT uq_users_email UNIQUE (email)
);

CREATE INDEX IF NOT EXISTS idx_users_phone ON users (phone);
CREATE INDEX IF NOT EXISTS idx_users_email ON users (email);

-- Migration: add email column to existing tables (safe to run repeatedly)
DO $$ BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name='users' AND column_name='email'
    ) THEN
        ALTER TABLE users ADD COLUMN email VARCHAR;
        ALTER TABLE users ADD CONSTRAINT uq_users_email UNIQUE (email);
        CREATE INDEX IF NOT EXISTS idx_users_email ON users (email);
    END IF;
END $$;

-- =====================================================
-- SESSIONS
-- token is a random hex string issued on login.
-- =====================================================
CREATE TABLE IF NOT EXISTS sessions (
    token       VARCHAR PRIMARY KEY,
    user_id     VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at  TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions (user_id);

-- =====================================================
-- PASSWORD RESET TOKENS
-- Single-use, expires in 1 hour. used_at is set when consumed.
-- =====================================================
CREATE TABLE IF NOT EXISTS password_reset_tokens (
    token       VARCHAR PRIMARY KEY,
    user_id     VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at  TIMESTAMPTZ DEFAULT NOW(),
    expires_at  TIMESTAMPTZ NOT NULL,
    used_at     TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_prt_user_id ON password_reset_tokens (user_id);

-- =====================================================
-- PUSH TOKENS
-- Browser FCM registration tokens for web push (analysis-complete alerts).
-- Deleted the moment FCM reports a token invalid/unregistered — holds only
-- what's needed to send, never a log of past sends.
-- =====================================================
CREATE TABLE IF NOT EXISTS push_tokens (
    token       VARCHAR PRIMARY KEY,
    user_id     VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at  TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_push_tokens_user_id ON push_tokens (user_id);

-- =====================================================
-- VEHICLES
-- client_id is the frontend-assigned id (e.g. "V123456").
-- data is the full VehicleRegistration JSON blob from the frontend.
-- =====================================================
CREATE TABLE IF NOT EXISTS vehicles (
    id          SERIAL PRIMARY KEY,
    client_id   VARCHAR NOT NULL,
    user_id     VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    data        JSONB NOT NULL,
    created_at  TIMESTAMPTZ DEFAULT NOW(),
    CONSTRAINT uq_vehicle_user_client UNIQUE (user_id, client_id)
);

CREATE INDEX IF NOT EXISTS idx_vehicles_user_id ON vehicles (user_id);

-- =====================================================
-- CLAIMS
-- client_id is the frontend-assigned id (e.g. "CLM-4821").
-- data is the full Claim JSON blob from the frontend, which includes:
--   findings, detections, thumbnails, cost totals, approval decision.
-- =====================================================
CREATE TABLE IF NOT EXISTS claims (
    id          SERIAL PRIMARY KEY,
    client_id   VARCHAR NOT NULL,
    user_id     VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    data        JSONB NOT NULL,
    created_at  TIMESTAMPTZ DEFAULT NOW(),
    CONSTRAINT uq_claim_user_client UNIQUE (user_id, client_id)
);

CREATE INDEX IF NOT EXISTS idx_claims_user_id ON claims (user_id);

-- =====================================================
-- INSURANCE CLAIMS
-- client_id is the frontend-assigned id (e.g. "INS-4821").
-- data is the full insurance claim JSON blob.
-- =====================================================
CREATE TABLE IF NOT EXISTS insurance_claims (
    id          SERIAL PRIMARY KEY,
    client_id   VARCHAR NOT NULL,
    user_id     VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    data        JSONB NOT NULL,
    created_at  TIMESTAMPTZ DEFAULT NOW(),
    CONSTRAINT uq_insurance_user_client UNIQUE (user_id, client_id)
);

CREATE INDEX IF NOT EXISTS idx_insurance_claims_user_id ON insurance_claims (user_id);

-- =====================================================
-- USER SETTINGS
-- One row per user. data holds the full settings JSON blob.
-- =====================================================
CREATE TABLE IF NOT EXISTS user_settings (
    user_id     VARCHAR PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    data        JSONB NOT NULL,
    updated_at  TIMESTAMPTZ DEFAULT NOW()
);

-- =====================================================
-- CLAIM IMAGES
-- Stores all images in DB as BYTEA — no filesystem dependency.
-- image_type: original | annotated | masked | merged
-- job_id links to the in-memory assessment job.
-- =====================================================
CREATE TABLE IF NOT EXISTS claim_images (
    id          SERIAL PRIMARY KEY,
    job_id      VARCHAR NOT NULL,
    image_type  VARCHAR(20) NOT NULL,
    mime_type   VARCHAR(20) NOT NULL DEFAULT 'image/jpeg',
    data        BYTEA NOT NULL,
    created_at  TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_claim_images_job_id ON claim_images (job_id);
CREATE INDEX IF NOT EXISTS idx_claim_images_job_type ON claim_images (job_id, image_type);

-- =====================================================
-- ASSESSMENT JOBS
-- One row per inspection pipeline run (Temporal workflow). Source of truth
-- for the admin dashboard — created with status='processing' when /assess
-- is called, then updated by the workflow's persistence activities as the
-- run progresses (finalize, HITL resolve/expire, or failure).
-- =====================================================
CREATE TABLE IF NOT EXISTS assessment_jobs (
    job_id              VARCHAR PRIMARY KEY,
    user_id             VARCHAR REFERENCES users(id) ON DELETE SET NULL,
    claim_id            VARCHAR,
    vehicle_id          VARCHAR,
    parent_job_id       VARCHAR,
    status              VARCHAR(20) NOT NULL DEFAULT 'processing',
    approval_decision   VARCHAR(30),
    total_min           INTEGER,
    total_max           INTEGER,
    report              JSONB,
    session_id          VARCHAR,
    error               TEXT,
    created_at          TIMESTAMPTZ DEFAULT NOW(),
    completed_at        TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_assessment_jobs_claim_id ON assessment_jobs (claim_id);
CREATE INDEX IF NOT EXISTS idx_assessment_jobs_created_at ON assessment_jobs (created_at);
CREATE INDEX IF NOT EXISTS idx_assessment_jobs_parent_job_id ON assessment_jobs (parent_job_id);
CREATE INDEX IF NOT EXISTS idx_assessment_jobs_user_id ON assessment_jobs (user_id);

-- Migration: add user_id to existing assessment_jobs table
DO $$ BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name='assessment_jobs' AND column_name='user_id'
    ) THEN
        ALTER TABLE assessment_jobs ADD COLUMN user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL;
        CREATE INDEX IF NOT EXISTS idx_assessment_jobs_user_id ON assessment_jobs (user_id);
    END IF;
END $$;

-- =====================================================
-- ADMIN USERS
-- Separate auth table from `users` — admins log in with phone + password
-- via /admin/login, distinct from the regular customer-facing accounts.
-- =====================================================
CREATE TABLE IF NOT EXISTS adminusers (
    id              SERIAL PRIMARY KEY,
    name            VARCHAR NOT NULL,
    phone           VARCHAR NOT NULL,
    password_hash   VARCHAR NOT NULL,
    created_at      TIMESTAMPTZ DEFAULT NOW(),
    CONSTRAINT uq_adminusers_phone UNIQUE (phone)
);

CREATE INDEX IF NOT EXISTS idx_adminusers_phone ON adminusers (phone);

-- =====================================================
-- ADMIN SESSIONS
-- token is a random hex string issued on admin login/signup.
-- =====================================================
CREATE TABLE IF NOT EXISTS adminsession (
    token       VARCHAR PRIMARY KEY,
    user_id     INTEGER NOT NULL REFERENCES adminusers(id) ON DELETE CASCADE,
    created_at  TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_adminsession_user_id ON adminsession (user_id);

-- =====================================================
-- ADMIN CORRECTIONS
-- One row per admin review of a job's VLM detections (5-type correction
-- per detection). correction_data holds the full correction JSON, used
-- to export training data for GEPA.
-- =====================================================
CREATE TABLE IF NOT EXISTS admin_corrections (
    id                  SERIAL PRIMARY KEY,
    job_id              VARCHAR NOT NULL,
    admin_id            INTEGER NOT NULL REFERENCES adminusers(id) ON DELETE CASCADE,
    claim_id            VARCHAR,
    correction_data     JSONB NOT NULL,
    created_at          TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_admin_corrections_job_id ON admin_corrections (job_id);
CREATE INDEX IF NOT EXISTS idx_admin_corrections_admin_id ON admin_corrections (admin_id);

-- =====================================================
-- ADMIN REASONING COMMENTS
-- Admin annotations on VLM reasoning quality (per detection or overall job),
-- used to build a feedback loop for prompt/reasoning improvement.
-- =====================================================
CREATE TABLE IF NOT EXISTS admin_reasoning_comments (
    id                  SERIAL PRIMARY KEY,
    job_id              VARCHAR NOT NULL,
    admin_id            INTEGER NOT NULL REFERENCES adminusers(id) ON DELETE CASCADE,
    detection_index     INTEGER,
    reasoning_layer     VARCHAR(40) NOT NULL DEFAULT 'overall',
    vlm_reasoning_text  VARCHAR,
    admin_comment       VARCHAR NOT NULL,
    reasoning_quality   VARCHAR(20),
    created_at          TIMESTAMPTZ DEFAULT NOW(),
    updated_at          TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_admin_reasoning_comments_job_id ON admin_reasoning_comments (job_id);
CREATE INDEX IF NOT EXISTS idx_admin_reasoning_comments_admin_id ON admin_reasoning_comments (admin_id);

-- =====================================================
-- OCR: VEHICLE RC OCR
-- One row per RC scan attempt (user may re-upload).
-- match_result: VERIFIED | MISMATCH | LOW_CONFIDENCE | PENDING_API
-- =====================================================
CREATE TABLE IF NOT EXISTS vehicle_rc_ocr (
    id                  SERIAL PRIMARY KEY,
    user_id             VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    job_id              VARCHAR NOT NULL,
    image_data          BYTEA,
    image_mime          VARCHAR(30) DEFAULT 'image/jpeg',
    ocr_fields          JSONB NOT NULL DEFAULT '{}',
    raw_ocr_text        TEXT,
    confidence          DOUBLE PRECISION,
    api_data            JSONB,
    match_result        VARCHAR(20) NOT NULL DEFAULT 'PENDING_API',
    matched_fields      JSONB NOT NULL DEFAULT '[]',
    mismatched_fields   JSONB NOT NULL DEFAULT '[]',
    created_at          TIMESTAMPTZ DEFAULT NOW(),
    updated_at          TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_vehicle_rc_ocr_user_id ON vehicle_rc_ocr (user_id);
CREATE INDEX IF NOT EXISTS idx_vehicle_rc_ocr_job_id  ON vehicle_rc_ocr (job_id);

-- =====================================================
-- OCR: FRAUD FLAGS
-- Raised when high-confidence OCR fields don't match RC API data.
-- flag_type: RC_MISMATCH | PLATE_MISMATCH
-- status:    OPEN | REVIEWED | CLEARED | CONFIRMED
-- =====================================================
CREATE TABLE IF NOT EXISTS fraud_flags (
    id                  SERIAL PRIMARY KEY,
    user_id             VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    rc_ocr_id           INTEGER REFERENCES vehicle_rc_ocr(id) ON DELETE SET NULL,
    flag_type           VARCHAR(30) NOT NULL,
    confidence          DOUBLE PRECISION NOT NULL,
    mismatch_detail     JSONB NOT NULL DEFAULT '{}',
    status              VARCHAR(20) NOT NULL DEFAULT 'OPEN',
    admin_note          TEXT,
    reviewed_at         TIMESTAMPTZ,
    created_at          TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_fraud_flags_user_id   ON fraud_flags (user_id);
CREATE INDEX IF NOT EXISTS idx_fraud_flags_status     ON fraud_flags (status);
CREATE INDEX IF NOT EXISTS idx_fraud_flags_rc_ocr_id  ON fraud_flags (rc_ocr_id);

-- =====================================================
-- OCR: PLATE OCR RESULTS
-- Number plate OCR per damage assessment job.
-- cross_check_status: MATCH | MISMATCH | PENDING_API | SKIPPED | NO_RC
-- =====================================================
CREATE TABLE IF NOT EXISTS plate_ocr_results (
    id                  SERIAL PRIMARY KEY,
    job_id              VARCHAR NOT NULL,
    user_id             VARCHAR REFERENCES users(id) ON DELETE CASCADE,
    image_data          BYTEA,
    detections          JSONB NOT NULL DEFAULT '[]',
    best_plate          VARCHAR(30),
    best_confidence     DOUBLE PRECISION,
    valid_format        BOOLEAN,
    cross_check_status  VARCHAR(20) NOT NULL DEFAULT 'SKIPPED',
    expected_plate      VARCHAR(30),
    created_at          TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_plate_ocr_results_job_id  ON plate_ocr_results (job_id);
CREATE INDEX IF NOT EXISTS idx_plate_ocr_results_user_id ON plate_ocr_results (user_id);

-- =====================================================
-- CLAIM VECTORS
-- One row per finished assessment job (upserted by pipeline/claim_vectors.py
-- right after persist_report_activity commits). embedding is nomic-embed-text
-- (768-dim, via Ollama /api/embed) over a text summary of the claim's damage
-- items, vehicle make/model, and cost range — used to surface comparable past
-- claims for adjuster review (embeddings.dim in global_config.yaml must match).
-- =====================================================
CREATE TABLE IF NOT EXISTS claim_vectors (
    id              SERIAL PRIMARY KEY,
    job_id          VARCHAR NOT NULL,
    claim_id        VARCHAR,
    user_id         VARCHAR REFERENCES users(id) ON DELETE SET NULL,
    summary_text    TEXT NOT NULL,
    damage_types    JSONB NOT NULL DEFAULT '[]',
    parts           JSONB NOT NULL DEFAULT '[]',
    components      JSONB NOT NULL DEFAULT '[]',
    vehicle_make    VARCHAR,
    vehicle_model   VARCHAR,
    total_min       INTEGER,
    total_max       INTEGER,
    embedding       VECTOR(768) NOT NULL,
    created_at      TIMESTAMPTZ DEFAULT NOW(),
    CONSTRAINT uq_claim_vectors_job_id UNIQUE (job_id)
);

-- Migration: add components column to an already-existing claim_vectors table
-- (safe to run repeatedly — see users.email migration above for the pattern).
DO $$ BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name='claim_vectors' AND column_name='components'
    ) THEN
        ALTER TABLE claim_vectors ADD COLUMN components JSONB NOT NULL DEFAULT '[]';
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_claim_vectors_user_id ON claim_vectors (user_id);

-- HNSW builds incrementally (no minimum row count / list-tuning needed like
-- ivfflat), which suits this MVP's small, steadily-growing claim volume.
CREATE INDEX IF NOT EXISTS idx_claim_vectors_embedding
    ON claim_vectors USING hnsw (embedding vector_cosine_ops);

-- =====================================================
-- RC REFERENCE
-- Seeded from the best RC scan results (composite_conf >= 0.9, all 6 fields
-- found). Used as a local replacement for the RC API — any OCR field that
-- fuzzy-matches a row here causes the verification to pass with VERIFIED.
-- =====================================================
-- =====================================================
-- RC REFERENCE — pre-scanned RC data seeded from rc_reference_seed.json
-- Used by verify_rc_against_db() in ocr_service.py: any OCR-extracted
-- field that fuzzy-matches a row here → VERIFIED (no external API needed).
-- =====================================================
CREATE TABLE IF NOT EXISTS rc_reference (
    id                  SERIAL PRIMARY KEY,
    registration_number VARCHAR(30)  NOT NULL,
    chassis_number      VARCHAR(100),
    engine_number       VARCHAR(100),
    owner               VARCHAR(200),
    fuel_type           VARCHAR(30),
    source_confidence   DOUBLE PRECISION DEFAULT 1.0,
    created_at          TIMESTAMPTZ DEFAULT NOW()
);

-- Safe migration: add source_confidence if a teammate has the old schema without it
DO $$ BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name='rc_reference' AND column_name='source_confidence'
    ) THEN
        ALTER TABLE rc_reference ADD COLUMN source_confidence DOUBLE PRECISION DEFAULT 1.0;
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_rc_reference_reg_no      ON rc_reference (registration_number);
CREATE INDEX IF NOT EXISTS idx_rc_reference_chassis_no  ON rc_reference (chassis_number);
CREATE INDEX IF NOT EXISTS idx_rc_reference_engine_no   ON rc_reference (engine_number);

