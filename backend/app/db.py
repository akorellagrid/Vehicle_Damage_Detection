"""
Database layer — SQLAlchemy engine, session factory, and declarative base.

Persists user accounts, vehicles, claims, and per-user settings in PostgreSQL.
Connection string comes from the DATABASE_URL env var, defaulting to a local
trust-auth Postgres instance (matching the dev machine).

Routes are defined as sync `def` functions, so FastAPI runs them in a threadpool
and a plain synchronous SQLAlchemy session is safe and simple here.
"""

import os

from dotenv import load_dotenv
from sqlalchemy import create_engine
from sqlalchemy.orm import DeclarativeBase, sessionmaker

# Searches upward from CWD for a .env file — works as long as uvicorn is
# started from the repo root, which is the standard invocation. Copy
# .env.example → .env and fill in your DATABASE_URL before first run.
load_dotenv()

DATABASE_URL = os.environ.get("DATABASE_URL")
if not DATABASE_URL:
    raise RuntimeError(
        "DATABASE_URL is not set. Copy .env.example to .env and fill in your "
        "PostgreSQL connection string, then restart the server."
    )

engine = create_engine(DATABASE_URL, pool_pre_ping=True, future=True)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)


class Base(DeclarativeBase):
    pass


def get_db():
    """FastAPI dependency that yields a session and always closes it."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def init_db() -> None:
    """Apply schema migrations, create any still-missing tables, then seed default data."""
    # Import models so they register on Base.metadata before create_all.
    from . import models  # noqa: F401

    _run_schema_migrations()
    Base.metadata.create_all(bind=engine)
    _seed_default_admin()
    _seed_rc_reference()


def _run_schema_migrations() -> None:
    """
    Apply backend/migrations/schema.sql on every startup.

    create_all() below only creates tables that don't exist yet — it never
    adds a column to a table that's already there. When a model gains a new
    column (e.g. users.email), everyone with a pre-existing local Postgres
    volume is stuck on the old shape forever unless something re-applies the
    migration. schema.sql already has the idempotent "ALTER TABLE ... ADD
    COLUMN IF NOT EXISTS"-style blocks for exactly this; it just needs to
    actually run somewhere other than Docker's fresh-volume init hook. This
    is that somewhere — safe to run every time, it only IF-NOT-EXISTS's.
    """
    import logging
    from pathlib import Path

    log = logging.getLogger(__name__)
    schema_path = Path("backend/migrations/schema.sql")
    if not schema_path.exists():
        log.warning(f"Schema migration file not found at {schema_path} — skipping.")
        return

    try:
        with engine.begin() as conn:
            conn.exec_driver_sql(schema_path.read_text())
        log.info("Schema migrations applied (backend/migrations/schema.sql).")
    except Exception as e:
        log.error(f"Schema migration failed — startup will continue, but the DB may be out of sync: {e}")


_DEFAULT_ADMIN_PHONE    = "123456789"
_DEFAULT_ADMIN_PASSWORD = "admin"
_DEFAULT_ADMIN_NAME     = "Admin"


def _seed_default_admin() -> None:
    """
    Ensure the shared team admin account exists. Idempotent — safe to run on
    every startup. If the phone already has an account the row is left unchanged,
    so manually changed passwords are never overwritten.
    """
    import logging
    from .models import AdminUsers
    from .auth import hash_password

    log = logging.getLogger(__name__)
    db = SessionLocal()
    try:
        exists = db.query(AdminUsers).filter(
            AdminUsers.phone == _DEFAULT_ADMIN_PHONE
        ).first()
        if not exists:
            db.add(AdminUsers(
                name=_DEFAULT_ADMIN_NAME,
                phone=_DEFAULT_ADMIN_PHONE,
                password_hash=hash_password(_DEFAULT_ADMIN_PASSWORD),
            ))
            db.commit()
            log.info(
                f"Seeded default admin — phone: {_DEFAULT_ADMIN_PHONE} "
                f"/ password: {_DEFAULT_ADMIN_PASSWORD}"
            )
    except Exception as e:
        db.rollback()
        log.error(f"Failed to seed default admin: {e}")
    finally:
        db.close()


def _seed_rc_reference() -> None:
    """
    Insert the 20 pre-scanned RC reference records on first startup.

    Reads backend/data/rc_reference_seed.json (committed to the repo so every
    teammate gets the same reference data after a git pull). Idempotent — each
    row is skipped if its registration_number already exists in the table, so
    re-running on every startup is safe and cheap.
    """
    import json
    import logging
    from pathlib import Path
    from .models import RcReference

    log = logging.getLogger(__name__)

    # Locate seed file relative to this file OR the server working directory
    candidates = [
        Path(__file__).resolve().parents[2] / "data" / "rc_reference_seed.json",  # backend/data/
        Path("backend") / "data" / "rc_reference_seed.json",                       # server cwd
    ]
    seed_path = next((p for p in candidates if p.exists()), None)
    if not seed_path:
        log.warning("RC reference seed file not found — skipping RC reference seeding.")
        return

    try:
        records = json.loads(seed_path.read_text())
    except Exception as e:
        log.error(f"Failed to read RC reference seed file: {e}")
        return

    db = SessionLocal()
    inserted = 0
    try:
        for rec in records:
            reg = (rec.get("registration_number") or "").strip().upper()
            if not reg:
                continue
            exists = db.query(RcReference).filter(
                RcReference.registration_number == reg
            ).first()
            if not exists:
                db.add(RcReference(
                    registration_number = reg,
                    chassis_number      = (rec.get("chassis_number") or "").strip().upper() or None,
                    engine_number       = (rec.get("engine_number") or "").strip().upper() or None,
                    owner               = (rec.get("owner") or "").strip().upper() or None,
                    fuel_type           = (rec.get("fuel_type") or "").strip().upper() or None,
                    source_confidence   = rec.get("source_confidence", 1.0),
                ))
                inserted += 1
        if inserted:
            db.commit()
            log.info(f"Seeded {inserted} RC reference record(s) from {seed_path.name}.")
        else:
            log.debug("RC reference table already populated — no new records inserted.")
    except Exception as e:
        db.rollback()
        log.error(f"Failed to seed RC reference records: {e}")
    finally:
        db.close()