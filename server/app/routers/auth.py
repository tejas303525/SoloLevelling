import time
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from ..config import settings
from ..db import get_db
from ..deps import current_user
from ..models import Invite, RefreshToken, User, UserState
from ..schemas import (ChangePasswordIn, LoginIn, RefreshIn, RegisterIn,
                       ResetPasswordIn, TokensOut, UserOut)
from ..security import (hash_password, make_access_token, needs_rehash,
                        new_refresh_token, sha256, verify_password)

router = APIRouter(prefix="/auth", tags=["auth"])

MAX_FAILS = 5
LOCK_MINUTES = 15
_ip_hits: dict[str, deque] = defaultdict(deque)
IP_LIMIT, IP_WINDOW = 20, 60  # requests per IP per minute on auth endpoints


def _rate_limit(request: Request) -> None:
    ip = request.client.host if request.client else "?"
    q, t = _ip_hits[ip], time.monotonic()
    while q and t - q[0] > IP_WINDOW:
        q.popleft()
    if len(q) >= IP_LIMIT:
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Too many attempts. Wait a minute.")
    q.append(t)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def user_out(u: User) -> UserOut:
    return UserOut(id=u.id, username=u.username, role=u.role, is_active=u.is_active)


def issue_tokens(db: Session, user: User, request: Request) -> TokensOut:
    raw = new_refresh_token()
    db.add(RefreshToken(user_id=user.id, token_hash=sha256(raw),
                        expires_at=_now() + timedelta(days=settings.refresh_ttl_days),
                        user_agent=(request.headers.get("user-agent") or "")[:200]))
    db.commit()
    return TokensOut(access_token=make_access_token(user.id, user.role, user.token_version),
                     refresh_token=raw, expires_in=settings.access_ttl_min * 60, user=user_out(user))


def revoke_all(db: Session, user_id: str) -> None:
    db.execute(update(RefreshToken).where(RefreshToken.user_id == user_id,
                                          RefreshToken.revoked_at.is_(None)).values(revoked_at=_now()))


def _use_code(db: Session, code: str, kind: str) -> Invite:
    inv = db.scalar(select(Invite).where(Invite.code_hash == sha256(code.strip().upper()),
                                         Invite.kind == kind).with_for_update())
    if not inv or inv.used_at or inv.expires_at < _now():
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Invalid or expired code")
    return inv


@router.post("/register", response_model=TokensOut, status_code=201)
def register(body: RegisterIn, request: Request, db: Session = Depends(get_db)):
    _rate_limit(request)
    inv = _use_code(db, body.invite_code, "signup")
    if db.scalar(select(User).where(User.username == body.username)):
        raise HTTPException(status.HTTP_409_CONFLICT, "Username taken")
    user = User(username=body.username, password_hash=hash_password(body.password), role=inv.role)
    db.add(user)
    db.flush()
    inv.used_at, inv.used_by = _now(), user.id
    db.add(UserState(user_id=user.id, data={}, version=0))
    db.commit()
    return issue_tokens(db, user, request)


@router.post("/login", response_model=TokensOut)
def login(body: LoginIn, request: Request, db: Session = Depends(get_db)):
    _rate_limit(request)
    user = db.scalar(select(User).where(User.username == body.username.strip().lower()))
    bad = HTTPException(status.HTTP_401_UNAUTHORIZED, "Wrong username or password")
    if user and user.locked_until and user.locked_until > _now():
        raise HTTPException(status.HTTP_423_LOCKED, "Too many failed logins. Try again later.")
    if not verify_password(body.password, user.password_hash if user else None):
        if user:
            user.failed_logins += 1
            if user.failed_logins >= MAX_FAILS:
                user.locked_until, user.failed_logins = _now() + timedelta(minutes=LOCK_MINUTES), 0
            db.commit()
        raise bad
    if not user.is_active:
        raise bad
    user.failed_logins, user.locked_until = 0, None
    if needs_rehash(user.password_hash):
        user.password_hash = hash_password(body.password)
    db.commit()
    return issue_tokens(db, user, request)


@router.post("/refresh", response_model=TokensOut)
def refresh(body: RefreshIn, request: Request, db: Session = Depends(get_db)):
    _rate_limit(request)
    rt = db.scalar(select(RefreshToken).where(RefreshToken.token_hash == sha256(body.refresh_token))
                   .with_for_update())
    bad = HTTPException(status.HTTP_401_UNAUTHORIZED, "Session expired. Log in again.")
    if not rt:
        raise bad
    if rt.revoked_at:
        # A rotated-out token was used again: likely stolen. End every session of this user.
        revoke_all(db, rt.user_id)
        db.commit()
        raise bad
    user = db.get(User, rt.user_id)
    if rt.expires_at < _now() or not user or not user.is_active:
        raise bad
    rt.revoked_at = _now()  # rotation: each refresh token works once
    return issue_tokens(db, user, request)


@router.post("/logout", status_code=204)
def logout(body: RefreshIn, db: Session = Depends(get_db)):
    rt = db.scalar(select(RefreshToken).where(RefreshToken.token_hash == sha256(body.refresh_token)))
    if rt and not rt.revoked_at:
        rt.revoked_at = _now()
        db.commit()


@router.post("/logout-all", status_code=204)
def logout_all(user: User = Depends(current_user), db: Session = Depends(get_db)):
    revoke_all(db, user.id)
    user.token_version += 1
    db.commit()


@router.post("/change-password", status_code=204)
def change_password(body: ChangePasswordIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    if not verify_password(body.current_password, user.password_hash):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Current password is wrong")
    user.password_hash = hash_password(body.new_password)
    user.token_version += 1
    revoke_all(db, user.id)
    db.commit()


@router.post("/reset-password", status_code=204)
def reset_password(body: ResetPasswordIn, request: Request, db: Session = Depends(get_db)):
    _rate_limit(request)
    inv = _use_code(db, body.reset_code, "reset")
    user = db.get(User, inv.target_user_id) if inv.target_user_id else None
    if not user or user.username != body.username.strip().lower():
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Invalid or expired code")
    user.password_hash = hash_password(body.new_password)
    user.token_version += 1
    user.failed_logins, user.locked_until = 0, None
    inv.used_at, inv.used_by = _now(), user.id
    revoke_all(db, user.id)
    db.commit()
