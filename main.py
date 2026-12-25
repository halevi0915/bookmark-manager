import json
import os
import platform
import threading
import time
import uuid
from pathlib import Path

import psutil
from fastapi import FastAPI, Request, Form, HTTPException
from starlette.datastructures import UploadFile
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from fastapi.responses import RedirectResponse, JSONResponse, Response

app = FastAPI(title="Bookmark Manager")

DATA_FILE = Path(os.environ.get("DATA_FILE", "data/state.json"))

HOST = os.environ.get("APP_HOST", "127.0.0.1")
PORT = int(os.environ.get("APP_PORT", "8080"))

# When this container bind-mounts the host procfs (e.g. host /proc at
# /host/proc) and HOST_PROC points psutil at it, psutil reads the host's
# CPU / memory / load / process tables instead of the container's. Done at
# import time, best-effort: a bad value must never crash the import, and an
# unset/empty HOST_PROC leaves psutil on its default (local dev / sandbox /
# host-run behaviour is unchanged).
HOST_PROC = os.environ.get("HOST_PROC")
if HOST_PROC:
    try:
        # Only redirect if the path actually looks like a procfs, so a bad
        # value cannot leave psutil pointed at a missing directory (which would
        # make every read in this module fail). Falls back to the default.
        if os.path.isdir(HOST_PROC):
            psutil.PROCFS_PATH = HOST_PROC
    except (AttributeError, OSError, ValueError):
        pass

# When set, disk usage is measured against the host root mounted inside the
# container (e.g. host / at /host/root). '/' maps to HOST_ROOT, '/home' to
# HOST_ROOT/home, and reported mountpoints are mapped back to the real host
# path. Unset => measure the container/host's own filesystem as before.
HOST_ROOT = os.environ.get("HOST_ROOT") or None

# Physical-filesystem policy. We use a DENYLIST of virtual/pseudo fstypes
# rather than an allowlist of real ones: a denylist reliably yields "the
# physical disks in the machine" across distros and kernels without having to
# enumerate every possible real fstype (ext*, xfs, btrfs, zfs, f2fs, vfat,
# exfat, ntfs, apfs, ...), which drifts over time. Anything not in the denylist
# (and not a non-disk fuse.* type) is treated as a real disk.
_VIRTUAL_FSTYPES = frozenset(
    {
        "overlay",
        "overlay2",
        "tmpfs",
        "devtmpfs",
        "squashfs",
        "aufs",
        "proc",
        "sysfs",
        "cgroup",
        "cgroup2",
        "devpts",
        "mqueue",
        "ramfs",
        "nsfs",
        "tracefs",
        "debugfs",
        "autofs",
        "fusectl",
        "securityfs",
        "pstore",
        "bpf",
        "configfs",
        "hugetlbfs",
        "binfmt_misc",
    }
)


def _is_physical_fs(fstype: str) -> bool:
    """Return True if fstype looks like a real on-disk filesystem.

    Excludes the virtual/pseudo fstypes in the denylist and drops fuse.*
    helper mounts (e.g. fuse.portal, fuse.gvfsd) which are not physical disks.
    An empty/unknown fstype is treated as non-physical.
    """
    if not fstype:
        return False
    ft = fstype.lower()
    if ft in _VIRTUAL_FSTYPES:
        return False
    if ft.startswith("fuse."):
        return False
    return True


def _parse_mounts_file(path: str):
    """Best-effort parse of a /proc/mounts-style file.

    Returns a list of (device, mountpoint, fstype) tuples. Fields 2 and 4 use
    octal escapes for spaces (\\040) etc.; decode them. Never raises.
    """
    entries = []
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                parts = line.split()
                if len(parts) < 3:
                    continue
                device = _unescape_mount_field(parts[0])
                mountpoint = _unescape_mount_field(parts[1])
                fstype = parts[2]
                entries.append((device, mountpoint, fstype))
    except OSError:
        return []
    return entries


def _unescape_mount_field(field: str) -> str:
    """Decode the octal escapes used in /proc/mounts fields (space, tab...)."""
    if "\\" not in field:
        return field
    out = []
    i = 0
    n = len(field)
    while i < n:
        ch = field[i]
        if ch == "\\" and i + 3 < n and field[i + 1 : i + 4].isdigit():
            try:
                out.append(chr(int(field[i + 1 : i + 4], 8)))
                i += 4
                continue
            except ValueError:
                pass
        out.append(ch)
        i += 1
    return "".join(out)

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
            # Only copy keys that exist in the current schema so retired keys
            # from older state files are dropped gracefully instead of being
            # carried forward and re-saved.
            for key in state:
                if key in stored:
                    state[key] = stored[key]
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
    # The dashboard shell holds no user data; all content is injected
    # client-side via the JSON API. Autoescape stays on by default.
    return templates.TemplateResponse(request, "index.html", {})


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
# Server info JSON API (read-only host metrics via psutil; no shell execution)
# ---------------------------------------------------------------------------


@app.get("/api/server-info")
def api_server_info():
    vmem = psutil.virtual_memory()
    swap = psutil.swap_memory()
    boot_time = psutil.boot_time()
    uptime_seconds = max(0, int(time.time() - boot_time))

    try:
        load1, load5, load15 = psutil.getloadavg()
        load_average = [load1, load5, load15]
    except (OSError, AttributeError):
        load_average = None

    # Process count. With HOST_PROC set this counts host processes. Best-effort.
    try:
        process_count = len(psutil.pids())
    except (OSError, AttributeError):
        process_count = None

    # CPU frequency is unavailable on some platforms/containers.
    try:
        freq = psutil.cpu_freq()
        freq_mhz = float(freq.current) if freq and freq.current else None
    except (OSError, AttributeError, NotImplementedError):
        freq_mhz = None

    # Physical disks only. The list is filtered to real on-disk filesystems
    # (see _is_physical_fs) so the panel is never flooded with overlay/tmpfs
    # and other virtual mounts. When HOST_ROOT is set, usage is measured
    # against the host root mounted inside the container and the reported
    # mountpoint is mapped back to the real host path.
    disks = []
    seen = set()  # (device, real_mountpoint) for dedup

    # Enumerate candidate partitions. With HOST_PROC set, psutil.disk_partitions
    # already reflects the host mounts; fall back to parsing the host mounts
    # file when psutil returns nothing (e.g. procfs quirks inside a container).
    partitions = []
    try:
        for part in psutil.disk_partitions(all=False):
            partitions.append((part.device, part.mountpoint, part.fstype))
    except (OSError, AttributeError):
        partitions = []

    if HOST_ROOT and not partitions:
        for candidate in (HOST_PROC, HOST_ROOT):
            if not candidate:
                continue
            mounts_path = (
                os.path.join(candidate, "mounts")
                if candidate == HOST_PROC
                else os.path.join(candidate, "proc", "mounts")
            )
            partitions = _parse_mounts_file(mounts_path)
            if partitions:
                break

    for device, mountpoint, fstype in partitions:
        if not _is_physical_fs(fstype):
            continue

        if HOST_ROOT:
            # Measure against the host-root-prefixed path: '/' -> HOST_ROOT,
            # '/home' -> HOST_ROOT/home. Report the real host mountpoint.
            usage_path = os.path.join(HOST_ROOT, mountpoint.lstrip("/"))
            real_mountpoint = mountpoint
            if mountpoint.startswith(HOST_ROOT):
                stripped = mountpoint[len(HOST_ROOT):]
                real_mountpoint = "/" + stripped.lstrip("/") if stripped else "/"
        else:
            usage_path = mountpoint
            real_mountpoint = mountpoint

        try:
            usage = psutil.disk_usage(usage_path)
        except (PermissionError, OSError):
            continue

        key = (device, real_mountpoint)
        if key in seen:
            continue
        seen.add(key)

        disks.append(
            {
                "device": device,
                "mountpoint": real_mountpoint,
                "fstype": fstype,
                "total": int(usage.total),
                "used": int(usage.used),
                "free": int(usage.free),
                "percent": float(usage.percent),
            }
        )

    try:
        dio = psutil.disk_io_counters()
        disk_io = (
            {
                "read_bytes": int(dio.read_bytes),
                "write_bytes": int(dio.write_bytes),
                "read_count": int(dio.read_count),
                "write_count": int(dio.write_count),
            }
            if dio
            else None
        )
    except (OSError, AttributeError):
        disk_io = None

    try:
        nio = psutil.net_io_counters()
        net_io = (
            {
                "bytes_sent": int(nio.bytes_sent),
                "bytes_recv": int(nio.bytes_recv),
                "packets_sent": int(nio.packets_sent),
                "packets_recv": int(nio.packets_recv),
            }
            if nio
            else None
        )
    except (OSError, AttributeError):
        net_io = None

    # Interface -> list of {family, address}. Best-effort; never fatal.
    net_addrs = {}
    try:
        for iface, addrs in psutil.net_if_addrs().items():
            entries = []
            for addr in addrs:
                family = getattr(addr.family, "name", str(addr.family))
                entries.append({"family": family, "address": addr.address})
            net_addrs[iface] = entries
    except (OSError, AttributeError):
        net_addrs = {}

    return {
        "cpu": {
            "percent": psutil.cpu_percent(interval=0.1),
            "per_core": psutil.cpu_percent(percpu=True),
            "count_logical": psutil.cpu_count(),
            "count_physical": psutil.cpu_count(logical=False),
            "freq_mhz": freq_mhz,
            "load_average": load_average,
        },
        "memory": {
            "total": int(vmem.total),
            "used": int(vmem.used),
            "available": int(vmem.available),
            "percent": vmem.percent,
            "swap": {
                "total": int(swap.total),
                "used": int(swap.used),
                "percent": swap.percent,
            },
        },
        "disks": disks,
        "disk_io": disk_io,
        "net_io": net_io,
        "net_addrs": net_addrs,
        "boot_time": int(boot_time),
        "uptime_seconds": uptime_seconds,
        "load_average": load_average,
        "processes": process_count,
        "hostname": platform.node(),
        "platform": platform.platform(),
    }


# ---------------------------------------------------------------------------
# Settings JSON API (small key/value bag persisted under state['settings'])
# ---------------------------------------------------------------------------

# Only these keys are accepted/returned. Each maps to a real, applied control
# in the UI; no fake toggles. accent: hex string, serverRefreshMs: number,
# bootAnimation: bool (default off => boot animation skipped by default).
_SETTINGS_KEYS = ("accent", "serverRefreshMs", "bootAnimation")


@app.get("/api/settings")
def api_get_settings():
    return load_state().get("settings", {})


@app.put("/api/settings")
async def api_put_settings(request: Request):
    body = await request.json()
    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail="Invalid settings body")
    state = load_state()
    settings = state.get("settings")
    if not isinstance(settings, dict):
        settings = {}
    # Merge only known keys over whatever is already stored.
    for key in _SETTINGS_KEYS:
        if key in body:
            settings[key] = body[key]
    state["settings"] = settings
    save_state(state)
    return settings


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

    # Merge over defaults so partial/old files still import cleanly. Only
    # accept keys present in the current schema so retired keys from older
    # files are dropped instead of being persisted.
    state = default_state()
    for key in state:
        if key in imported:
            state[key] = imported[key]
    save_state(state)
    return state


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host=HOST, port=PORT)
