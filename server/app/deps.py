import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

from .db import get_db
from .models import User
from .security import decode_access_token

_bearer = HTTPBearer(auto_error=False)
UNAUTH = HTTPException(status.HTTP_401_UNAUTHORIZED, "Not authenticated",
                       headers={"WWW-Authenticate": "Bearer"})


def current_user(creds: HTTPAuthorizationCredentials | None = Depends(_bearer),
                 db: Session = Depends(get_db)) -> User:
    if not creds:
        raise UNAUTH
    try:
        payload = decode_access_token(creds.credentials)
    except jwt.PyJWTError:
        raise UNAUTH
    user = db.get(User, payload["sub"])
    # Disabled users and tokens issued before a password change / logout-all are rejected.
    if not user or not user.is_active or user.token_version != payload.get("tv"):
        raise UNAUTH
    return user


def admin_user(user: User = Depends(current_user)) -> User:
    if user.role != "admin":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Admin only")
    return user
