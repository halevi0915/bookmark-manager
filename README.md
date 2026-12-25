# Dashboard

A personal browser-homepage / new-tab dashboard for a single user on a private
network. A FastAPI backend serves one page shell plus a small JSON API; the
frontend is vanilla JS and CSS (no framework, no build step). The look is
dark-only, monospace, with a neon-green accent and a tab-based layout. It is
meant to run on a home server and be reached from your other devices over
Tailscale.

## Features

Tabs: **Welcome**, **Bookmarks**, **Board**, **Server**, **Settings**.

- **Welcome**: a big neon monospace clock and full date, plus preview cards that
  link through to the Bookmarks, Board, and Server tabs. In place of the old
  time-of-day greeting there is now an **online/offline connectivity indicator**
  (a dot and a terse label: `connecting…`, `online`, or `offline`) driven by the
  shared connectivity state described under Connectivity below. An optional boot
  animation plays on load; it is off by default and is skippable (click, any
  key, or the skip button).
- **Bookmarks**: a full-width, category-grouped list of links. It accepts ANY
  url verbatim, with no scheme restriction and no validation (`https://`,
  `magnet:`, `custom://`, and so on are all stored as-is). Add, edit, and delete
  entries; changes autosave.
- **Board**: a Jira-like kanban. Add, rename, and remove columns; each card has
  a title and a description you open in a detail view. Cards move with native
  HTML5 drag and drop (no library), and you can drop a card at a specific
  position within a column or let it fall to the bottom. Delete cards from the
  card itself or the detail view. The board autosaves (debounced).
- **Server**: a dense, live, read-only HOST dashboard built from `psutil`. It
  reports per-core CPU (plus logical/physical core counts, frequency, and load
  average), memory and swap, physical disks and their fullness, network I/O with
  live throughput and per-interface addresses, load average, uptime, boot time,
  process count, hostname, and platform. The layout is an overview "hero" band
  of large dials (CPU %, RAM %, load 1m, uptime) above calmer detail sections,
  with inline sparklines for CPU, RAM, and network throughput and a refresh ring
  with a countdown. When the server cannot be reached the tab shows a large
  **OFFLINE** screen and recovers automatically when the server returns. These
  are read-only metrics only; there is no shell or command execution.
- **Settings**: export / import of all state, plus three real, applied controls:
  - **accent color** — the neon accent used across the dashboard (and the glow);
    applies live and is saved.
  - **refresh interval** — how often the live metrics refresh. It also governs
    the global online/offline heartbeat (see Connectivity). Stored under the
    settings key `serverRefreshMs`.
  - **boot animation** toggle — whether the short boot animation plays on load
    (default off).
  - **Export is disabled while offline** (the export control greys out and shows
    an `offline` indicator); import is always available.
- **Connectivity / live updates**: the app runs a single always-on heartbeat for
  the life of the page. On every tab it polls `/api/server-info` once per refresh
  interval and maintains one shared online/offline state. The Welcome indicator,
  the Settings export gating, and the Server tab all reflect that same state. It
  keeps retrying while offline and recovers automatically when the server
  returns. When the browser tab is backgrounded the heartbeat pauses, and it
  re-checks immediately when you return to the tab.

Not included, by design:

- **No weather.**
- **No command / control panel and no shell execution of any kind.** No endpoint
  runs commands; `/api/server-info` only reads metrics.
- **No authentication** (see the Security / Exposure section below).

## Data / storage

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

- `bookmarks` — the bookmark entries (`id`, `url`, `name`, `category`). On a
  fresh install this is an empty list.
- `board` — `columns` (`id` + `name`) and `cards` (`id`, owning `columnId`,
  `name`, `description`). A fresh install seeds the three default columns
  (`To Do`, `Doing`, `Done`) and no cards. A card whose column no longer exists
  is reassigned to the first column rather than dropped.
- `settings` — UI preferences applied client-side. It starts empty and fills in
  as you change controls: `accent` (hex accent color, the UI default is
  `#39d98a`), `serverRefreshMs` (live-metrics / heartbeat interval in
  milliseconds, the UI default is `1000`), and `bootAnimation` (whether the boot
  animation plays on load, default `false`). Only these three keys are accepted;
  unknown keys are ignored.

Export (`GET /api/export`) downloads the full state as `dashboard-state.json`.
Import (`POST /api/import`) accepts the same JSON as either a multipart upload
(field name `file`) or a raw JSON request body. The imported object is merged
over the defaults: known top-level keys (`bookmarks`, `board`, `settings`)
replace the current ones and any retired keys are dropped. Malformed JSON (or a
non-object top level) is rejected with HTTP 400.

## Configuration

All configuration is through environment variables, read in `main.py`:

| Variable    | Default           | Meaning                                                                                           |
|-------------|-------------------|---------------------------------------------------------------------------------------------------|
| `APP_HOST`  | `127.0.0.1`       | Interface the app binds when run directly (`python main.py`). Non-wildcard by default.            |
| `APP_PORT`  | `8000`            | Port to listen on.                                                                                |
| `DATA_FILE` | `data/state.json` | Path to the consolidated state file.                                                              |
| `HOST_PROC` | unset             | Path to the host's procfs mounted in the container (e.g. `/host/proc`). Points `psutil` at the host so CPU / memory / load / process metrics reflect the host. Ignored (psutil defaults) when unset or not a directory. |
| `HOST_ROOT` | unset             | Path to the host root mounted in the container (e.g. `/host/root`). Disk usage is measured against it and reported mountpoints are mapped back to real host paths. Ignored (container/host's own filesystem) when unset. |

`HOST_PROC` / `HOST_ROOT` exist for the Docker host-metrics mode; they are set
by `docker-compose.yml`. When unset, `psutil` reports whatever filesystem and
process table the process can see directly.

## Running

### Clone

```bash
git clone https://github.com/halevi0915/bookmark-manager.git
cd bookmark-manager
```

### Directly on the host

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

The bind defaults to `127.0.0.1` (`APP_HOST`), so out of the box the app is only
reachable from the machine it runs on. To reach the dashboard from another
device over Tailscale, bind the server's Tailscale IP (find it with
`tailscale ip -4`):

```bash
APP_HOST=100.x.y.z APP_PORT=8000 python main.py
```

Then from a device on the same tailnet open `http://100.x.y.z:8000`. Bind the
Tailscale interface, not a public one. See Security / Exposure below.

Run directly on the host and `/api/server-info` already reports the real host's
metrics without any `HOST_PROC` / `HOST_ROOT` setup, because `psutil` reads the
machine it runs on directly.

### Docker (primary deployment)

There are two run modes. The Ubuntu-server mode is the intended deployment; the
local / WSL mode is an opt-in override for testing the UI.

**Ubuntu server (real host metrics):**

```bash
docker compose up --build          # add -d to run detached
```

This uses `docker-compose.yml` as-is: it mounts the host `/proc`, `/sys`, and
`/` read-only, sets `HOST_PROC=/host/proc` and `HOST_ROOT=/host/root`, shares
the host PID namespace (`pid: host`), and shares the host network namespace
(`network_mode: host`). As a result `/api/server-info` reports REAL host
metrics, and the app binds the host's interfaces directly (including Tailscale),
reachable at the server's Tailscale IP on port 8000. There is no `ports:`
mapping because host networking ignores it. State persists to
`./data/state.json` on the host via the `./data` bind mount, so it survives
rebuilds.

**Local / WSL testing (container metrics, reachable at localhost):**

```bash
docker compose -f docker-compose.yml -f docker-compose.override.local.yml up --build
```

Reachable at `http://localhost:8000`. In this mode the Server tab shows the
CONTAINER's own stats, not host metrics. The reason: Docker Desktop on WSL2 runs
the base file's `network_mode: host` inside the Docker VM's network namespace,
so the app is not reachable at `localhost:8000` and the host `/proc`, `/sys`,
`/` would be the VM's, not your machine's. The override switches to bridge
networking with an `8000:8000` port mapping and empties `HOST_PROC` / `HOST_ROOT`
so the app falls back to its own psutil view. The override is a separate file
(not `docker-compose.override.yml`) on purpose, so Docker does not auto-merge it
into the server deployment; you must pass it explicitly with `-f`.

## Deploy to an Ubuntu server (autostart runbook)

### Prerequisites

- Docker Engine with the Compose plugin (`docker compose ...`) installed on the
  Ubuntu server.
- Tailscale installed and connected (`tailscale up`) on the server.

### Steps

```bash
# 1. Clone on the server
git clone https://github.com/halevi0915/bookmark-manager.git
cd bookmark-manager

# 2. Build and start detached
docker compose up -d --build

# 3. Verify it is running and healthy
docker compose ps          # STATUS should show "Up ... (healthy)" once the healthcheck passes
docker ps                  # also shows the health status column

# 4. Find the server's Tailscale IP
tailscale ip -4
```

Then from any device on the tailnet open `http://<tailscale-ip>:8000`.

### Autostart on boot

No separate systemd unit is needed. The compose service sets
`restart: unless-stopped`, so Docker brings the container back automatically
after a crash or a host reboot, as long as the Docker daemon itself starts on
boot. Enable that once:

```bash
sudo systemctl enable docker
```

With Docker enabled on boot plus `restart: unless-stopped`, the dashboard comes
back on its own after a reboot or crash.

### Operations

```bash
docker compose logs -f                 # follow logs
git pull && docker compose up -d --build   # update to a new version
docker compose restart                 # restart the container
docker compose down                    # stop and remove the container
```

State lives in `./data/state.json` on the host (via the bind mount), so it
survives rebuilds and `down`/`up` cycles. Back up that file to back up the
dashboard.

**Health status:** the image defines a `HEALTHCHECK` that probes `GET /` on port
8000 from inside the container (using Python's stdlib, no extra packages). Read
it with `docker ps` or `docker compose ps` (the STATUS column shows `healthy` /
`unhealthy`), or `docker inspect --format '{{.State.Health.Status}}' bookmark-manager`.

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
- **No shell execution surface.** There is no endpoint that executes commands;
  `/api/server-info` only reads host metrics.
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
│   ├── app.js           # dashboard client logic (tabs, board, server poll, heartbeat)
│   ├── style.css        # dark, monospace, neon-green styling
│   ├── fonts/           # self-hosted JetBrains Mono (woff2) + license
│   └── favicon.ico
├── data/
│   └── state.json       # created at runtime; the single consolidated state file
├── requirements.txt
├── Dockerfile           # container image; runs uvicorn on 0.0.0.0:8000 + HEALTHCHECK probing GET /
├── docker-compose.yml   # real run method: host mounts + pid/network host
└── docker-compose.override.local.yml  # opt-in WSL/local override: bridge + localhost:8000
```

## Endpoints

| Method | Path                  | Description                                            |
|--------|-----------------------|--------------------------------------------------------|
| GET    | `/`                   | Dashboard HTML shell (no user data embedded)           |
| GET    | `/api/bookmarks`      | List all bookmarks                                     |
| POST   | `/api/bookmarks`      | Create a bookmark (any url accepted verbatim)          |
| PUT    | `/api/bookmarks/{id}` | Update a bookmark by id                                |
| DELETE | `/api/bookmarks/{id}` | Delete a bookmark by id                                |
| GET    | `/api/board`          | Get the board (columns + cards)                        |
| PUT    | `/api/board`          | Replace the board (columns + cards)                    |
| GET    | `/api/server-info`    | Read-only host metrics via psutil (no shell)           |
| GET    | `/api/settings`       | Get UI settings (accent, refresh, boot animation)      |
| PUT    | `/api/settings`       | Save UI settings (known keys merged)                   |
| GET    | `/api/export`         | Download all state as `dashboard-state.json`           |
| POST   | `/api/import`         | Import all state (multipart upload or raw JSON)        |

Legacy form endpoints still exist for backward compatibility and are not used by
the dashboard UI: `GET /bookmarks` (returns the bookmark list) and
`POST /bookmarks` (form-encoded create that redirects to `/`).
