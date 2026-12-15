import os

import pytest

# Tests need a throwaway PostgreSQL. See README: "Run the tests".
os.environ.setdefault("DATABASE_URL", "postgresql+psycopg://ascend:test@127.0.0.1:55432/ascend_test")
os.environ.setdefault("JWT_SECRET", "test-secret-" + "x" * 40)
os.environ.setdefault("ALLOWED_ORIGINS", "https://tejas303525.github.io")

from fastapi.testclient import TestClient  # noqa: E402

from app.db import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Invite, User, UserState  # noqa: E402
from app.routers import auth as auth_router  # noqa: E402
from app.security import hash_password, new_code, sha256  # noqa: E402
from datetime import datetime, timedelta, timezone  # noqa: E402


@pytest.fixture(autouse=True)
def fresh_db():
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    auth_router._ip_hits.clear()
    yield


@pytest.fixture
def client():
    with TestClient(app) as c:
        yield c


@pytest.fixture
def make_invite():
    def _make(role="user", hours=1):
        code = new_code()
        with SessionLocal() as db:
            db.add(Invite(code_hash=sha256(code), kind="signup", role=role,
                          expires_at=datetime.now(timezone.utc) + timedelta(hours=hours)))
            db.commit()
        return code
    return _make


@pytest.fixture
def admin(client):
    with SessionLocal() as db:
        u = User(username="boss", password_hash=hash_password("admin-pass-123"), role="admin")
        db.add(u)
        db.flush()
        db.add(UserState(user_id=u.id, data={}, version=0))
        db.commit()
    r = client.post("/auth/login", json={"username": "boss", "password": "admin-pass-123"})
    return r.json()


@pytest.fixture
def register(client, make_invite):
    def _reg(name, pw="user-pass-123"):
        r = client.post("/auth/register", json={"invite_code": make_invite(), "username": name, "password": pw})
        assert r.status_code == 201, r.text
        return r.json()
    return _reg


def H(tokens):
    return {"Authorization": f"Bearer {tokens['access_token']}"}
