"""Entry point:  cd copilot && python -m app.main   (or: uvicorn app.main:app --port 8000)"""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, HTMLResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles

from .api import build_router
from .config import Settings, get_settings
from .integrations.clickhouse_store import EventStore, build_event_store
from .integrations.gradium_voice import Voice, build_voice
from .integrations.tavily_search import WebResearch, build_web_research
from .integrations.vonage_sms import HomeownerMessenger
from .pipeline.orchestrator import Copilot
from .store import VisitStore

WEB = Path(__file__).resolve().parents[1] / "web"
PROTOTYPE_DIST = Path(__file__).resolve().parents[2] / "frontend" / "prototype" / "dist"
log = logging.getLogger("copilot")


@dataclass
class Context:
    settings: Settings
    store: VisitStore
    copilot: Copilot
    events: EventStore
    research: WebResearch
    voice: Voice
    messenger: HomeownerMessenger


def create_app(settings: Settings | None = None, copilot: Copilot | None = None) -> FastAPI:
    s = settings or get_settings()
    store = copilot.store if copilot else VisitStore(s.data_dir)
    try:
        events = build_event_store(s)
    except Exception:  # noqa: BLE001  offline: no ClickHouse
        events = EventStore(None)
    cop = copilot or Copilot(s, store, events)
    if cop.events is None:
        cop.events = events
    ctx = Context(s, store, cop, events, build_web_research(s), build_voice(s), HomeownerMessenger(s))

    app = FastAPI(title="Site Visit Copilot", version="0.3")
    app.state.ctx = ctx

    @app.middleware("http")
    async def log_requests(request: Request, call_next):
        t0 = time.perf_counter()
        resp = await call_next(request)
        resp.headers["X-Content-Type-Options"] = "nosniff"
        resp.headers["X-Frame-Options"] = "SAMEORIGIN"
        resp.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        if request.url.path.startswith("/api/") and request.method != "GET":
            events.log("api", path=request.url.path.split("/")[2] if request.url.path.count("/") > 1 else "",
                       status=resp.status_code, duration_ms=(time.perf_counter() - t0) * 1000,
                       method=request.method, mode=cop.effective_mode())
        return resp

    app.include_router(build_router(ctx))

    @app.get("/")
    async def index():
        return FileResponse(WEB / "index.html")

    @app.get("/app")
    async def prototype_redirect():
        return RedirectResponse("/app/", status_code=307)

    @app.get("/app/")
    async def prototype_index():
        index_file = PROTOTYPE_DIST / "index.html"
        if not index_file.is_file():
            return Response("Prototype not built. Run npm run build in frontend/prototype.", status_code=503)
        html = index_file.read_text(encoding="utf-8")
        html = html.replace("<head>", '<head><script>window.__SVC_API__={base:"",user:"anna"}</script>', 1)
        return HTMLResponse(html)

    if PROTOTYPE_DIST.exists():
        app.mount("/app", StaticFiles(directory=PROTOTYPE_DIST, html=True), name="prototype")

    if WEB.exists():
        app.mount("/web", StaticFiles(directory=WEB), name="web")
    return app


app = create_app()


if __name__ == "__main__":
    import uvicorn

    logging.basicConfig(level=logging.INFO)
    uvicorn.run(app, host="127.0.0.1", port=8000)
