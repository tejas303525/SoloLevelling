from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..db import get_db
from ..deps import current_user
from ..models import Party, PartyMember, PartyQuest, User, UserState
from ..schemas import JoinIn, PartyIn, PartyQuestIn
from ..security import new_code, sha256

router = APIRouter(prefix="/parties", tags=["parties"])
MAX_PARTIES_PER_USER = 10
MAX_MEMBERS = 30


def level_from_xp(xp: int) -> int:
    lvl, rest = 1, max(0, int(xp))
    while rest >= round(100 * lvl ** 1.5):
        rest -= round(100 * lvl ** 1.5)
        lvl += 1
    return lvl


def _membership(db: Session, party_id: str, user: User) -> Party:
    """404 (not 403) for non-members, so party IDs can't be probed."""
    party = db.get(Party, party_id)
    if not party or not db.get(PartyMember, (party_id, user.id)):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such party")
    return party


def _owner(db: Session, party_id: str, user: User) -> Party:
    party = _membership(db, party_id, user)
    if party.owner_id != user.id:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the party owner can do that")
    return party


@router.post("", status_code=201)
def create_party(body: PartyIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    n = db.scalar(select(func.count()).select_from(PartyMember).where(PartyMember.user_id == user.id))
    if n >= MAX_PARTIES_PER_USER:
        raise HTTPException(status.HTTP_409_CONFLICT, "You are in too many parties")
    code = new_code()
    party = Party(name=body.name.strip(), owner_id=user.id, join_code_hash=sha256(code))
    db.add(party)
    db.flush()
    db.add(PartyMember(party_id=party.id, user_id=user.id))
    db.commit()
    return {"id": party.id, "name": party.name, "join_code": code}


@router.get("")
def my_parties(user: User = Depends(current_user), db: Session = Depends(get_db)):
    rows = db.execute(select(Party).join(PartyMember, PartyMember.party_id == Party.id)
                      .where(PartyMember.user_id == user.id)).scalars().all()
    return [{"id": p.id, "name": p.name, "is_owner": p.owner_id == user.id} for p in rows]


@router.post("/join")
def join(body: JoinIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    party = db.scalar(select(Party).where(Party.join_code_hash == sha256(body.code.strip().upper())))
    if not party:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Invalid party code")
    if db.get(PartyMember, (party.id, user.id)):
        return {"id": party.id, "name": party.name}
    n = db.scalar(select(func.count()).select_from(PartyMember).where(PartyMember.party_id == party.id))
    if n >= MAX_MEMBERS:
        raise HTTPException(status.HTTP_409_CONFLICT, "Party is full")
    db.add(PartyMember(party_id=party.id, user_id=user.id))
    db.commit()
    return {"id": party.id, "name": party.name}


@router.get("/{party_id}")
def party_detail(party_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    party = _membership(db, party_id, user)
    rows = db.execute(select(User, UserState).join(PartyMember, PartyMember.user_id == User.id)
                      .outerjoin(UserState, UserState.user_id == User.id)
                      .where(PartyMember.party_id == party.id, User.is_active.is_(True))).all()
    board = []
    for u, st in rows:
        data = (st.data if st else {}) or {}
        xp = int(data.get("xp", 0) or 0)
        stats = data.get("stats") or {}
        # Only level, XP and stats are shared. Points, quests, rewards and face data stay private.
        board.append({"user_id": u.id, "username": u.username, "level": level_from_xp(xp), "xp": xp,
                      "stats": {k: int(v) for k, v in stats.items() if k in ("STR", "INT", "VIT", "DIS", "CHA")},
                      "is_owner": u.id == party.owner_id})
    board.sort(key=lambda r: r["xp"], reverse=True)
    quests = db.scalars(select(PartyQuest).where(PartyQuest.party_id == party.id)
                        .order_by(PartyQuest.created_at)).all()
    return {"id": party.id, "name": party.name, "is_owner": party.owner_id == user.id, "leaderboard": board,
            "quests": [{"id": q.id, "title": q.title, "rank": q.rank, "stat": q.stat, "daily": q.daily,
                        "can_delete": q.created_by == user.id or party.owner_id == user.id} for q in quests]}


@router.post("/{party_id}/quests", status_code=201)
def add_quest(party_id: str, body: PartyQuestIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    party = _membership(db, party_id, user)
    q = PartyQuest(party_id=party.id, created_by=user.id, title=body.title.strip(),
                   rank=body.rank, stat=body.stat, daily=body.daily)
    db.add(q)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "That quest already exists in this party")
    return {"id": q.id}


@router.delete("/{party_id}/quests/{quest_id}", status_code=204)
def delete_quest(party_id: str, quest_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    party = _membership(db, party_id, user)
    q = db.get(PartyQuest, quest_id)
    if not q or q.party_id != party.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such quest")
    if q.created_by != user.id and party.owner_id != user.id:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the creator or the owner can delete it")
    db.delete(q)
    db.commit()


@router.post("/{party_id}/code")
def new_join_code(party_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    party = _owner(db, party_id, user)
    code = new_code()
    party.join_code_hash = sha256(code)
    db.commit()
    return {"join_code": code}


@router.post("/{party_id}/leave", status_code=204)
def leave(party_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    party = _membership(db, party_id, user)
    if party.owner_id == user.id:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "The owner can't leave. Delete the party instead.")
    db.delete(db.get(PartyMember, (party.id, user.id)))
    db.commit()


@router.delete("/{party_id}/members/{member_id}", status_code=204)
def kick(party_id: str, member_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    party = _owner(db, party_id, user)
    if member_id == user.id:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "You can't remove yourself")
    m = db.get(PartyMember, (party.id, member_id))
    if m:
        db.delete(m)
        db.commit()


@router.delete("/{party_id}", status_code=204)
def delete_party(party_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    party = _owner(db, party_id, user)
    db.delete(party)
    db.commit()
