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
    """Create all tables if they don't yet exist, then seed default data."""
    # Import models so they register on Base.metadata before create_all.
    from . import models  # noqa: F401

    Base.metadata.create_all(bind=engine)
    _seed_default_admin()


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
