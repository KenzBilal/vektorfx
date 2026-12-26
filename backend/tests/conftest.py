from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import config, database


@pytest.fixture()
def isolated_db(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    db_file = tmp_path / "test_vektorfx.db"
    monkeypatch.setattr(config, "DB_PATH", str(db_file))
    database._initialized_path = None
    database.init_db()
    return db_file


@pytest.fixture()
def clean_auth_env(monkeypatch: pytest.MonkeyPatch) -> None:
    for var in (
        "VEKTORFX_ADMIN_TOKEN",
        "VEKTORFX_READ_TOKEN",
        "VEKTORFX_BRIDGE_KEY",
        "VEKTORFX_API_KEY",
        "VEKTORFX_DEV_INSECURE",
        "VEKTORFX_PUBLIC_READ_ONLY",
        "VEKTORFX_ALLOWED_ORIGINS",
        "VEKTORFX_WORKSPACE_ID",
        "VEKTORFX_SPOOL_DIR",
    ):
        monkeypatch.delenv(var, raising=False)
