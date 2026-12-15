import json
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Path, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..config import settings
from ..db import get_db
from ..deps import current_user
from ..models import FaceEntry, User, UserState
from ..schemas import StateIn
from .auth import user_out

router = APIRouter(prefix="/me", tags=["me"])


@router.get("")
def me(user: User = Depends(current_user)):
    return user_out(user)


@router.get("/state")
def get_state(user: User = Depends(current_user), db: Session = Depends(get_db)):
    st = db.get(UserState, user.id)
    if not st:
        return {"data": {}, "version": 0, "updated_at": None}
    return {"data": st.data, "version": st.version, "updated_at": st.updated_at}


@router.put("/state")
def put_state(body: StateIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    if len(json.dumps(body.data)) > settings.max_state_bytes:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "State too large")
    st = db.get(UserState, user.id, with_for_update=True)
    if not st:
        st = UserState(user_id=user.id, data={}, version=0)
        db.add(st)
    # Optimistic concurrency: the client must send the version it last saw.
    if body.base_version != st.version:
        raise HTTPException(status.HTTP_409_CONFLICT,
                            {"message": "Out of date", "version": st.version})
    st.data, st.version, st.updated_at = body.data, st.version + 1, datetime.now(timezone.utc)
    db.commit()
    return {"version": st.version, "updated_at": st.updated_at}


FaceId = Path(pattern=r"^[A-Za-z0-9_-]{1,40}$")


@router.get("/face")
def list_face(user: User = Depends(current_user), db: Session = Depends(get_db)):
    rows = db.scalars(select(FaceEntry).where(FaceEntry.user_id == user.id)).all()
    return [{"id": r.id, **r.data} for r in rows]


@router.put("/face/{entry_id}", status_code=204)
def put_face(data: dict, entry_id: str = FaceId, user: User = Depends(current_user),
             db: Session = Depends(get_db)):
    if len(json.dumps(data)) > settings.max_face_bytes:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "Entry too large")
    row = db.get(FaceEntry, (user.id, entry_id))
    if row:
        row.data = data
    else:
        n = db.scalar(select(func.count()).select_from(FaceEntry).where(FaceEntry.user_id == user.id))
        if n >= settings.max_face_entries:
            raise HTTPException(status.HTTP_409_CONFLICT, "Face timeline is full")
        db.add(FaceEntry(user_id=user.id, id=entry_id, data=data))
    db.commit()


@router.delete("/face/{entry_id}", status_code=204)
def delete_face(entry_id: str = FaceId, user: User = Depends(current_user), db: Session = Depends(get_db)):
    row = db.get(FaceEntry, (user.id, entry_id))
    if row:
        db.delete(row)
        db.commit()
