"""Admin commands. Run inside the API container:

    docker compose exec api python -m app.cli create-admin <username>
    docker compose exec api python -m app.cli invite [--admin] [--hours 72]
"""
import argparse
import getpass
import sys
from datetime import datetime, timedelta, timezone

from sqlalchemy import select

from .db import Base, SessionLocal, engine
from .models import Invite, User, UserState
from .schemas import RegisterIn
from .security import hash_password, new_code, sha256


def main() -> None:
    p = argparse.ArgumentParser(prog="app.cli")
    sub = p.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("create-admin")
    a.add_argument("username")
    i = sub.add_parser("invite")
    i.add_argument("--admin", action="store_true")
    i.add_argument("--hours", type=int, default=72)
    args = p.parse_args()
    Base.metadata.create_all(engine)
    with SessionLocal() as db:
        if args.cmd == "create-admin":
            pw = getpass.getpass("Password (10+ chars): ")
            if pw != getpass.getpass("Repeat password: "):
                sys.exit("Passwords don't match")
            try:
                body = RegisterIn(invite_code="x", username=args.username, password=pw)
            except Exception as e:  # pydantic validation message
                sys.exit(str(e))
            if db.scalar(select(User).where(User.username == body.username)):
                sys.exit("Username taken")
            u = User(username=body.username, password_hash=hash_password(pw), role="admin")
            db.add(u)
            db.flush()
            db.add(UserState(user_id=u.id, data={}, version=0))
            db.commit()
            print(f"Admin '{u.username}' created.")
        else:
            code = new_code()
            db.add(Invite(code_hash=sha256(code), kind="signup", role="admin" if args.admin else "user",
                          expires_at=datetime.now(timezone.utc) + timedelta(hours=args.hours)))
            db.commit()
            print(f"Invite code ({'admin' if args.admin else 'user'}, valid {args.hours} h): {code}")


if __name__ == "__main__":
    main()
