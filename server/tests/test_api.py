from datetime import datetime, timedelta, timezone

import jwt

from app.db import SessionLocal
from app.models import Invite, User
from tests.conftest import H


# ---------- Authentication ----------
def test_register_requires_valid_unused_invite(client, make_invite):
    bad = client.post("/auth/register", json={"invite_code": "NOPE-NOPE-NOPE", "username": "ann", "password": "long-password-1"})
    assert bad.status_code == 400
    code = make_invite()
    ok = client.post("/auth/register", json={"invite_code": code, "username": "Ann", "password": "long-password-1"})
    assert ok.status_code == 201 and ok.json()["user"]["username"] == "ann" and ok.json()["user"]["role"] == "user"
    again = client.post("/auth/register", json={"invite_code": code, "username": "bob", "password": "long-password-1"})
    assert again.status_code == 400  # single use


def test_expired_invite_rejected(client, make_invite):
    code = make_invite()
    with SessionLocal() as db:
        inv = db.query(Invite).one()
        inv.expires_at = datetime.now(timezone.utc) - timedelta(minutes=1)
        db.commit()
    r = client.post("/auth/register", json={"invite_code": code, "username": "ann", "password": "long-password-1"})
    assert r.status_code == 400


def test_password_and_username_rules(client, make_invite):
    r = client.post("/auth/register", json={"invite_code": make_invite(), "username": "ann", "password": "short"})
    assert r.status_code == 422
    r = client.post("/auth/register", json={"invite_code": make_invite(), "username": "a b!", "password": "long-password-1"})
    assert r.status_code == 422


def test_password_is_hashed_with_argon2(register):
    register("ann", "long-password-1")
    with SessionLocal() as db:
        h = db.query(User).filter_by(username="ann").one().password_hash
    assert h.startswith("$argon2id$") and "long-password-1" not in h


def test_login_wrong_password_and_unknown_user_look_the_same(client, register):
    register("ann")
    a = client.post("/auth/login", json={"username": "ann", "password": "wrong-password"})
    b = client.post("/auth/login", json={"username": "ghost", "password": "wrong-password"})
    assert a.status_code == b.status_code == 401 and a.json() == b.json()


def test_lockout_after_five_failures(client, register):
    register("ann")
    for _ in range(5):
        client.post("/auth/login", json={"username": "ann", "password": "wrong-password"})
    r = client.post("/auth/login", json={"username": "ann", "password": "user-pass-123"})
    assert r.status_code == 423


def test_ip_rate_limit(client):
    codes = [client.post("/auth/login", json={"username": "x", "password": "y"}).status_code for _ in range(25)]
    assert 429 in codes


def test_protected_routes_need_valid_token(client, register):
    assert client.get("/me").status_code == 401
    assert client.get("/me", headers={"Authorization": "Bearer garbage"}).status_code == 401
    forged = jwt.encode({"sub": "x", "typ": "access", "iat": 0, "exp": 9999999999, "tv": 0}, "wrong-secret-" + "y" * 40)
    assert client.get("/me", headers={"Authorization": f"Bearer {forged}"}).status_code == 401
    t = register("ann")
    assert client.get("/me", headers=H(t)).json()["username"] == "ann"


def test_refresh_rotation_and_reuse_detection(client, register):
    t = register("ann")
    r1 = client.post("/auth/refresh", json={"refresh_token": t["refresh_token"]})
    assert r1.status_code == 200
    # Reusing the old (rotated) token is treated as theft: every session ends.
    assert client.post("/auth/refresh", json={"refresh_token": t["refresh_token"]}).status_code == 401
    assert client.post("/auth/refresh", json={"refresh_token": r1.json()["refresh_token"]}).status_code == 401


def test_logout_and_logout_all(client, register):
    t = register("ann")
    assert client.post("/auth/logout", json={"refresh_token": t["refresh_token"]}).status_code == 204
    assert client.post("/auth/refresh", json={"refresh_token": t["refresh_token"]}).status_code == 401
    t2 = client.post("/auth/login", json={"username": "ann", "password": "user-pass-123"}).json()
    assert client.post("/auth/logout-all", headers=H(t2)).status_code == 204
    assert client.get("/me", headers=H(t2)).status_code == 401  # access token invalidated too


def test_change_password_invalidates_tokens(client, register):
    t = register("ann")
    r = client.post("/auth/change-password", headers=H(t), json={"current_password": "user-pass-123", "new_password": "new-password-456"})
    assert r.status_code == 204
    assert client.get("/me", headers=H(t)).status_code == 401
    assert client.post("/auth/login", json={"username": "ann", "password": "new-password-456"}).status_code == 200


# ---------- Own data only ----------
def test_state_sync_with_versions(client, register):
    t = register("ann")
    assert client.get("/me/state", headers=H(t)).json()["version"] == 0
    r = client.put("/me/state", headers=H(t), json={"data": {"points": 5, "xp": 10}, "base_version": 0})
    assert r.json()["version"] == 1
    stale = client.put("/me/state", headers=H(t), json={"data": {"points": 1}, "base_version": 0})
    assert stale.status_code == 409 and stale.json()["detail"]["version"] == 1
    assert client.get("/me/state", headers=H(t)).json()["data"]["points"] == 5


def test_users_cannot_see_each_others_data(client, register):
    a, b = register("ann"), register("bob")
    client.put("/me/state", headers=H(a), json={"data": {"points": 999}, "base_version": 0})
    client.put("/me/face/scan1", headers=H(a), json={"thumb": "data:x", "local": {"score": 8}})
    assert client.get("/me/state", headers=H(b)).json()["data"] == {}
    assert client.get("/me/face", headers=H(b)).json() == []
    client.delete("/me/face/scan1", headers=H(b))  # deleting someone else's id only touches your own rows
    assert len(client.get("/me/face", headers=H(a)).json()) == 1


def test_state_size_limit(client, register):
    t = register("ann")
    r = client.put("/me/state", headers=H(t), json={"data": {"blob": "x" * 1_100_000}, "base_version": 0})
    assert r.status_code == 413


# ---------- Admin ----------
def test_admin_only_routes(client, admin, register):
    u = register("ann")
    assert client.get("/admin/users", headers=H(u)).status_code == 403
    assert client.post("/admin/invites", headers=H(u), json={}).status_code == 403
    assert client.get("/admin/users", headers=H(admin)).status_code == 200


def test_admin_invite_flow_and_disable(client, admin):
    code = client.post("/admin/invites", headers=H(admin), json={"role": "user"}).json()["code"]
    t = client.post("/auth/register", json={"invite_code": code, "username": "ann", "password": "user-pass-123"}).json()
    uid = t["user"]["id"]
    r = client.patch(f"/admin/users/{uid}", headers=H(admin), json={"is_active": False})
    assert r.status_code == 200 and r.json()["is_active"] is False
    assert client.get("/me", headers=H(t)).status_code == 401
    assert client.post("/auth/login", json={"username": "ann", "password": "user-pass-123"}).status_code == 401


def test_admin_cannot_lock_themselves_out(client, admin):
    r = client.patch(f"/admin/users/{admin['user']['id']}", headers=H(admin), json={"is_active": False})
    assert r.status_code == 400


def test_admin_reset_code(client, admin, register):
    u = register("ann")
    code = client.post(f"/admin/users/{u['user']['id']}/reset", headers=H(admin)).json()["reset_code"]
    assert client.get("/me", headers=H(u)).status_code == 401
    wrong_user = client.post("/auth/reset-password", json={"username": "boss", "reset_code": code, "new_password": "new-password-456"})
    assert wrong_user.status_code == 400
    ok = client.post("/auth/reset-password", json={"username": "ann", "reset_code": code, "new_password": "new-password-456"})
    assert ok.status_code == 204
    assert client.post("/auth/login", json={"username": "ann", "password": "new-password-456"}).status_code == 200


def test_admin_has_no_route_to_user_face_or_state(client):
    paths = set(client.app.openapi()["paths"])
    assert "/admin/users" in paths and "/me/face" in paths
    assert not any(p.startswith("/admin") and ("face" in p or "state" in p) for p in paths)


# ---------- Parties ----------
def test_party_flow_and_privacy(client, register):
    a, b, c = register("ann"), register("bob"), register("cat")
    client.put("/me/state", headers=H(a), json={"data": {"xp": 500, "points": 77, "stats": {"STR": 3}}, "base_version": 0})
    p = client.post("/parties", headers=H(a), json={"name": "Night Raiders"}).json()
    assert client.get(f"/parties/{p['id']}", headers=H(b)).status_code == 404  # not a member yet
    assert client.post("/parties/join", headers=H(b), json={"code": p["join_code"]}).status_code == 200
    d = client.get(f"/parties/{p['id']}", headers=H(b)).json()
    top = d["leaderboard"][0]
    assert top["username"] == "ann" and top["level"] == 3 and "points" not in top
    # quests
    q = client.post(f"/parties/{p['id']}/quests", headers=H(b), json={"title": "Run 5k", "rank": "B", "stat": "STR"}).json()
    assert client.post(f"/parties/{p['id']}/quests", headers=H(c), json={"title": "x", "rank": "E", "stat": "STR"}).status_code == 404
    # owner-only actions
    assert client.post(f"/parties/{p['id']}/code", headers=H(b)).status_code == 403
    new = client.post(f"/parties/{p['id']}/code", headers=H(a)).json()["join_code"]
    assert client.post("/parties/join", headers=H(c), json={"code": p["join_code"]}).status_code == 404  # old code dead
    assert client.post("/parties/join", headers=H(c), json={"code": new}).status_code == 200
    assert client.delete(f"/parties/{p['id']}/quests/{q['id']}", headers=H(c)).status_code == 403
    assert client.delete(f"/parties/{p['id']}/quests/{q['id']}", headers=H(a)).status_code == 204
    assert client.delete(f"/parties/{p['id']}/members/{c['user']['id']}", headers=H(a)).status_code == 204
    assert client.get(f"/parties/{p['id']}", headers=H(c)).status_code == 404
    assert client.delete(f"/parties/{p['id']}", headers=H(b)).status_code == 403


def test_cors_only_allows_configured_origin(client):
    ok = client.options("/auth/login", headers={"Origin": "https://tejas303525.github.io", "Access-Control-Request-Method": "POST"})
    assert ok.headers.get("access-control-allow-origin") == "https://tejas303525.github.io"
    evil = client.options("/auth/login", headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "POST"})
    assert "access-control-allow-origin" not in evil.headers
