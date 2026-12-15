from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .config import settings
from .db import Base, engine
from .routers import admin, auth, me, parties


@asynccontextmanager
async def lifespan(_app):
    Base.metadata.create_all(engine)
    yield


app = FastAPI(title="Ascend server", version="1.0.0", lifespan=lifespan,
              docs_url="/docs" if settings.docs_enabled else None,
              redoc_url=None, openapi_url="/openapi.json" if settings.docs_enabled else None)

# Only the listed web origins may call the API from a browser. Tokens are sent in the
# Authorization header (no cookies), so credentials mode is off.
app.add_middleware(CORSMiddleware, allow_origins=settings.allowed_origins, allow_credentials=False,
                   allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
                   allow_headers=["Authorization", "Content-Type"], max_age=600)


@app.middleware("http")
async def security_headers(request, call_next):
    resp = await call_next(request)
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["Referrer-Policy"] = "no-referrer"
    resp.headers["Cache-Control"] = "no-store"
    return resp


@app.get("/health")
def health():
    return {"status": "ok"}


for r in (auth.router, me.router, admin.router, parties.router):
    app.include_router(r)
