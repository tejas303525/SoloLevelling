"""Settings, read from environment variables (see .env.example)."""
import os


def _req(name: str) -> str:
    v = os.environ.get(name, "")
    if not v:
        raise RuntimeError(f"Missing required environment variable {name}")
    return v


class Settings:
    def __init__(self) -> None:
        self.database_url = _req("DATABASE_URL")
        self.jwt_secret = _req("JWT_SECRET")
        if len(self.jwt_secret) < 32:
            raise RuntimeError("JWT_SECRET must be at least 32 characters")
        self.access_ttl_min = int(os.environ.get("ACCESS_TOKEN_MINUTES", "15"))
        self.refresh_ttl_days = int(os.environ.get("REFRESH_TOKEN_DAYS", "30"))
        self.allowed_origins = [o.strip() for o in os.environ.get(
            "ALLOWED_ORIGINS", "https://tejas303525.github.io").split(",") if o.strip()]
        self.docs_enabled = os.environ.get("DOCS_ENABLED", "false").lower() == "true"
        self.max_state_bytes = int(os.environ.get("MAX_STATE_BYTES", str(1_000_000)))
        self.max_face_bytes = int(os.environ.get("MAX_FACE_BYTES", str(200_000)))
        self.max_face_entries = int(os.environ.get("MAX_FACE_ENTRIES", "200"))


settings = Settings()
