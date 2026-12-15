import re
from typing import Literal

from pydantic import BaseModel, Field, field_validator

USERNAME_RE = re.compile(r"^[a-z0-9_]{3,32}$")
Rank = Literal["E", "D", "C", "B", "A", "S"]
Stat = Literal["STR", "INT", "VIT", "DIS", "CHA"]


def _password(v: str) -> str:
    if len(v) < 10:
        raise ValueError("Password must be at least 10 characters")
    if len(v) > 128:
        raise ValueError("Password is too long")
    return v


class RegisterIn(BaseModel):
    invite_code: str = Field(max_length=40)
    username: str
    password: str

    @field_validator("username")
    @classmethod
    def _u(cls, v: str) -> str:
        v = v.strip().lower()
        if not USERNAME_RE.match(v):
            raise ValueError("Username: 3-32 characters, a-z, 0-9 or _")
        return v

    @field_validator("password")
    @classmethod
    def _p(cls, v: str) -> str:
        return _password(v)


class LoginIn(BaseModel):
    username: str = Field(max_length=64)
    password: str = Field(max_length=128)


class RefreshIn(BaseModel):
    refresh_token: str = Field(max_length=200)


class ChangePasswordIn(BaseModel):
    current_password: str = Field(max_length=128)
    new_password: str
    @field_validator("new_password")
    @classmethod
    def _p(cls, v: str) -> str:
        return _password(v)


class ResetPasswordIn(BaseModel):
    username: str = Field(max_length=64)
    reset_code: str = Field(max_length=40)
    new_password: str
    @field_validator("new_password")
    @classmethod
    def _p(cls, v: str) -> str:
        return _password(v)


class UserOut(BaseModel):
    id: str
    username: str
    role: str
    is_active: bool


class TokensOut(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"
    expires_in: int
    user: UserOut


class StateIn(BaseModel):
    data: dict
    base_version: int = Field(ge=0)


class InviteIn(BaseModel):
    role: Literal["user", "admin"] = "user"
    expires_hours: int = Field(default=72, ge=1, le=24 * 30)


class UserPatch(BaseModel):
    is_active: bool | None = None
    role: Literal["user", "admin"] | None = None


class PartyIn(BaseModel):
    name: str = Field(min_length=1, max_length=40)


class JoinIn(BaseModel):
    code: str = Field(max_length=40)


class PartyQuestIn(BaseModel):
    title: str = Field(min_length=1, max_length=80)
    rank: Rank
    stat: Stat
    daily: bool = False
