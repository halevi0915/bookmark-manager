# Dashboard

A personal browser-homepage / new-tab dashboard for a single user on a private
network. Built with FastAPI serving one page shell plus a small JSON API, with a
vanilla JS/CSS frontend. Dark-only, monospace, tab-based. Designed to run on a
home server and be reached from your laptop over Tailscale.

## Features

Tabs: **Welcome**, **Bookmarks**, **Board**, **Server**, **Settings**.

- **Welcome**: a big monospace clock and date, plus preview cards linking to the
  other tabs. An optional boot animation (off by default) plays on load and can
  be skipped.
- **Bookmarks**: a full-width, category-grouped list of links. It accepts ANY
  url verbatim with no friction and no scheme restrictions (`https://`,
  `magnet:`, `custom://`, and so on).
- **Board**: a Jira-like kanban. Columns can be added, renamed, and removed;
  cards carry a description you can open for detail. Cards move between columns
  with native HTML5 drag and drop (no library) and the board autosaves.
- **Server**: a dense live host dashboard via `psutil` reporting REAL HOST stats
  (per-core CPU, memory and swap, all disks, network I/O, load average, uptime,
  hostname and platform). It reports the real host both when the app runs
  directly on the host and when it runs via `docker compose` (the compose file
  mounts the host `/proc`, `/sys`, and `/` read-only and shares the host PID and
  network namespaces - see the Docker section). A refresh ring with a countdown
  auto-refreshes about once a second. These are read-only metrics; there is no
  shell or command execution.
- **Settings**: export / import of all state, plus a few real, applied controls:
  accent color, server refresh interval, and the boot-animation toggle.

Not included, by design:

- **No weather.**
- **No command / control panel and no shell execution of any kind.** There is
  no endpoint that runs commands; `/api/server-info` only reads metrics.
- **No authentication** (see the Security / Exposure section below).

## Data format

All state lives in a single consolidated file, `data/state.json`. It is created
at runtime and is the only "database." Export downloads this document and import
uploads it back.

Schema shape:

```json
{
  "bookmarks": [
    { "id": "abc123", "url": "https://example.com", "name": "Example", "category": "general" }
  ],
  "board": {
    "columns": [
      { "id": "col-todo", "name": "To Do" },
      { "id": "col-doing", "name": "Doing" },
      { "id": "col-done", "name": "Done" }
    ],
    "cards": [
      { "id": "card1", "columnId": "col-todo", "name": "A task", "description": "Details here" }
    ]
  },
  "settings": { "accent": "#39d98a", "serverRefreshMs": 1000, "bootAnimation": false }
}
```

- `bookmarks` — the bookmark entries (id, url, name, category).
- `board` — `columns` (id + name) and `cards` (id, owning `columnId`, name,
  description). A card whose column no longer exists is reassigned to the first
  column rather than dropped.
- `settings` — UI preferences applied client-side: `accent` (hex accent color,
  default `#39d98a`), `serverRefreshMs` (Server-tab refresh interval in
  milliseconds, default `1000`), and `bootAnimation` (whether the boot
  animation plays on load, default `false`).

Export (`GET /api/export`) downloads this state as `dashboard-state.json`.
Import (`POST /api/import`) accepts the same JSON (multipart upload or raw body)
and merges it over the defaults.

## Getting started

### Clone

```bash
git clone https://github.com/halevi0915/bookmark-manager.git
cd bookmark-manager
```

### Run directly on the host (primary, recommended)

This is the intended way to run it. Running on the host is what makes
`/api/server-info` report the REAL host's CPU, memory, disk, and uptime.

```bash
python -m venv .venv
source .venv/bin/activate      # Windows: .venv\Scripts\activate
pip install -r requirements.txt

# either entrypoint works:
python main.py
# or:
uvicorn main:app
```

Then open http://127.0.0.1:8000

#### Bind address and port

The bind is configured by environment variables, both non-wildcard by default:

| Variable   | Default     | Meaning                              |
|------------|-------------|--------------------------------------|
| `APP_HOST` | `127.0.0.1` | Interface to bind (non-wildcard)     |
| `APP_PORT` | `8000`      | Port to listen on                    |

`APP_HOST` defaults to `127.0.0.1` on purpose: out of the box the app is only
reachable from the machine it runs on.

To reach the dashboard from your laptop over Tailscale, bind the server's
Tailscale IP (find it with `tailscale ip -4`):

```bash
APP_HOST=100.x.y.z APP_PORT=8000 python main.py
```

Then from your laptop (also on the tailnet) open `http://100.x.y.z:8000`,
substituting your server's Tailscale IP. Bind the Tailscale interface, not a
public one. See Security / Exposure below.

### Run with Docker

There are two run modes. The Ubuntu-server mode is the primary, intended
deployment; the local/WSL mode is an opt-in override for testing the UI.

**Ubuntu server (real host metrics):**

```bash
docker compose up --build
```

Uses `docker-compose.yml` as-is (host networking, host PID, host `/proc`,`/sys`,`/`
mounts), so `/api/server-info` reports REAL host metrics and the app is reachable
at the server's Tailscale IP on port 8000.

**Local / WSL testing (container metrics, reachable at localhost):**

```bash
docker compose -f docker-compose.yml -f docker-compose.override.local.yml up --build
```

Reachable at `http://localhost:8000`. In this mode the Server tab shows the
CONTAINER's own stats, not host metrics: Docker Desktop on WSL2 runs the base
file's `network_mode: host` inside the Docker VM's network namespace, so the app
is not reachable at `localhost:8000` and host `/proc`,`/sys`,`/` are the VM's, not
your machine's. The override switches to bridge networking with a `8000:8000`
port mapping and empties `HOST_PROC`/`HOST_ROOT` so the app falls back to its own
psutil view. The override is a separate file (not `docker-compose.override.yml`)
on purpose, so Docker does not auto-merge it into the server deployment; you must
pass it explicitly with `-f`.

The rest of this section describes the default (Ubuntu server) mode. The compose
file makes real host metrics work by:

- **Host mounts (read-only):** `/proc:/host/proc:ro`, `/sys:/host/sys:ro`, and
  `/:/host/root:ro`, alongside the persistent `./data:/app/data` state volume.
- **Env vars:** `HOST_PROC=/host/proc` and `HOST_ROOT=/host/root` point the app
  at the mounted host paths; `DATA_FILE=/app/data/state.json` keeps state on the
  `./data` volume.
- **`pid: host`:** shares the host PID namespace so process and boot metrics
  reflect the host.
- **`network_mode: host`:** shares the host network namespace, so the app binds
  the host's interfaces directly.

There is no `ports:` mapping because host networking ignores it. With host
networking the app is reachable at the host's Tailscale IP on the app port
(8000). State persists to `./data/state.json` on the host via the `./data`
volume. Keep this behind Tailscale / the host firewall, never on a public
interface. See Security / Exposure below.

## Security / Exposure

Read this before exposing the app anywhere.

- **No authentication.** There is no login, token, or access control on ANY
  endpoint. Anyone who can reach the port can read and write all state.
- **Tailscale is the only boundary.** Access control is provided solely by the
  Tailscale (tailnet) network boundary. The app itself does nothing to
  authenticate callers.
- **Never expose it publicly.** Only ever bind a trusted interface: `localhost`
  (`127.0.0.1`) or the server's Tailscale IP. NEVER bind a public or wildcard
  `0.0.0.0` interface on an untrusted network, and never port-forward it to the
  internet.
- **Bookmark URLs are trusted input.** URLs are accepted and rendered verbatim
  with no sanitization, by design. Only add links you trust, since this is a
  single-user tool on a private network.
- **No shell execution surface.** The previously-planned arbitrary command
  runner was removed at the user's request. There is no endpoint that executes
  commands; `/api/server-info` only reads host metrics.
- **Docker host access is broad READ visibility.** Running via `docker compose`
  mounts the host `/proc`, `/sys`, and `/` read-only and shares the host PID and
  network namespaces. This gives the container broad read visibility into the
  host (processes, filesystem metadata, network interfaces). This is acceptable
  for a single-user Tailscale-only box and is exactly what host-monitoring tools
  (netdata, glances, node_exporter) require to report real host metrics. It is
  read-only host visibility, not host write access, and does not change the
  statements above: there is still no authentication, no URL validation, and no
  shell execution, and Tailscale remains the only boundary.

## Project structure

```
bookmark-manager/
├── main.py              # FastAPI app: JSON API + consolidated state persistence
├── templates/
│   └── index.html       # dashboard shell (tabs), rendered once
├── static/
│   ├── app.js           # dashboard client logic
│   ├── style.css        # dark minimalist styling
│   ├── fonts/           # self-hosted monospace font
│   └── favicon.ico
├── data/
│   └── state.json       # created at runtime; the single consolidated state file
├── requirements.txt
├── Dockerfile           # container image (CMD runs uvicorn on 0.0.0.0:8000)
├── docker-compose.yml   # real run method: host mounts + pid/network host
└── docker-compose.override.local.yml  # opt-in WSL/local override: bridge + localhost:8000
```

## Endpoints

| Method | Path                     | Description                                        |
|--------|--------------------------|----------------------------------------------------|
| GET    | `/`                      | Dashboard HTML shell (no user data embedded)       |
| GET    | `/api/bookmarks`         | List all bookmarks                                 |
| POST   | `/api/bookmarks`         | Create a bookmark (any url accepted verbatim)      |
| PUT    | `/api/bookmarks/{id}`    | Update a bookmark by id                            |
| DELETE | `/api/bookmarks/{id}`    | Delete a bookmark by id                            |
| GET    | `/api/board`             | Get the board (columns + cards)                    |
| PUT    | `/api/board`             | Replace the board (columns + cards)                |
| GET    | `/api/server-info`       | Read-only host metrics via psutil (no shell)       |
| GET    | `/api/settings`          | Get UI settings (accent, refresh, boot animation)  |
| PUT    | `/api/settings`          | Save UI settings (known keys merged)               |
| GET    | `/api/export`            | Download all state as `dashboard-state.json`       |
| POST   | `/api/import`            | Import all state (multipart upload or raw JSON)    |
