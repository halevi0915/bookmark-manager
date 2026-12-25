import json
import os
import threading
from pathlib import Path
from urllib.parse import urlparse

from fastapi import FastAPI, Request, Form, HTTPException
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from fastapi.responses import RedirectResponse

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


@app.get("/")
def home(request: Request):
    state = load_state()
    categories: dict[str, list[dict]] = {}
    for i, b in enumerate(state["bookmarks"]):
        category = b.get("category") or "uncategorized"
        categories.setdefault(category, []).append({**b, "id": i})
    return templates.TemplateResponse(
        request,
        "index.html",
        {
            "categories": categories,
            "category_names": sorted(categories.keys()),
            "is_safe_url": is_safe_url,
        },
    )


@app.get("/bookmarks")
def get_bookmarks():
    return load_state()["bookmarks"]


@app.post("/bookmarks")
def add_bookmark(
    url: str = Form(...),
    name: str = Form(...),
    category: str = Form(...),
):
    state = load_state()
    state["bookmarks"].append(
        {
            "id": uuid.uuid4().hex,
            "url": url,
            "name": name.strip(),
            "category": category.strip() or "uncategorized",
        }
    )
    save_state(state)
    return RedirectResponse("/", status_code=303)


@app.delete("/bookmarks/{index}")
def delete_bookmark(index: int):
    state = load_state()
    if index < 0 or index >= len(state["bookmarks"]):
        raise HTTPException(status_code=404, detail="Bookmark not found")
    state["bookmarks"].pop(index)
    save_state(state)
    return {"status": "deleted"}


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host=HOST, port=PORT)
