from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from . import admin, auth, bookings, fleet, payments, support, verification
from .db import ROOT, connect, initialize, transaction
from .settings import Settings

STATIC = ROOT / "static"


def create_app(settings=None):
    settings = settings or Settings.from_env()

    @asynccontextmanager
    async def lifespan(application):
        settings.validate()
        initialize(settings.database)
        db = connect(settings.database)
        try:
            with transaction(db):
                verification.expired_proofs(db)
        finally:
            db.close()
        yield

    app = FastAPI(title="MotoLane | Rent Vehicle Management System", version="1.0.0", lifespan=lifespan)
    app.state.settings = settings

    @app.middleware("http")
    async def response_headers(request: Request, call_next):
        if request.method in {"POST", "PUT", "PATCH"} and request.url.path.startswith("/api/"):
            limit = (15 if request.url.path == "/api/verification" else 2 if request.url.path.endswith("/photos") else 1) * 1024 * 1024
            length = request.headers.get("content-length", "")
            if not length.isdecimal() and request.headers.get("transfer-encoding"):
                return JSONResponse({"detail": "Provide a content length for this upload."}, status_code=411)
            if length.isdecimal() and int(length) > limit:
                return JSONResponse({"detail": "Request is too large."}, status_code=413)
        response = await call_next(request)
        if request.url.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["X-Frame-Options"] = "DENY"
        return response

    for module in (auth, fleet, bookings, payments, verification, admin, support):
        app.include_router(module.router)

    @app.get("/", include_in_schema=False)
    def index():
        return FileResponse(STATIC / "index.html")

    @app.get("/api/config", tags=["Configuration"])
    def config(db=Depends(auth.database)):
        demo = db.execute("SELECT 1 FROM ledger WHERE reference='demo-seed'").fetchone()
        return {"payment_mode": settings.gateway, "demo_accounts": demo is not None,
                "gst_percent": settings.gst_percent, "gst_refundable": settings.gst_refundable}

    app.mount("/static", StaticFiles(directory=STATIC), name="static")
    return app


app = create_app()
