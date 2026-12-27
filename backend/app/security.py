"""Authentication, authorization, SSRF protection, and rate limiting helpers."""

from __future__ import annotations

import hmac
import ipaddress
import os
import re
import socket
import threading
import time
from collections import defaultdict, deque
from typing import Deque, Dict, Optional
from urllib.parse import urlparse

from fastapi import HTTPException, Request

# Read-only webhook host allowlist (Telegram Bot API & Discord webhooks)
ALLOWED_WEBHOOK_HOSTS = frozenset(
    {
        "discord.com",
        "discordapp.com",
        "canary.discord.com",
        "ptb.discord.com",
        "api.telegram.org",
    }
)


def env_bool(name: str, default: bool = False) -> bool:
    val = os.environ.get(name)
    if val is None:
        return default
    return val.strip().lower() in ("1", "true", "yes", "on")


def get_allowed_origins() -> list[str]:
    raw = os.environ.get(
        "VEKTORFX_ALLOWED_ORIGINS",
        "http://localhost:5173,http://127.0.0.1:5173,https://vektorfx.vercel.app",
    )
    origins = [o.strip().rstrip("/") for o in raw.split(",") if o.strip()]
    return origins or ["http://localhost:5173"]


def get_admin_token() -> str:
    return os.environ.get("VEKTORFX_ADMIN_TOKEN", "").strip()


def get_read_token() -> str:
    return os.environ.get("VEKTORFX_READ_TOKEN", "").strip()


def get_bridge_key() -> str:
    return (
        os.environ.get("VEKTORFX_BRIDGE_KEY", "")
        or os.environ.get("VEKTORFX_API_KEY", "")
    ).strip()


def is_insecure_dev() -> bool:
    return env_bool("VEKTORFX_DEV_INSECURE") and not (get_admin_token() or get_read_token() or get_bridge_key())


def _const_eq(provided: str, expected: str) -> bool:
    if not provided or not expected:
        return False
    return hmac.compare_digest(provided.encode("utf-8"), expected.encode("utf-8"))


def extract_bearer_or_header(request: Request, header_name: str = "X-API-Key") -> str:
    auth = request.headers.get("Authorization", "").strip()
    if auth.lower().startswith("bearer "):
        return auth[7:].strip()
    return request.headers.get(header_name, "").strip()


def is_loopback_client(request: Request) -> bool:
    host = request.client.host if request.client else ""
    if host in ("127.0.0.1", "::1", "localhost", "testclient"):
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def get_workspace_id(request: Request) -> str:
    values = request.headers.getlist("X-Workspace-Id")
    workspace = values[0] if values else os.environ.get("VEKTORFX_WORKSPACE_ID", "default")
    if len(values) > 1 or not re.fullmatch(r"[a-z0-9_-]{1,48}", workspace):
        raise HTTPException(status_code=400, detail="Invalid X-Workspace-Id header.")
    return workspace


def require_bridge_auth(request: Request) -> None:
    if os.environ.get("VEKTORFX_SPOOL_DIR"):
        raise HTTPException(status_code=403, detail="File spool is the exclusive MT5 input.")
    expected = get_bridge_key()
    if expected:
        if expected in (get_admin_token(), get_read_token()):
            raise HTTPException(status_code=403, detail="Configure distinct tokens.")
        provided = request.headers.get("X-API-Key", "").strip() or extract_bearer_or_header(request)
        if not _const_eq(provided, expected):
            raise HTTPException(status_code=401, detail="Invalid or missing MT5 bridge API key.")
        return
    if is_insecure_dev() and is_loopback_client(request):
        return
    raise HTTPException(
        status_code=403,
        detail="MT5 ingest disabled until VEKTORFX_BRIDGE_KEY is configured (or VEKTORFX_DEV_INSECURE=1 on loopback).",
    )


def require_admin_auth(request: Request) -> None:
    # The header can select only the workspace bound to this server's admin.
    workspace = os.environ.get("VEKTORFX_WORKSPACE_ID", "default")
    if get_workspace_id(request) != workspace:
        raise HTTPException(status_code=403, detail="Workspace not authorized.")
    expected = get_admin_token()
    if expected:
        if expected in (get_bridge_key(), get_read_token()):
            raise HTTPException(status_code=403, detail="Configure distinct tokens.")
        provided = extract_bearer_or_header(request, "X-Admin-Token")
        if not _const_eq(provided, expected):
            raise HTTPException(status_code=401, detail="Invalid or missing admin token.")
        return
    if is_insecure_dev() and is_loopback_client(request):
        return
    raise HTTPException(
        status_code=403,
        detail="Admin endpoint locked until VEKTORFX_ADMIN_TOKEN is configured (or VEKTORFX_DEV_INSECURE=1 on loopback).",
    )


def read_role_conflict() -> bool:
    read, admin, bridge = get_read_token(), get_admin_token(), get_bridge_key()
    return bool((read and read in (admin, bridge)) or (admin and admin == bridge))


def require_read_auth(request: Request) -> None:
    """Allows read access with READ_TOKEN or ADMIN_TOKEN; open only when unconfigured on loopback dev."""
    if read_role_conflict():
        raise HTTPException(status_code=403, detail="Configure distinct tokens.")
    read_tok = get_read_token()
    admin_tok = get_admin_token()
    if read_tok or admin_tok:
        provided = extract_bearer_or_header(request, "X-Read-Token")
        if _const_eq(provided, read_tok) or _const_eq(provided, admin_tok):
            return
        raise HTTPException(status_code=401, detail="Invalid or missing read-only access token.")
    if is_insecure_dev() and is_loopback_client(request):
        return
    # Allow explicit opt-in public read-only market surface only if configured
    if env_bool("VEKTORFX_PUBLIC_READ_ONLY", default=False):
        return
    raise HTTPException(
        status_code=403,
        detail="Read endpoint locked. Set VEKTORFX_READ_TOKEN (or VEKTORFX_PUBLIC_READ_ONLY=1 / VEKTORFX_DEV_INSECURE=1 for local dev).",
    )


def validate_webhook_url(url: str) -> str:
    """Reject non-HTTPS, non-allowlisted hosts, and private/loopback/metadata targets (SSRF guard)."""
    clean = (url or "").strip()
    if not clean:
        return ""
    parsed = urlparse(clean)
    if parsed.scheme != "https":
        raise ValueError("Webhook URL must use HTTPS.")
    host = (parsed.hostname or "").lower().rstrip(".")
    if not host or host not in ALLOWED_WEBHOOK_HOSTS:
        raise ValueError(
            f"Webhook host '{host or 'empty'}' is not allowed. Permitted: {', '.join(sorted(ALLOWED_WEBHOOK_HOSTS))}."
        )
    # Resolve host and ensure no private/loopback/link-local/reserved IPs
    try:
        infos = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    except socket.gaierror:
        # Allow syntactically valid allowlisted hostnames when offline in tests, still blocking literal private IPs
        return clean
    for info in infos:
        ip_str = info[4][0]
        ip = ipaddress.ip_address(ip_str)
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_reserved:
            raise ValueError("Webhook host resolves to a restricted IP address.")
    return clean


class RateLimiter:
    """Thread-safe sliding-window per-key rate limiter."""

    def __init__(self, max_requests: int = 120, window_seconds: float = 60.0) -> None:
        self.max_requests = max_requests
        self.window_seconds = window_seconds
        self._hits: Dict[str, Deque[float]] = defaultdict(deque)
        self._lock = threading.Lock()

    def check(self, key: str, limit: Optional[int] = None) -> bool:
        now = time.monotonic()
        cap = limit if limit is not None else self.max_requests
        cutoff = now - self.window_seconds
        with self._lock:
            dq = self._hits[key]
            while dq and dq[0] < cutoff:
                dq.popleft()
            if len(dq) >= cap:
                return False
            dq.append(now)
            return True

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()
