from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..db import get_db
from ..deps import admin_user
from ..models import FaceEntry, Invite, Party, User
from ..schemas import InviteIn, UserPatch
from ..security import new_code, sha256
from .auth import revoke_all, user_out

# Admins manage accounts. There is deliberately no endpoint that returns another
# user's game state or face entries.
router = APIRouter(prefix="/admin", tags=["admin"])


def _now():
    return datetime.now(timezone.utc)


@router.get("/users")
def list_users(_: User = Depends(admin_user), db: Session = Depends(get_db)):
    users = db.scalars(select(User).order_by(User.created_at)).all()
    return [{**user_out(u).model_dump(), "created_at": u.created_at,
             "locked": bool(u.locked_until and u.locked_until > _now())} for u in users]


@router.patch("/users/{user_id}")
def patch_user(user_id: str, body: UserPatch, admin: User = Depends(admin_user), db: Session = Depends(get_db)):
    u = db.get(User, user_id)
    if not u:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such user")
    if u.id == admin.id and (body.is_active is False or body.role == "user"):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "You can't disable or demote yourself")
    changed = False
    if body.is_active is not None and body.is_active != u.is_active:
        u.is_active, changed = body.is_active, True
    if body.role is not None and body.role != u.role:
        u.role, changed = body.role, True
    if changed:  # force fresh tokens with the new role/state
        u.token_version += 1
        revoke_all(db, u.id)
    db.commit()
    return user_out(u)


@router.post("/users/{user_id}/reset")
def reset_user(user_id: str, admin: User = Depends(admin_user), db: Session = Depends(get_db)):
    u = db.get(User, user_id)
    if not u:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such user")
    code = new_code()
    db.add(Invite(code_hash=sha256(code), kind="reset", target_user_id=u.id, created_by=admin.id,
                  expires_at=_now() + timedelta(hours=24)))
    u.token_version += 1
    revoke_all(db, u.id)
    db.commit()
    return {"reset_code": code, "expires_in_hours": 24, "username": u.username}


@router.post("/invites", status_code=201)
def create_invite(body: InviteIn, admin: User = Depends(admin_user), db: Session = Depends(get_db)):
    code = new_code()
    inv = Invite(code_hash=sha256(code), kind="signup", role=body.role, created_by=admin.id,
                 expires_at=_now() + timedelta(hours=body.expires_hours))
    db.add(inv)
    db.commit()
    return {"id": inv.id, "code": code, "role": inv.role, "expires_at": inv.expires_at}


@router.get("/invites")
def list_invites(_: User = Depends(admin_user), db: Session = Depends(get_db)):
    rows = db.scalars(select(Invite).where(Invite.kind == "signup").order_by(Invite.created_at.desc())).all()
    return [{"id": i.id, "role": i.role, "expires_at": i.expires_at, "used_at": i.used_at,
             "status": "used" if i.used_at else ("expired" if i.expires_at < _now() else "open")} for i in rows]


@router.delete("/invites/{invite_id}", status_code=204)
def delete_invite(invite_id: str, _: User = Depends(admin_user), db: Session = Depends(get_db)):
    inv = db.get(Invite, invite_id)
    if inv and not inv.used_at:
        db.delete(inv)
        db.commit()


@router.get("/stats")
def stats(_: User = Depends(admin_user), db: Session = Depends(get_db)):
    count = lambda m: db.scalar(select(func.count()).select_from(m))
    return {"users": count(User), "parties": count(Party), "face_entries": count(FaceEntry)}
