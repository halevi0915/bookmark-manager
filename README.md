# Dashboard

A personal browser-homepage / new-tab dashboard for a single user on a private
network. Built with FastAPI serving one page shell plus a small JSON API, with a
vanilla JS/CSS frontend. Dark-only, monospace, tab-based. Designed to run on a
home server and be reached from your laptop over Tailscale.

## Features

Tabs: **Welcome**, **Bookmarks**, **Board**, **Server**, **Data**.

- **Big monospace clock and date** on the Welcome tab, with ASCII art.
- **Jira-style todo board**: editable column count and column renaming,
  drag-and-drop cards between columns (native HTML5 drag and drop, no library),
  and click-to-expand card descriptions.
- **Autosaving scratchpad**: free-text notes that persist as you type.
- **Bookmarks quick-launch grid**: a single merged grid of links. It accepts
  ANY url verbatim with no friction and no scheme restrictions (`https://`,
  `magnet:`, `custom://`, and so on).
- **Server info** on the Server tab via `psutil`, reporting REAL HOST stats
  (CPU, memory, disk, uptime) when the app runs directly on the host. These are
  read-only metrics; there is no shell or command execution.
- **Skippable boot animation**: a short (~400ms) intro you can skip.
- **Export / import** of all state from the Data tab.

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
  "scratchpad": "free text notes",
  "settings": {}
}
```

- `bookmarks` — the quick-launch grid entries.
- `board` — `columns` (id + name) and `cards` (id, owning `columnId`, name,
  description). A card whose column no longer exists is reassigned to the first
  column rather than dropped.
- `scratchpad` — the notes text.
- `settings` — reserved for future use.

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

### Run with Docker (reference only)

```bash
docker compose up --build
```

Then open http://127.0.0.1:8000. State persists to `./data/state.json` on the
host via the mounted `./data` volume.

This path is kept for reference. A container does not see the real host, so
`/api/server-info` reports the container's view rather than true host metrics
unless you additionally bind the host `/proc` and grant privileges. The
container binds `0.0.0.0` (overriding the host-run default of `127.0.0.1`) so it
is reachable from outside the container; keep that behind Tailscale, never on a
public interface.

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
├── Dockerfile           # reference only
└── docker-compose.yml   # reference only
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
| GET    | `/api/scratchpad`        | Get the scratchpad text                            |
| PUT    | `/api/scratchpad`        | Save the scratchpad text                           |
| GET    | `/api/server-info`       | Read-only host metrics via psutil (no shell)       |
| GET    | `/api/export`            | Download all state as `dashboard-state.json`       |
| POST   | `/api/import`            | Import all state (multipart upload or raw JSON)    |
