import json
import os
import platform
import threading
import time
import uuid
from pathlib import Path
from urllib.parse import urlparse

import psutil
from fastapi import FastAPI, Request, Form, HTTPException
from starlette.datastructures import UploadFile
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from fastapi.responses import RedirectResponse, JSONResponse, Response

app = FastAPI(title="Bookmark Manager")

DATA_FILE = Path(os.environ.get("DATA_FILE", "data/state.json"))

HOST = os.environ.get("APP_HOST", "127.0.0.1")
PORT = int(os.environ.get("APP_PORT", "8000"))

ALLOWED_SCHEMES = {"http", "https"}

app.mount("/static", StaticFiles(directory="static"), name="static")
templates = Jinja2Templates(directory="templates")

_state_lock = threading.Lock()


def default_state() -> dict:
    """Return a fresh, fully-populated state document."""
    return {
        "bookmarks": [],
        "board": {
            "columns": [
                {"id": "col-todo", "name": "To Do"},
                {"id": "col-doing", "name": "Doing"},
                {"id": "col-done", "name": "Done"},
            ],
            "cards": [],
        },
        "scratchpad": "",
        "settings": {},
    }


def load_state() -> dict:
    """Read the consolidated state file.

    Creates the parent directory if needed. If the file is absent or only
    partially populated, the default state is merged in for any missing
    top-level keys.
    """
    DATA_FILE.parent.mkdir(parents=True, exist_ok=True)
    state = default_state()
    if DATA_FILE.exists():
        with DATA_FILE.open("r", encoding="utf-8") as f:
            stored = json.load(f)
        if isinstance(stored, dict):
            for key, value in stored.items():
                state[key] = value
    return state


def save_state(state: dict) -> None:
    """Persist the full state atomically.

    Writes to a temporary file in the same directory, then os.replace() into
    place. Guarded by a lock so concurrent writers don't corrupt the file.
    """
    DATA_FILE.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(state, ensure_ascii=False, indent=2)
    with _state_lock:
        tmp = DATA_FILE.with_name(DATA_FILE.name + ".tmp")
        with tmp.open("w", encoding="utf-8") as f:
            f.write(payload)
        os.replace(tmp, DATA_FILE)


def _new_id() -> str:
    return uuid.uuid4().hex


@app.get("/")
def home(request: Request):
    state = load_state()
    categories: dict[str, list[dict]] = {}
    for b in state["bookmarks"]:
        category = b.get("category") or "uncategorized"
        categories.setdefault(category, []).append(b)
    return templates.TemplateResponse(
        request,
        "index.html",
        {
            "categories": categories,
            "category_names": sorted(categories.keys()),
            "is_safe_url": is_safe_url,
        },
    )


# ---------------------------------------------------------------------------
# Legacy form endpoints (kept working until the dashboard UI fully migrates).
# ---------------------------------------------------------------------------


@app.get("/bookmarks")
def get_bookmarks():
    return load_state()["bookmarks"]


@app.post("/bookmarks")
def add_bookmark_form(
    url: str = Form(...),
    name: str = Form(...),
    category: str = Form(...),
):
    state = load_state()
    state["bookmarks"].append(
        {
            "id": _new_id(),
            "url": url,
            "name": name.strip(),
            "category": category.strip() or "uncategorized",
        }
    )
    save_state(state)
    return RedirectResponse("/", status_code=303)


# ---------------------------------------------------------------------------
# Bookmarks JSON API
# ---------------------------------------------------------------------------


@app.get("/api/bookmarks")
def api_list_bookmarks():
    return load_state()["bookmarks"]


@app.post("/api/bookmarks")
async def api_create_bookmark(request: Request):
    body = await request.json()
    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail="Invalid bookmark body")
    bookmark = {
        "id": _new_id(),
        # URL is stored verbatim: any scheme/host is accepted, no validation.
        "url": body.get("url", ""),
        "name": body.get("name", ""),
        "category": (body.get("category") or "").strip() or "uncategorized",
    }
    state = load_state()
    state["bookmarks"].append(bookmark)
    save_state(state)
    return bookmark


@app.put("/api/bookmarks/{bookmark_id}")
async def api_update_bookmark(bookmark_id: str, request: Request):
    body = await request.json()
    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail="Invalid bookmark body")
    state = load_state()
    for bookmark in state["bookmarks"]:
        if bookmark.get("id") == bookmark_id:
            if "url" in body:
                bookmark["url"] = body.get("url", "")
            if "name" in body:
                bookmark["name"] = body.get("name", "")
            if "category" in body:
                bookmark["category"] = (
                    body.get("category") or ""
                ).strip() or "uncategorized"
            save_state(state)
            return bookmark
    raise HTTPException(status_code=404, detail="Bookmark not found")


@app.delete("/api/bookmarks/{bookmark_id}")
def api_delete_bookmark(bookmark_id: str):
    state = load_state()
    for i, bookmark in enumerate(state["bookmarks"]):
        if bookmark.get("id") == bookmark_id:
            state["bookmarks"].pop(i)
            save_state(state)
            return {"status": "deleted", "id": bookmark_id}
    raise HTTPException(status_code=404, detail="Bookmark not found")


# ---------------------------------------------------------------------------
# Board JSON API
# ---------------------------------------------------------------------------


@app.get("/api/board")
def api_get_board():
    return load_state()["board"]


@app.put("/api/board")
async def api_put_board(request: Request):
    body = await request.json()
    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail="Invalid board body")

    raw_columns = body.get("columns") or []
    raw_cards = body.get("cards") or []

    columns = []
    for col in raw_columns:
        if not isinstance(col, dict):
            continue
        columns.append(
            {
                "id": col.get("id") or _new_id(),
                "name": col.get("name", ""),
            }
        )

    valid_column_ids = {col["id"] for col in columns}
    fallback_column_id = columns[0]["id"] if columns else None

    cards = []
    for card in raw_cards:
        if not isinstance(card, dict):
            continue
        column_id = card.get("columnId")
        # Reassign orphaned cards to the first column instead of erroring.
        if column_id not in valid_column_ids:
            column_id = fallback_column_id
        cards.append(
            {
                "id": card.get("id") or _new_id(),
                "columnId": column_id,
                "name": card.get("name", ""),
                "description": card.get("description", ""),
            }
        )

    board = {"columns": columns, "cards": cards}
    state = load_state()
    state["board"] = board
    save_state(state)
    return board


# ---------------------------------------------------------------------------
# Scratchpad JSON API
# ---------------------------------------------------------------------------


@app.get("/api/scratchpad")
def api_get_scratchpad():
    return {"text": load_state().get("scratchpad", "")}


@app.put("/api/scratchpad")
async def api_put_scratchpad(request: Request):
    body = await request.json()
    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail="Invalid scratchpad body")
    text = body.get("text", "")
    state = load_state()
    state["scratchpad"] = text
    save_state(state)
    return {"text": text}


# ---------------------------------------------------------------------------
# Server info JSON API (read-only host metrics via psutil; no shell execution)
# ---------------------------------------------------------------------------


@app.get("/api/server-info")
def api_server_info():
    vmem = psutil.virtual_memory()
    disk = psutil.disk_usage("/")
    boot_time = psutil.boot_time()
    uptime_seconds = max(0, int(time.time() - boot_time))

    try:
        load1, load5, load15 = psutil.getloadavg()
        load_average = [load1, load5, load15]
    except (OSError, AttributeError):
        load_average = None

    return {
        "cpu": {
            "percent": psutil.cpu_percent(interval=0.1),
            "count": psutil.cpu_count(),
            "load_average": load_average,
        },
        "memory": {
            "total": int(vmem.total),
            "used": int(vmem.used),
            "available": int(vmem.available),
            "percent": vmem.percent,
        },
        "disk": {
            "total": int(disk.total),
            "used": int(disk.used),
            "free": int(disk.free),
            "percent": disk.percent,
        },
        "boot_time": int(boot_time),
        "uptime_seconds": uptime_seconds,
        "hostname": platform.node(),
        "platform": platform.platform(),
    }


# ---------------------------------------------------------------------------
# Export / Import JSON API
# ---------------------------------------------------------------------------


@app.get("/api/export")
def api_export():
    state = load_state()
    payload = json.dumps(state, ensure_ascii=False, indent=2)
    return Response(
        content=payload,
        media_type="application/json",
        headers={
            "Content-Disposition": 'attachment; filename="dashboard-state.json"'
        },
    )


@app.post("/api/import")
async def api_import(request: Request):
    """Import full state from an uploaded file or a raw JSON body.

    Accepts a multipart upload (field name ``file``) or a raw JSON request
    body. Only malformed JSON is rejected (400); any valid JSON object is
    merged over the defaults.
    """
    raw: bytes = b""
    content_type = request.headers.get("content-type", "")
    if content_type.startswith("multipart/form-data"):
        form = await request.form()
        upload = form.get("file")
        if isinstance(upload, UploadFile):
            raw = await upload.read()
        elif upload is not None:
            raw = str(upload).encode("utf-8")
    else:
        raw = await request.body()

    try:
        text = raw.decode("utf-8") if isinstance(raw, bytes) else raw
        imported = json.loads(text)
    except (json.JSONDecodeError, UnicodeDecodeError, ValueError):
        raise HTTPException(status_code=400, detail="Invalid JSON")

    if not isinstance(imported, dict):
        raise HTTPException(status_code=400, detail="Invalid JSON")

    # Merge over defaults so partial/old files still import cleanly.
    state = default_state()
    for key, value in imported.items():
        state[key] = value
    save_state(state)
    return state


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host=HOST, port=PORT)
