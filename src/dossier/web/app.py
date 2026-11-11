"""FastAPI workbench: server-rendered pages + SSE job progress."""

from __future__ import annotations

import re
import secrets
from urllib.parse import parse_qs, urlparse

from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from dossier.paths import TomlConfigError
from dossier.web.context import CSRF_COOKIE, STATIC
from dossier.web.routers import ask, jobs, locker, match, review, settings, tailor

_LOOPBACK = frozenset({"127.0.0.1", "::1", "testclient", "localhost"})
_BODY_CAP = 2_000_000


def _csrf_from_body(body: bytes, ctype: str) -> str:
    if "application/x-www-form-urlencoded" in ctype:
        return (parse_qs(body.decode("utf-8"), keep_blank_values=True).get("csrf_token") or [""])[0]
    if "multipart/form-data" in ctype:
        m = re.search(rb'name="csrf_token"\r\n\r\n([^\r\n]+)', body)
        if m:
            return m.group(1).decode("utf-8", "replace")
    return ""


def _replay_body(request: Request, body: bytes) -> Request:
    async def receive():
        return {"type": "http.request", "body": body, "more_body": False}

    replayed = Request(request.scope, receive)
    replayed.state.csrf_token = request.state.csrf_token
    return replayed


def _csrf_set_cookie(request: Request) -> bool:
    path = request.url.path
    if path.startswith("/static/"):
        return False
    had_cookie = bool(request.cookies.get(CSRF_COOKIE))
    fragment = path.startswith(("/partials/", "/api/")) or bool(
        request.headers.get("HX-Request")
    )
    if request.method in {"GET", "HEAD", "OPTIONS"}:
        return had_cookie or not fragment
    return True


def _request_host(request: Request) -> str:
    return (request.headers.get("host") or "").split(":")[0].lower()


def _csrf_origin_ok(request: Request) -> bool:
    """Loopback forms: trust Origin/Referer hosts, not Sec-Fetch-Site alone."""
    req_host = _request_host(request)
    origin = (request.headers.get("origin") or "").strip()
    if origin and origin.lower() != "null":
        origin_host = (urlparse(origin).hostname or "").lower()
        if origin_host and origin_host not in _LOOPBACK and origin_host != req_host:
            return False
    referer = request.headers.get("referer") or ""
    if referer:
        ref_host = (urlparse(referer).hostname or "").lower()
        if ref_host and ref_host not in _LOOPBACK and ref_host != req_host:
            return False
    return True


def _csrf_reject(request: Request) -> HTMLResponse | RedirectResponse:
    ref = request.headers.get("referer") or ""
    path = urlparse(ref).path if ref else ""
    if path.startswith("/"):
        return RedirectResponse(f"{path}?err=csrf", status_code=303)
    return HTMLResponse("csrf rejected", status_code=403)


def create_app() -> FastAPI:
    app = FastAPI(title="Dossier", docs_url=None, redoc_url=None)
    app.mount("/static", StaticFiles(directory=str(STATIC)), name="static")

    @app.middleware("http")
    async def harden(request: Request, call_next):
        client = request.client.host if request.client else ""
        if client not in _LOOPBACK:
            return HTMLResponse("loopback only", status_code=403)
        length = request.headers.get("content-length")
        if length and length.isdigit() and int(length) > _BODY_CAP:
            return HTMLResponse("payload too large", status_code=413)
        token = request.cookies.get(CSRF_COOKIE) or secrets.token_urlsafe(32)
        request.state.csrf_token = token
        mutating = request.method not in {"GET", "HEAD", "OPTIONS"}
        if mutating and client != "testclient":
            if not _csrf_origin_ok(request):
                return _csrf_reject(request)
            cookie = request.cookies.get(CSRF_COOKIE) or ""
            header = request.headers.get("x-csrf-token") or ""
            form_token = ""
            ctype = (request.headers.get("content-type") or "").lower()
            if "form" in ctype:
                body = await request.body()
                form_token = _csrf_from_body(body, ctype)
                request = _replay_body(request, body)
            if cookie and header != cookie and form_token != cookie:
                return _csrf_reject(request)
        try:
            response = await call_next(request)
        except Exception as extra:
            if isinstance(extra, TomlConfigError):
                return HTMLResponse(
                    f"<h1>dossier.toml is invalid</h1><p>{extra}</p>",
                    status_code=400,
                )
            raise
        if _csrf_set_cookie(request):
            response.set_cookie(
                CSRF_COOKIE,
                token,
                httponly=False,
                samesite="strict",
                path="/",
            )
        if (
            request.method in {"GET", "HEAD"}
            and not request.url.path.startswith("/static/")
        ):
            response.headers["Cache-Control"] = "no-store"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Content-Security-Policy"] = "default-src 'self'"
        response.headers["X-Content-Type-Options"] = "nosniff"
        return response

    from dossier.jobs import recover_interrupted

    recover_interrupted()
    app.include_router(locker.router)
    app.include_router(review.router)
    app.include_router(ask.router)
    app.include_router(match.router)
    app.include_router(tailor.router)
    app.include_router(settings.router)
    app.include_router(jobs.router)
    return app


def serve(*, host: str = "127.0.0.1", port: int = 8766) -> None:
    import uvicorn

    if host not in {"127.0.0.1", "localhost", "::1"}:
        raise ValueError("workbench binds loopback only")
    uvicorn.run(create_app(), host=host, port=port, log_level="warning")
