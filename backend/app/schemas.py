"""Pydantic request/response models for the persistence API (auth only).

Vehicle / claim / settings payloads are passed through as raw JSON objects whose
shape is owned by the frontend TypeScript types, so they are not duplicated here.
"""

from typing import Optional

from pydantic import BaseModel, EmailStr  # type: ignore


class SignupIn(BaseModel):
    name: str
    phone: str
    password: str
    email: Optional[str] = None


class LoginIn(BaseModel):
    phone: str
    password: str


class PublicUser(BaseModel):
    name: str
    phone: str
    email: Optional[str] = None


class AuthOut(BaseModel):
    token: str
    user: PublicUser


class ForgotPasswordIn(BaseModel):
    phone: str   # The user's registered phone number; backend looks up their email


class ResetPasswordIn(BaseModel):
    token: str
    new_password: str
