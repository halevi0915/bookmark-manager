import json
import os
import uuid
from pathlib import Path
from urllib.parse import urlparse

from fastapi import FastAPI, Request, Form, HTTPException
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from fastapi.responses import RedirectResponse

app = FastAPI(title="Bookmark Manager")

DATA_FILE = Path(os.environ.get("DATA_FILE", "data/bookmarks.txt"))

ALLOWED_SCHEMES = {"http", "https"}

app.mount("/static", StaticFiles(directory="static"), name="static")
templates = Jinja2Templates(directory="templates")


def is_safe_url(url: str) -> bool:
    """Return True only for http/https urls (scheme compared case-insensitively)."""
    return urlparse(url).scheme.lower() in ALLOWED_SCHEMES


def load_bookmarks() -> list[dict]:
    """Read the flat-file db. Each line is a JSON object: {id, url, name, category}.

    Legacy lines in the old `url|name|category` pipe format are still parsed and
    converted, with a fresh uuid id assigned. If any line was legacy or lacked an
    id, the file is re-saved once so ids become stable on disk.
    """
    if not DATA_FILE.exists():
        return []
    bookmarks = []
    needs_resave = False
    with DATA_FILE.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except json.JSONDecodeError:
                obj = None
            if isinstance(obj, dict):
                url = obj.get("url", "")
                if not url:
                    # Records without a url are unusable; skip them.
                    needs_resave = True
                    continue
                bookmark_id = obj.get("id")
                if not bookmark_id:
                    bookmark_id = uuid.uuid4().hex
                    needs_resave = True
                bookmarks.append(
                    {
                        "id": bookmark_id,
                        "url": url,
                        "name": obj.get("name", ""),
                        "category": obj.get("category", ""),
                    }
                )
                continue
            # Legacy fallback: url|name|category
            parts = line.split("|")
            if len(parts) != 3:
                continue
            url, name, category = parts
            bookmarks.append(
                {
                    "id": uuid.uuid4().hex,
                    "url": url,
                    "name": name,
                    "category": category,
                }
            )
            needs_resave = True
    if needs_resave:
        save_bookmarks(bookmarks)
    return bookmarks


def save_bookmarks(bookmarks: list[dict]) -> None:
    """Overwrite the flat-file db, one JSON object per line (JSON Lines)."""
    DATA_FILE.parent.mkdir(parents=True, exist_ok=True)
    with DATA_FILE.open("w", encoding="utf-8") as f:
        for b in bookmarks:
            record = {
                "id": b["id"],
                "url": b["url"],
                "name": b["name"],
                "category": b["category"],
            }
            f.write(json.dumps(record, ensure_ascii=False) + "\n")


@app.get("/")
def home(request: Request):
    bookmarks = load_bookmarks()
    categories: dict[str, list[dict]] = {}
    for b in bookmarks:
        categories.setdefault(b["category"], []).append(b)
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
    return load_bookmarks()


@app.post("/bookmarks")
def add_bookmark(
    url: str = Form(...),
    name: str = Form(...),
    category: str = Form(...),
):
    url = url.strip()
    if not is_safe_url(url):
        raise HTTPException(status_code=400, detail="Unsafe or unsupported URL scheme")
    bookmarks = load_bookmarks()
    bookmarks.append(
        {
            "id": uuid.uuid4().hex,
            "url": url,
            "name": name.strip(),
            "category": category.strip() or "uncategorized",
        }
    )
    save_bookmarks(bookmarks)
    return RedirectResponse("/", status_code=303)


@app.delete("/bookmarks/{bookmark_id}")
def delete_bookmark(bookmark_id: str):
    bookmarks = load_bookmarks()
    for i, b in enumerate(bookmarks):
        if b["id"] == bookmark_id:
            del bookmarks[i]
            save_bookmarks(bookmarks)
            return {"status": "deleted"}
    raise HTTPException(status_code=404, detail="Bookmark not found")
