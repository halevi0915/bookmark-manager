"use strict";

// ===========================================================================
// Small helpers
// ===========================================================================
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v; // user data -> textContent
    else if (k === "dataset") Object.assign(node.dataset, v);
    else if (k in node) node[k] = v;
    else node.setAttribute(k, v);
  }
  for (const c of [].concat(children)) {
    if (c == null) continue;
    node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
  }
  return node;
}

function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

// ===========================================================================
// Global connectivity state (single source of truth)
// ===========================================================================
// One shared state reflecting whether the server is reachable, written ONLY by
// the Server tab's existing /api/server-info poll (no separate heartbeat). The
// Welcome indicator and the Settings export gating subscribe and update on
// transitions. "unknown" is the honest starting value: because only the Server
// tab polls, we genuinely do not know connectivity until that poll first runs.
let connState = "unknown"; // "unknown" | "online" | "offline"
const connListeners = []; // fn(state) called only when the state transitions

function onConnState(fn) {
  connListeners.push(fn);
  fn(connState); // prime the subscriber with the current value
}

function setConnState(next) {
  if (next === connState) return; // only touch the DOM on real transitions
  connState = next;
  connListeners.forEach((fn) => {
    try { fn(connState); } catch (e) { console.error(e); }
  });
}

async function api(path, options) {
  const res = await fetch(path, options);
  if (!res.ok) throw new Error(`${path} -> ${res.status}`);
  const ct = res.headers.get("content-type") || "";
  return ct.includes("application/json") ? res.json() : res.text();
}

function newId() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID().replace(/-/g, "");
  return "id-" + Math.random().toString(16).slice(2) + Date.now().toString(16);
}

// ===========================================================================
// Boot animation (SteamOS-like centered ring loader; skippable, non-blocking)
// ===========================================================================
// When finished (or skipped) the overlay fades out and the logo is "parked"
// in the top-right corner as a persistent mark. If the boot animation is
// disabled in settings, we skip straight to the parked logo. Never blocks
// init(): previews/clock/data all load regardless.
function parkLogo() {
  const mark = $("#logo-mark");
  if (mark) mark.classList.add("show");
}

function runBoot(enabled) {
  const overlay = $("#boot-overlay");
  if (!overlay) { parkLogo(); return; }

  // Skipped by default / disabled: the overlay stays hidden (it ships with
  // the `hidden` class in the markup, so nothing flashes), just park the mark.
  if (!enabled) {
    overlay.classList.add("hidden");
    parkLogo();
    return;
  }

  // Enabled: reveal the overlay (it is hidden by default in the markup).
  overlay.classList.remove("hidden");

  let dismissed = false;
  const dismiss = () => {
    if (dismissed) return;
    dismissed = true;
    clearTimeout(autoTimer);
    overlay.classList.add("hidden"); // CSS fades it out
    document.removeEventListener("keydown", dismiss);
    parkLogo();
  };

  // Short (~1s) then auto-dismiss. Skippable via click / key / button.
  const autoTimer = setTimeout(dismiss, 1000);
  overlay.addEventListener("click", dismiss);
  const skip = $("#boot-skip");
  if (skip) skip.addEventListener("click", (e) => { e.stopPropagation(); dismiss(); });
  document.addEventListener("keydown", dismiss);
}

// ===========================================================================
// Tab navigation
// ===========================================================================
const tabHooks = {}; // tabName -> fn() called when the tab becomes visible

function showTab(name) {
  $$(".tab").forEach((t) => {
    const active = t.dataset.tab === name;
    t.setAttribute("aria-selected", active ? "true" : "false");
  });
  $$(".panel").forEach((p) => {
    p.hidden = p.dataset.panel !== name;
  });
  // The Server ring/countdown is a Server-tab-only animation. Leaving the tab
  // stops it (the global heartbeat keeps running for connState); showing the
  // Server tab restarts it via tabHooks.server below.
  if (name !== "server") stopServerRing();
  if (tabHooks[name]) tabHooks[name]();
}

function initTabs() {
  $$(".tab").forEach((t) => {
    t.addEventListener("click", () => showTab(t.dataset.tab));
  });
}

// ===========================================================================
// Welcome: large centered clock, date, and connectivity indicator
// ===========================================================================
// The clock/date are purely client-side and always render. The former
// time-of-day greeting is replaced by an indicator driven by the shared
// connState: a dot + terse label (online / offline / connecting),
// updated only on connectivity transitions via onConnState (never polled here).
function initClock() {
  const clock = $("#clock");
  const dateEl = $("#date");
  if (!clock) return;
  const pad = (n) => String(n).padStart(2, "0");
  const tick = () => {
    const now = new Date();
    clock.textContent = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    if (dateEl) {
      dateEl.textContent = now.toLocaleDateString(undefined, {
        weekday: "long", year: "numeric", month: "long", day: "numeric",
      });
    }
  };
  tick();
  setInterval(tick, 1000);
}

// Connectivity indicator on the Welcome tab. Built ONCE (dot + label elements),
// then updated in place only when connState transitions. Text is set via
// textContent and the dot is a styled element (no innerHTML). The three states
// map to CSS modifier classes on the container (online/offline/unknown).
function initConnIndicator() {
  const host = $("#greeting");
  if (!host) return;
  host.textContent = "";
  host.classList.add("conn");
  const dot = el("span", { class: "conn-dot", "aria-hidden": "true" });
  const label = el("span", { class: "conn-label", text: "" });
  host.appendChild(dot);
  host.appendChild(label);

  const copy = { online: "online", offline: "offline", unknown: "connecting\u2026" };
  onConnState((state) => {
    host.classList.remove("conn--online", "conn--offline", "conn--unknown");
    host.classList.add(`conn--${state}`);
    label.textContent = copy[state] || copy.unknown;
  });
}

// ===========================================================================
// Bookmarks (any URL accepted; raw href; text via textContent)
// ===========================================================================
let bookmarks = [];

function renderCategories() {
  const list = $("#bm-categories");
  if (!list) return;
  list.textContent = "";
  const cats = Array.from(new Set(bookmarks.map((b) => b.category).filter(Boolean))).sort();
  cats.forEach((c) => list.appendChild(el("option", { value: c })));
}

function bookmarkCard(bm) {
  // Anchor href is the verbatim stored url (no sanitizing/rewriting).
  const delBtn = el("button", {
    class: "delete-btn",
    type: "button",
    title: "Delete",
    text: "\u2715",
  });
  const editBtn = el("button", {
    class: "edit-btn",
    type: "button",
    title: "Edit",
    text: "\u270e",
  });

  const card = el("a", {
    class: "card",
    href: bm.url,
    target: "_blank",
    rel: "noopener noreferrer",
  }, [
    el("div", { class: "card-body" }, [
      el("span", { class: "bookmark-name", text: bm.name || bm.url }),
      el("span", { class: "bookmark-url", text: bm.url }),
    ]),
    el("div", { class: "card-actions" }, [editBtn, delBtn]),
  ]);

  delBtn.addEventListener("click", async (e) => {
    // Keep the card's link from navigating when acting on the controls.
    e.preventDefault();
    e.stopPropagation();
    try {
      await api(`/api/bookmarks/${encodeURIComponent(bm.id)}`, { method: "DELETE" });
      await loadBookmarks();
    } catch (err) { console.error(err); }
  });

  editBtn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    openBookmarkEditor(card, bm);
  });

  return card;
}

function openBookmarkEditor(card, bm) {
  const urlIn = el("input", { type: "text", value: bm.url, placeholder: "url" });
  const nameIn = el("input", { type: "text", value: bm.name || "", placeholder: "name" });
  const catIn = el("input", {
    type: "text",
    value: bm.category || "",
    placeholder: "category",
  });
  catIn.setAttribute("list", "bm-categories");
  const saveBtn = el("button", { class: "icon-btn", type: "button", text: "save" });
  const cancelBtn = el("button", { class: "icon-btn", type: "button", text: "cancel" });
  const editor = el("div", { class: "bm-edit" }, [
    urlIn, nameIn, catIn,
    el("div", { class: "bm-edit-actions" }, [saveBtn, cancelBtn]),
  ]);
  // Swap the anchor card for a non-navigating editor box in place.
  const box = el("div", { class: "card card--editing" }, [editor]);
  card.replaceWith(box);

  cancelBtn.addEventListener("click", () => renderBookmarks());
  saveBtn.addEventListener("click", async () => {
    try {
      await api(`/api/bookmarks/${encodeURIComponent(bm.id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: urlIn.value, name: nameIn.value, category: catIn.value }),
      });
      await loadBookmarks();
    } catch (err) { console.error(err); }
  });
  urlIn.focus();
}

function renderBookmarks() {
  const root = $("#bookmark-categories");
  if (!root) return;
  root.textContent = "";

  if (bookmarks.length === 0) {
    root.appendChild(el("p", { class: "empty", text: "No bookmarks yet." }));
    renderCategories();
    return;
  }

  // Group bookmarks by category, preserving first-seen order of categories.
  const groups = new Map();
  bookmarks.forEach((bm) => {
    const cat = bm.category || "uncategorized";
    if (!groups.has(cat)) groups.set(cat, []);
    groups.get(cat).push(bm);
  });

  groups.forEach((items, cat) => {
    const grid = el("div", { class: "card-grid" }, items.map(bookmarkCard));
    const folder = el("details", { class: "folder", open: true }, [
      el("summary", { class: "folder-title", text: cat }),
      grid,
    ]);
    root.appendChild(folder);
  });

  renderCategories();
}

async function loadBookmarks() {
  try {
    bookmarks = await api("/api/bookmarks");
    if (!Array.isArray(bookmarks)) bookmarks = [];
  } catch { bookmarks = []; }
  renderBookmarks();
}

function initBookmarks() {
  const form = $("#bookmark-form");
  if (!form) return;
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const url = $("#bm-url").value.trim();
    const name = $("#bm-name").value.trim();
    const category = $("#bm-category").value.trim();
    if (!url) return;
    try {
      await api("/api/bookmarks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url, name, category }),
      });
      form.reset();
      await loadBookmarks();
    } catch (e) { console.error(e); }
  });
  loadBookmarks();
}

// ===========================================================================
// Board (kanban): native HTML5 drag-and-drop, debounced autosave
// ===========================================================================
let board = { columns: [], cards: [] };

const saveBoard = debounce(async () => {
  const status = $("#board-status");
  try {
    await api("/api/board", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(board),
    });
    if (status) {
      status.textContent = "saved";
      status.classList.add("ok");
      setTimeout(() => { status.textContent = ""; status.classList.remove("ok"); }, 1200);
    }
  } catch (e) {
    if (status) status.textContent = "save failed";
    console.error(e);
  }
}, 500);

function queueBoardSave() {
  const status = $("#board-status");
  if (status) status.textContent = "...";
  saveBoard();
}

function deleteCard(card) {
  board.cards = board.cards.filter((c) => c.id !== card.id);
  renderBoard();
  queueBoardSave();
}

function cardEl(card) {
  const nameEl = el("span", { class: "card-name", text: card.name });
  const delBtn = el("button", {
    class: "card-delete",
    type: "button",
    title: "delete card",
    text: "\u2715",
  });
  // Isolate the delete control: no drag start, no detail modal, no navigation.
  delBtn.addEventListener("mousedown", (e) => e.stopPropagation());
  delBtn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    deleteCard(card);
  });

  const node = el("div", {
    class: "card",
    draggable: true,
    dataset: { cardId: card.id },
  }, [nameEl, delBtn]);

  // Suppress the trailing synthetic click that fires after a drag released on
  // the origin card. `dragend` clears the `dragging` class before that click,
  // so the class check alone isn't enough; this short-lived flag covers it.
  let wasDragging = false;

  // Native HTML5 drag-and-drop source.
  node.addEventListener("dragstart", (e) => {
    e.dataTransfer.setData("text/plain", card.id);
    e.dataTransfer.effectAllowed = "move";
    node.classList.add("dragging");
    wasDragging = true;
  });
  node.addEventListener("dragend", () => {
    node.classList.remove("dragging");
    // Clear after the current task so the click fired by this same drag is
    // still suppressed, but later genuine clicks open the detail view.
    setTimeout(() => { wasDragging = false; }, 0);
  });

  // Click opens the Jira-like detail view (editable title + description).
  node.addEventListener("click", () => {
    if (node.classList.contains("dragging") || wasDragging) return;
    openCardDetail(card);
  });

  return node;
}

// ---- Card detail view (modal) ----------------------------------------------
function closeCardDetail() {
  const existing = $("#card-detail-overlay");
  if (existing) existing.remove();
}

function openCardDetail(card) {
  closeCardDetail();

  const titleIn = el("input", {
    class: "detail-title",
    type: "text",
    value: card.name || "",
    placeholder: "title",
  });
  titleIn.addEventListener("input", () => {
    card.name = titleIn.value;
    renderBoard();
    queueBoardSave();
  });

  const descIn = el("textarea", {
    class: "detail-desc",
    value: card.description || "",
    placeholder: "description...",
    spellcheck: false,
  });
  descIn.addEventListener("input", () => {
    card.description = descIn.value;
    queueBoardSave();
  });

  const closeBtn = el("button", { class: "detail-close", type: "button", text: "\u2715", title: "Close" });
  closeBtn.addEventListener("click", closeCardDetail);

  const deleteBtn = el("button", { class: "detail-delete", type: "button", text: "delete card" });
  deleteBtn.addEventListener("click", () => {
    deleteCard(card);
    closeCardDetail();
  });

  const panel = el("div", { class: "card-detail" }, [
    el("div", { class: "detail-head" }, [
      el("span", { class: "detail-label", text: "card" }),
      closeBtn,
    ]),
    titleIn,
    el("label", { class: "detail-sub", text: "description" }),
    descIn,
    el("div", { class: "detail-actions" }, [deleteBtn]),
  ]);
  panel.addEventListener("click", (e) => e.stopPropagation());

  const overlay = el("div", { id: "card-detail-overlay", class: "detail-overlay" }, [panel]);
  overlay.addEventListener("click", closeCardDetail);
  document.addEventListener("keydown", function esc(e) {
    if (e.key === "Escape") { closeCardDetail(); document.removeEventListener("keydown", esc); }
  });

  document.body.appendChild(overlay);
  titleIn.focus();
}

function startColumnRename(column, nameEl) {
  const input = el("input", { class: "col-name-input", type: "text", value: column.name });
  let done = false;
  const commit = () => {
    if (done) return;
    done = true;
    column.name = input.value;
    renderBoard();
    queueBoardSave();
  };
  const cancel = () => {
    if (done) return;
    done = true;
    renderBoard();
  };
  input.addEventListener("blur", commit);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); input.blur(); }
    if (e.key === "Escape") { e.preventDefault(); cancel(); }
  });
  nameEl.replaceWith(input);
  input.focus();
  input.select();
}

function columnEl(column) {
  const cards = board.cards.filter((c) => c.columnId === column.id);

  const nameEl = el("div", { class: "col-name", text: column.name, title: "click to rename" });
  nameEl.addEventListener("click", () => startColumnRename(column, nameEl));

  const count = el("span", { class: "col-count", text: String(cards.length) });

  const delCol = el("button", {
    class: "col-delete",
    type: "button",
    title: "delete column",
    text: "\u2715",
  });
  delCol.addEventListener("click", () => {
    const idx = board.columns.findIndex((c) => c.id === column.id);
    board.columns.splice(idx, 1);
    // Reassign this column's cards to the first remaining column (matches the
    // server's orphan-reassignment), or drop them if no columns remain.
    const fallback = board.columns[0];
    if (fallback) {
      board.cards.forEach((c) => { if (c.columnId === column.id) c.columnId = fallback.id; });
    } else {
      board.cards = board.cards.filter((c) => c.columnId !== column.id);
    }
    renderBoard();
    queueBoardSave();
  });

  const header = el("div", { class: "col-header" }, [
    nameEl,
    el("div", { class: "col-header-right" }, [count, delCol]),
  ]);

  const cardsWrap = el("div", { class: "col-cards" }, cards.map(cardEl));

  const addBtn = el("button", { class: "add-card-btn", type: "button", text: "+ add card" });
  addBtn.addEventListener("click", () => {
    const input = el("input", { class: "col-name-input", type: "text", placeholder: "card name" });
    let done = false;
    const commit = () => {
      if (done) return;
      done = true;
      const name = input.value.trim();
      if (name) {
        board.cards.push({ id: newId(), columnId: column.id, name, description: "" });
        queueBoardSave();
      }
      renderBoard();
    };
    input.addEventListener("blur", commit);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); input.blur(); }
      if (e.key === "Escape") { done = true; renderBoard(); }
    });
    addBtn.replaceWith(input);
    input.focus();
  });

  const colNode = el("div", {
    class: "board-col",
    dataset: { columnId: column.id },
  }, [header, cardsWrap, addBtn]);

  // Given the pointer Y, find the first card in this column whose vertical
  // midpoint sits below the cursor; the dragged card should be inserted
  // before it. Returns null when the cursor is below every card (append to
  // the bottom of the column). The dragged source card is skipped so it does
  // not interfere with its own position while hovering its origin column.
  const cardAfterPointer = (clientY, draggingId) => {
    const siblings = $$(".card", cardsWrap).filter(
      (c) => c.dataset.cardId !== draggingId,
    );
    for (const sib of siblings) {
      const rect = sib.getBoundingClientRect();
      if (clientY < rect.top + rect.height / 2) return sib;
    }
    return null;
  };

  // Drop target. The whole column (header, cards, empty space below the last
  // card, and the add-card button) is a valid drop zone because the handlers
  // live on the column node and preventDefault runs for the full region.
  colNode.addEventListener("dragover", (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    colNode.classList.add("drop-target");
  });
  colNode.addEventListener("dragleave", (e) => {
    // Only clear when the pointer actually left the column, not a child.
    if (!colNode.contains(e.relatedTarget)) colNode.classList.remove("drop-target");
  });
  colNode.addEventListener("drop", (e) => {
    e.preventDefault();
    colNode.classList.remove("drop-target");
    const cardId = e.dataTransfer.getData("text/plain");
    const card = board.cards.find((c) => c.id === cardId);
    if (!card) return;

    // Which existing card (in this column) should the dragged one land before?
    // null means "append to the bottom of this column".
    const afterEl = cardAfterPointer(e.clientY, cardId);
    const refId = afterEl ? afterEl.dataset.cardId : null;

    // Remove the dragged card from its current slot, then re-insert it into
    // board.cards at the absolute index that makes it land at the intended
    // position once the array is filtered to this column. Within-column order
    // is derived from board.cards order, so we splice relative to the
    // reference card object (or the column's last card for append).
    board.cards = board.cards.filter((c) => c.id !== card.id);
    card.columnId = column.id;

    let insertAt;
    if (refId) {
      insertAt = board.cards.findIndex((c) => c.id === refId);
    } else {
      // Append: place after the last remaining card of this column, or, if the
      // column is otherwise empty, at the end of the whole array.
      let lastIdx = -1;
      board.cards.forEach((c, i) => { if (c.columnId === column.id) lastIdx = i; });
      insertAt = lastIdx === -1 ? board.cards.length : lastIdx + 1;
    }
    board.cards.splice(insertAt, 0, card);

    renderBoard();
    queueBoardSave();
  });

  return colNode;
}

function addColumnTile() {
  const tile = el("button", {
    class: "add-column-tile",
    type: "button",
    text: "+ add column",
  });
  tile.addEventListener("click", () => {
    const n = board.columns.length + 1;
    board.columns.push({ id: newId(), name: `Column ${n}` });
    renderBoard();
    queueBoardSave();
  });
  return tile;
}

function renderBoard() {
  const wrap = $("#board");
  if (!wrap) return;
  wrap.textContent = "";
  board.columns.forEach((col) => wrap.appendChild(columnEl(col)));
  wrap.appendChild(addColumnTile());
}

async function loadBoard() {
  try {
    const data = await api("/api/board");
    board = {
      columns: Array.isArray(data.columns) ? data.columns : [],
      cards: Array.isArray(data.cards) ? data.cards : [],
    };
  } catch { board = { columns: [], cards: [] }; }
  renderBoard();
}

function initBoard() {
  // Columns are managed per-column (rename/delete) plus a trailing add-column
  // tile rendered by renderBoard(); there are no global +/- controls.
  loadBoard();
}

// ===========================================================================
// Server info: dense read-only host dashboard (psutil payload; rendered from
// the global heartbeat while the Server tab is visible)
// ===========================================================================

// Single tunable default. FEAT-004 may override at runtime via a settings
// value (window.__settings.serverRefreshMs); this constant is the fallback.
const SERVER_REFRESH_MS = 1000;

function serverRefreshMs() {
  const s = window.__settings;
  const v = s && Number(s.serverRefreshMs);
  return Number.isFinite(v) && v >= 100 ? v : SERVER_REFRESH_MS;
}

let serverRingRAF = null; // animation frame for the fill ring
let serverCycleStart = 0; // timestamp the current refresh cycle began
let netPrev = null; // { bytes_sent, bytes_recv, t } from the previous sample

// Which view the Server tab is currently showing. The poll loop runs the same
// way in both states; this flag is how we detect an actual online<->offline
// transition so the DOM is only rebuilt when the state really changes (no
// per-cycle teardown, so the offline animation never restarts and the live
// dashboard never flickers). null = nothing built yet (forces a first build).
let serverView = null; // "dashboard" | "offline" | null

// Hard cap on how long a single /api/server-info fetch may hang before it is
// treated as "server unreachable". Without this an unreachable/hung host would
// leave the request pending forever and the tab stuck on its last view.
const SERVER_FETCH_TIMEOUT_MS = 4000;

// Rolling in-browser history for the inline-SVG sparklines. Each is a plain
// array of recent samples (newest pushed at the end) capped at SPARK_LEN. They
// live at module scope like netPrev and are reset together in tabHooks.server
// when the tab is re-shown, so a fresh visit starts from an empty window.
const SPARK_LEN = 60; // ~60 samples (~1 min at the 1s default cadence)
let cpuHist = []; // CPU usage %, y-scale fixed 0-100
let memHist = []; // RAM used %, y-scale fixed 0-100
let netUpHist = []; // upload throughput B/s, y-scale = rolling window max
let netDownHist = []; // download throughput B/s, y-scale = rolling window max

function pushSample(arr, v) {
  arr.push(v);
  if (arr.length > SPARK_LEN) arr.shift();
}

function fmtBytes(n) {
  if (typeof n !== "number" || !isFinite(n)) return "n/a";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function fmtDuration(sec) {
  if (typeof sec !== "number" || sec < 0) return "n/a";
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const parts = [];
  if (d) parts.push(`${d}d`);
  if (h || d) parts.push(`${h}h`);
  parts.push(`${m}m`);
  return parts.join(" ");
}

// Bytes-per-second -> human rate. Reuses the byte scale, suffixed "/s".
function fmtRate(bytesPerSec) {
  if (typeof bytesPerSec !== "number" || !isFinite(bytesPerSec) || bytesPerSec < 0) {
    return "n/a";
  }
  return `${fmtBytes(bytesPerSec)}/s`;
}

// ---------------------------------------------------------------------------
// Inline-SVG sparkline.
//
// Like the stat tiles, a sparkline is built ONCE: a cached <svg> holding a
// single <polyline>. Each refresh only rewrites the polyline's `points`
// attribute (and nothing else), so there is no per-cycle DOM teardown and the
// flicker fix is preserved. No external charting library is used. The view box
// is a fixed 100x24 user-space grid; update(samples, max) maps each sample to
// that box with newest on the right. `max` is the y-axis top (100 for percent
// metrics, a rolling window max for throughput); a zero/invalid max flattens
// the line to the baseline instead of dividing by zero.
const SPARK_W = 100;
const SPARK_H = 24;

function makeSparkline() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class", "srv-spark");
  svg.setAttribute("viewBox", `0 0 ${SPARK_W} ${SPARK_H}`);
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("aria-hidden", "true");
  const line = document.createElementNS(ns, "polyline");
  line.setAttribute("class", "srv-spark-line");
  line.setAttribute("fill", "none");
  svg.appendChild(line);
  return {
    node: svg,
    update(samples, max) {
      const n = samples.length;
      if (n === 0) { line.setAttribute("points", ""); return; }
      const top = typeof max === "number" && max > 0 ? max : 1;
      // Spread samples across the full width; a single sample sits at the right.
      const step = n > 1 ? SPARK_W / (n - 1) : 0;
      const pts = new Array(n);
      for (let i = 0; i < n; i += 1) {
        const x = n > 1 ? i * step : SPARK_W;
        const frac = Math.max(0, Math.min(1, samples[i] / top));
        const y = SPARK_H - frac * SPARK_H; // 0 at bottom, max at top
        pts[i] = `${x.toFixed(2)},${y.toFixed(2)}`;
      }
      line.setAttribute("points", pts.join(" "));
    },
  };
}

function section(title, body, area) {
  const node = el("div", { class: "srv-section" }, [
    el("div", { class: "srv-section-title", text: title }),
    body,
  ]);
  if (area) node.style.gridArea = area;
  return node;
}

// ---------------------------------------------------------------------------
// Hero dial: one of the few large, most-glanced overview metrics (CPU %, RAM
// %, load, uptime). Built ONCE; refreshes only mutate the value text, the
// optional bar width, and the optional sparkline points. A big tabular number
// over a terse label reads instantly; the accent is reserved for the bar and
// sparkline so the overview stays calm. `opts.bar` / `opts.spark` decide the
// fixed structure up front (same discipline as makeStatTile).
// ---------------------------------------------------------------------------
function makeHeroDial(label, opts = {}) {
  const valueEl = el("div", { class: "hero-val", text: "" });
  const unitEl = opts.unit ? el("span", { class: "hero-unit", text: opts.unit }) : null;
  const valueWrap = el("div", { class: "hero-val-row" }, unitEl ? [valueEl, unitEl] : [valueEl]);
  const children = [
    el("div", { class: "hero-label", text: label }),
    valueWrap,
  ];
  let barSpan = null;
  if (opts.bar) {
    const bar = el("div", { class: "bar hero-bar" }, [el("span", {})]);
    barSpan = bar.firstChild;
    children.push(bar);
  }
  let spark = null;
  if (opts.spark) {
    spark = makeSparkline();
    children.push(spark.node);
  }
  const node = el("div", { class: "hero-dial" }, children);
  return {
    node,
    spark,
    set(value, percent) {
      if (value != null) valueEl.textContent = value;
      if (barSpan && typeof percent === "number") {
        barSpan.style.width = `${Math.max(0, Math.min(100, percent))}%`;
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Metric row: a calm, baseline-aligned line inside a detail section - a terse
// label on the left, a tabular value on the right, and an optional thin bar
// and/or meta line beneath. Replaces the old box-per-metric tiles so detail
// sections read as a quiet list rather than many borders competing. Built
// ONCE; set() mutates value / bar width / meta text in place.
// ---------------------------------------------------------------------------
function makeMetricRow(label, opts = {}) {
  const labelEl = el("span", { class: "mrow-label", text: label });
  const valueEl = el("span", { class: "mrow-val", text: "" });
  const head = el("div", { class: "mrow-head" }, [labelEl, valueEl]);
  const children = [head];
  let barSpan = null;
  if (opts.bar) {
    const bar = el("div", { class: "bar mrow-bar" }, [el("span", {})]);
    barSpan = bar.firstChild;
    children.push(bar);
  }
  let metaEl = null;
  if (opts.meta) {
    metaEl = el("div", { class: "mrow-meta", text: "" });
    children.push(metaEl);
  }
  const node = el("div", { class: "mrow" }, children);
  return {
    node,
    set(value, percent, meta) {
      if (value != null) valueEl.textContent = value;
      if (barSpan && typeof percent === "number") {
        barSpan.style.width = `${Math.max(0, Math.min(100, percent))}%`;
      }
      if (metaEl && meta != null) metaEl.textContent = meta;
    },
  };
}

// Build a single SVG circle whose stroke is drawn as a dash and whose offset
// animates toward full across the refresh interval. Returns { svg, fill }.
const RING_R = 16;
const RING_CIRC = 2 * Math.PI * RING_R;

function buildRing() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class", "srv-ring");
  svg.setAttribute("width", "40");
  svg.setAttribute("height", "40");
  svg.setAttribute("viewBox", "0 0 40 40");

  const track = document.createElementNS(ns, "circle");
  track.setAttribute("class", "srv-ring-track");
  track.setAttribute("cx", "20");
  track.setAttribute("cy", "20");
  track.setAttribute("r", String(RING_R));
  track.setAttribute("fill", "none");
  track.setAttribute("stroke-width", "4");

  const fill = document.createElementNS(ns, "circle");
  fill.setAttribute("class", "srv-ring-fill");
  fill.setAttribute("cx", "20");
  fill.setAttribute("cy", "20");
  fill.setAttribute("r", String(RING_R));
  fill.setAttribute("fill", "none");
  fill.setAttribute("stroke-width", "4");
  fill.setAttribute("stroke-linecap", "round");
  fill.setAttribute("stroke-dasharray", String(RING_CIRC));
  fill.setAttribute("stroke-dashoffset", String(RING_CIRC));

  svg.appendChild(track);
  svg.appendChild(fill);
  return { svg, fill };
}

// Fixed scaffold, built ONCE so live refreshes only patch values in place.
//
// Layout concept: "overview + detail". A top bar (refresh ring + countdown +
// host identity) sits above a hero band of four large, most-glanced dials
// (CPU %, RAM %, load 1m, uptime) that read at a glance. Below the hero, the
// denser detail lives in calm supporting sections - CPU (per-core matrix),
// Memory, Disks, Network, System - arranged in a responsive named-area grid
// that fits a ~1080p desktop without vertical scroll and reflows on resize.
function buildServerScaffold(root) {
  root.textContent = "";

  const { svg, fill } = buildRing();
  const countVal = el("span", { class: "srv-countdown-val", text: "--" });
  const refresh = el("div", { class: "srv-refresh" }, [
    svg,
    el("div", { class: "srv-countdown" }, [
      countVal,
      el("span", { class: "srv-countdown-label", text: "next refresh" }),
    ]),
  ]);

  const hostEl = el("span", { class: "srv-ident-host", text: "" });
  const platEl = el("span", { class: "srv-ident-plat", text: "" });
  const ident = el("div", { class: "srv-ident" }, [hostEl, platEl]);

  const topbar = el("div", { class: "srv-topbar" }, [refresh, ident]);

  // --- hero band: four large overview dials, built once, mutated in place ---
  const heroCpu = makeHeroDial("cpu", { unit: "%", bar: true, spark: true });
  const heroMem = makeHeroDial("memory", { unit: "%", bar: true, spark: true });
  const heroLoad = makeHeroDial("load 1m");
  const heroUptime = makeHeroDial("uptime");
  const hero = el("div", { class: "srv-hero" }, [
    heroCpu.node, heroMem.node, heroLoad.node, heroUptime.node,
  ]);

  // --- detail section hosts ---
  const cpuBody = el("div", {});
  const memBody = el("div", { class: "mrows" });
  const diskBody = el("div", { class: "mrows" });
  const netBody = el("div", {});
  const sysBody = el("div", { class: "mrows" });

  const grid = el("div", { class: "srv-layout" }, [
    section("CPU", cpuBody, "cpu"),
    section("Memory", memBody, "mem"),
    section("Disks", diskBody, "disks"),
    section("Network", netBody, "net"),
    section("System", sysBody, "sys"),
  ]);

  root.appendChild(topbar);
  root.appendChild(hero);
  root.appendChild(grid);

  return {
    ringFill: fill, countVal, hostEl, platEl,
    heroCpu, heroMem, heroLoad, heroUptime,
    cpuBody, memBody, diskBody, netBody, sysBody,
  };
}

let serverEls = null; // cached scaffold references for the current panel

// Each render* function builds its tile DOM ONCE (first call, caching the
// mutable setters on the section cache stashed on `serverEls`) and on every
// later refresh only writes new values in place. This avoids tearing down and
// recreating `.stat` / `.core` / disk / iface nodes each cycle, which was what
// replayed the CSS border-color transitions and caused the green flicker.

// CPU detail section. The headline usage % + its sparkline live in the hero
// band above; this section carries the supporting detail: a single calm meta
// line (freq, physical/logical core counts, and the full load average as three
// labelled numbers) followed by the balanced per-core matrix. Load is kept here
// in the CPU block, rendered as three terse run-queue numbers so it stays
// visually distinct from the instantaneous usage % shown in the hero/cores.
//
// Built ONCE; core count is the only structural key (freq shows 'n/a' in place
// when unsupported rather than adding/removing nodes), so steady-state
// refreshes only mutate text and bar widths - no teardown, no flicker.
function renderCpu(body, cpu) {
  let c = serverEls.cpu;
  const cores = Array.isArray(cpu.per_core) ? cpu.per_core : [];

  if (!c || c.coreCount !== cores.length) {
    body.textContent = "";

    // --- meta line: freq | phys/logical | load 1m/5m/15m ---
    const freqVal = el("span", { class: "cpu-meta-val", text: "" });
    const countVal = el("span", { class: "cpu-meta-val", text: "" });
    const load1 = el("span", { class: "cpu-meta-val", text: "" });
    const load5 = el("span", { class: "cpu-meta-val", text: "" });
    const load15 = el("span", { class: "cpu-meta-val", text: "" });
    const metaItem = (label, ...vals) =>
      el("div", { class: "cpu-meta-item" }, [
        el("span", { class: "cpu-meta-label", text: label }),
        el("span", { class: "cpu-meta-vals" }, vals),
      ]);
    const meta = el("div", { class: "cpu-meta" }, [
      metaItem("freq", freqVal),
      metaItem("cores phys / logical", countVal),
      metaItem("load 1m / 5m / 15m", load1, el("span", { class: "cpu-meta-sep", text: "/" }), load5, el("span", { class: "cpu-meta-sep", text: "/" }), load15),
    ]);
    body.appendChild(meta);

    // --- per-core matrix: one slim labelled bar per logical core ---
    const coreTiles = [];
    if (cores.length) {
      const wrap = el("div", { class: "srv-cores" });
      cores.forEach((_, i) => {
        const pctEl = el("span", { class: "core-pct", text: "" });
        const bar = el("div", { class: "bar core-bar" }, [el("span", {})]);
        wrap.appendChild(el("div", { class: "core" }, [
          el("div", { class: "core-head" }, [
            el("span", { class: "core-id", text: String(i) }),
            pctEl,
          ]),
          bar,
        ]));
        coreTiles.push({ pctEl, barSpan: bar.firstChild });
      });
      body.appendChild(wrap);
    }
    c = serverEls.cpu = {
      coreCount: cores.length,
      freqVal, countVal, load1, load5, load15, coreTiles,
    };
  }

  const hasFreq = typeof cpu.freq_mhz === "number" && cpu.freq_mhz > 0;
  c.freqVal.textContent = hasFreq ? `${(cpu.freq_mhz / 1000).toFixed(2)} GHz` : "n/a";

  const logical = cpu.count_logical;
  const physical = cpu.count_physical;
  c.countVal.textContent =
    `${physical != null ? physical : "?"} / ${logical != null ? logical : "?"}`;

  const load = Array.isArray(cpu.load_average) ? cpu.load_average
    : (Array.isArray(serverEls.loadAvg) ? serverEls.loadAvg : null);
  const lv = (i) => (load && load[i] != null ? Number(load[i]).toFixed(2) : "n/a");
  c.load1.textContent = lv(0);
  c.load5.textContent = lv(1);
  c.load15.textContent = lv(2);

  cores.forEach((v, i) => {
    const t = c.coreTiles[i];
    if (!t) return;
    const cp = Number(v) || 0;
    t.pctEl.textContent = `${cp.toFixed(0)}`;
    t.barSpan.style.width = `${Math.max(0, Math.min(100, cp))}%`;
  });
}

// Memory detail. The headline RAM % + its sparkline are in the hero band; this
// section carries RAM used/total + available and Swap used/total + percent as
// two calm metric rows with thin bars. Built once, mutated in place.
function renderMemory(body, mem) {
  let c = serverEls.mem;
  if (!c) {
    body.textContent = "";
    const ram = makeMetricRow("ram", { bar: true, meta: true });
    const swap = makeMetricRow("swap", { bar: true, meta: true });
    body.appendChild(ram.node);
    body.appendChild(swap.node);
    c = serverEls.mem = { ram, swap };
  }

  const vpct = Number(mem.percent) || 0;
  c.ram.set(
    `${fmtBytes(mem.used)} / ${fmtBytes(mem.total)}`,
    vpct,
    `${vpct.toFixed(1)}% used  \u00b7  ${fmtBytes(mem.available)} available`,
  );
  const swap = mem.swap || {};
  const spct = Number(swap.percent) || 0;
  c.swap.set(
    `${fmtBytes(swap.used)} / ${fmtBytes(swap.total)}`,
    spct,
    `${spct.toFixed(1)}% used`,
  );
}

function renderDisks(body, disks, diskIo) {
  const list = Array.isArray(disks) ? disks : [];
  const hasIo = !!(diskIo && typeof diskIo === "object");
  // Disks could in principle come and go; rebuild only when the membership
  // (ordered mount/device keys, plus whether a disk-I/O tile is present)
  // actually changes. Steady-state refreshes update values in place.
  const key = list.map((dk) => dk.mountpoint || dk.device || "disk").join("\u0000") + `|io:${hasIo}`;

  let c = serverEls.disks;
  if (!c || c.key !== key) {
    body.textContent = "";
    const tiles = list.map((dk) => {
      const t = makeMetricRow(dk.mountpoint || dk.device || "disk", { bar: true, meta: true });
      body.appendChild(t.node);
      return t;
    });
    let io = null;
    if (hasIo) {
      io = makeMetricRow("disk i/o", { meta: true });
      body.appendChild(io.node);
    }
    c = serverEls.disks = { key, tiles, io };
  }

  list.forEach((dk, i) => {
    const pct = Number(dk.percent) || 0;
    c.tiles[i].set(
      `${fmtBytes(dk.used)} / ${fmtBytes(dk.total)}`,
      pct,
      `${pct.toFixed(1)}% used  \u00b7  ${fmtBytes(dk.free)} free  \u00b7  ${`${dk.device || ""} ${dk.fstype || ""}`.trim()}`,
    );
  });

  if (c.io) {
    c.io.set(
      `\u2191 ${fmtBytes(diskIo.write_bytes)}  \u2193 ${fmtBytes(diskIo.read_bytes)}`,
      undefined,
      `${diskIo.write_count} writes  \u00b7  ${diskIo.read_count} reads`,
    );
  }
}

function renderNetwork(body, netIo, netAddrs) {
  const io = netIo || {};
  const ifaces = netAddrs && typeof netAddrs === "object" ? netAddrs : {};
  const names = Object.keys(ifaces);
  // Interface set membership key: names plus their per-address count, so a
  // changed interface list rebuilds that block; steady state updates in place.
  const ifaceKey = names.map((n) => `${n}:${(ifaces[n] || []).length}`).join("\u0000");

  let c = serverEls.net;
  if (!c) {
    body.textContent = "";

    // transferred totals as a calm metric row (bytes + packets in the meta)
    const transferred = makeMetricRow("transferred", { meta: true });
    body.appendChild(transferred.node);

    // Up/down throughput sparklines, built ONCE and mutated in place on each
    // refresh (same flicker-safe pattern as the hero sparklines). The live
    // rate sits in each head; the line shows the rolling window.
    const upSpark = makeSparkline();
    const downSpark = makeSparkline();
    const upVal = el("span", { class: "srv-spark-val", text: "\u2191 n/a" });
    const downVal = el("span", { class: "srv-spark-val", text: "\u2193 n/a" });
    const sparks = el("div", { class: "net-sparks" }, [
      el("div", { class: "net-spark" }, [
        el("div", { class: "net-spark-head" }, [
          el("span", { class: "net-spark-label", text: "up" }),
          upVal,
        ]),
        upSpark.node,
      ]),
      el("div", { class: "net-spark" }, [
        el("div", { class: "net-spark-head" }, [
          el("span", { class: "net-spark-label", text: "down" }),
          downVal,
        ]),
        downSpark.node,
      ]),
    ]);
    body.appendChild(sparks);
    c = serverEls.net = {
      transferred, upSpark, downSpark, upVal, downVal,
      ifaceKey: null, ifaceWrap: null,
    };
  }

  c.transferred.set(
    `\u2191 ${fmtBytes(io.bytes_sent)}  \u2193 ${fmtBytes(io.bytes_recv)}`,
    undefined,
    `${io.packets_sent != null ? io.packets_sent : "?"} pkts sent  \u00b7  ${io.packets_recv != null ? io.packets_recv : "?"} pkts recv`,
  );

  // Throughput: rate of change of counters between successive refreshes. The
  // live rate is shown per direction in each sparkline head (upVal/downVal).
  const now = performance.now();
  let upRate = null;
  let downRate = null;
  if (netIo && netPrev && now > netPrev.t) {
    const dt = (now - netPrev.t) / 1000;
    upRate = Math.max(0, (io.bytes_sent - netPrev.bytes_sent) / dt);
    downRate = Math.max(0, (io.bytes_recv - netPrev.bytes_recv) / dt);
  }

  // Feed the throughput sparklines once a real rate exists (needs two samples).
  if (upRate != null) {
    pushSample(netUpHist, upRate);
    pushSample(netDownHist, downRate);
    c.upVal.textContent = `\u2191 ${fmtRate(upRate)}`;
    c.downVal.textContent = `\u2193 ${fmtRate(downRate)}`;
  }
  // Throughput has no fixed ceiling, so scale each line to a shared rolling
  // window max (the larger of up/down peaks) and keep it readable.
  const winMax = Math.max(1, ...netUpHist, ...netDownHist);
  c.upSpark.update(netUpHist, winMax);
  c.downSpark.update(netDownHist, winMax);

  if (netIo) {
    netPrev = { bytes_sent: io.bytes_sent, bytes_recv: io.bytes_recv, t: now };
  }

  // Interface addresses: rebuild the block only when the membership changed.
  // Addresses are static per interface, so there is nothing to update in place
  // when the key is unchanged (the existing nodes stay untouched -> no flicker).
  if (c.ifaceKey !== ifaceKey) {
    if (c.ifaceWrap) { c.ifaceWrap.remove(); c.ifaceWrap = null; }
    if (names.length) {
      const wrap = el("div", { class: "srv-ifaces" });
      names.forEach((name) => {
        const rows = (ifaces[name] || []).map((a) =>
          el("div", { class: "iface-addr" }, [
            el("span", { class: "fam", text: a.family || "" }),
            el("span", { class: "adr", text: a.address || "" }),
          ]));
        wrap.appendChild(el("div", { class: "iface" }, [
          el("div", { class: "iface-name", text: name }),
          ...rows,
        ]));
      });
      body.appendChild(wrap);
      c.ifaceWrap = wrap;
    }
    c.ifaceKey = ifaceKey;
  }
}

// System: uptime + boot time + processes. Load average moved into the CPU
// block, so these three fold compactly into the grid.
function renderSystem(body, d) {
  let c = serverEls.sys;
  if (!c) {
    body.textContent = "";
    const uptime = makeMetricRow("uptime");
    const boot = makeMetricRow("boot time");
    const procs = makeMetricRow("processes");
    [uptime, boot, procs].forEach((t) => body.appendChild(t.node));
    c = serverEls.sys = { uptime, boot, procs };
  }

  const bootDate = typeof d.boot_time === "number"
    ? new Date(d.boot_time * 1000).toLocaleString()
    : "n/a";

  c.uptime.set(fmtDuration(d.uptime_seconds));
  c.boot.set(bootDate);
  c.procs.set(d.processes != null ? String(d.processes) : "n/a");
}

// Hero band: the four most-glanced overview metrics. CPU % and RAM % carry the
// rolling sparklines (fed here) and a thin bar; load 1m and uptime are terse
// numbers. Built once in the scaffold; this only mutates values/bars/points.
function renderHero(d) {
  const e = serverEls;
  const cpu = d.cpu || {};
  const mem = d.memory || {};

  const cpuPct = Number(cpu.percent) || 0;
  e.heroCpu.set(cpuPct.toFixed(1), cpuPct);
  pushSample(cpuHist, cpuPct);
  if (e.heroCpu.spark) e.heroCpu.spark.update(cpuHist, 100);

  const memPct = Number(mem.percent) || 0;
  e.heroMem.set(memPct.toFixed(1), memPct);
  pushSample(memHist, memPct);
  if (e.heroMem.spark) e.heroMem.spark.update(memHist, 100);

  const load = Array.isArray(cpu.load_average) ? cpu.load_average
    : (Array.isArray(e.loadAvg) ? e.loadAvg : null);
  e.heroLoad.set(load && load[0] != null ? Number(load[0]).toFixed(2) : "n/a");

  e.heroUptime.set(fmtDuration(d.uptime_seconds));
}

// ---------------------------------------------------------------------------
// Offline screen. Shown whenever /api/server-info cannot be reached (network
// error, non-2xx, or timeout). A single large "OFFLINE" word is the hero of
// the view; a terse secondary line reassures that the tab is still retrying.
// A subtle breathing animation (CSS) signals the active retry without any JS
// timer of its own. Built ONCE per offline episode: once this screen is up,
// further failed polls leave it untouched, so the animation never restarts and
// there is no flicker. No raw error text is ever surfaced here. All content is
// textContent / SVG attributes - never innerHTML.
// ---------------------------------------------------------------------------
function buildOfflineScreen(root) {
  root.textContent = "";
  const word = el("div", { class: "srv-offline-word", text: "OFFLINE" });
  const note = el("div", { class: "srv-offline-note", text: "waiting for server\u2026" });
  const dot = el("span", { class: "srv-offline-dot", "aria-hidden": "true" });
  const status = el("div", { class: "srv-offline-status" }, [dot, note]);
  const screen = el("div", { class: "srv-offline", role: "status", "aria-live": "polite" }, [
    word,
    status,
  ]);
  root.appendChild(screen);
}

// Fetch /api/server-info with a timeout so an unreachable/hung host cannot keep
// the request pending forever. Rejects on network error, non-2xx (via api()),
// or when the abort timer fires. The caller treats any rejection as "offline".
async function fetchServerInfo() {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), SERVER_FETCH_TIMEOUT_MS);
  try {
    return await api("/api/server-info", { signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

// Switch the panel into the offline view. No-op (leaves the existing screen and
// its running animation in place) when already offline, so repeated failures do
// not thrash the DOM.
function showServerOffline(root) {
  // Publish the shared offline state regardless of the current view (setConnState
  // is a no-op when unchanged, so this does not thrash). The serverView guard
  // below still prevents rebuilding the offline screen itself.
  setConnState("offline");
  if (serverView === "offline") return;
  buildOfflineScreen(root);
  serverEls = null; // force a fresh dashboard scaffold on the next reconnect
  serverView = "offline";
}

// True only while the Server panel is the active (visible) tab. The global
// heartbeat uses this to decide whether to do the dashboard DOM work: the poll
// and connState update happen every tick regardless, but the in-place renders
// (and the offline SCREEN) only run when the user is actually looking at them.
function serverPanelVisible() {
  const panel = $('.panel[data-panel="server"]');
  return !!panel && !panel.hidden;
}

// Render the latest payload into the live dashboard. Only called when the
// Server panel is visible. Rebuilds the scaffold exactly once on the
// offline->online transition (or first render), then patches values in place.
function renderServerDashboard(root, d) {
  if (serverView !== "dashboard" || !serverEls || !root.firstChild) {
    serverEls = buildServerScaffold(root);
    serverView = "dashboard";
    netPrev = null;
    cpuHist = [];
    memHist = [];
    netUpHist = [];
    netDownHist = [];
  }
  const e = serverEls;
  e.hostEl.textContent = d.hostname || "n/a";
  e.platEl.textContent = d.platform || "";
  // Load average is a top-level payload key; stash it so renderCpu (which now
  // owns the load display) can read it without changing its (body, cpu) shape.
  e.loadAvg = Array.isArray(d.load_average) ? d.load_average : null;
  renderHero(d);
  renderCpu(e.cpuBody, d.cpu || {});
  renderMemory(e.memBody, d.memory || {});
  renderDisks(e.diskBody, d.disks, d.disk_io);
  renderNetwork(e.netBody, d.net_io, d.net_addrs);
  renderSystem(e.sysBody, d);
}

// One heartbeat tick: fetch /api/server-info and drive the shared connState.
// This is the SINGLE poller for the whole app (see the heartbeat loop below).
// On success it publishes "online"; on any failure (network error, non-2xx,
// timeout) it publishes "offline". connState therefore stays fresh on EVERY
// tab, not just Server. When the Server panel is visible it additionally feeds
// the payload into the live dashboard render (or, on failure, the OFFLINE
// screen); when it is not visible it skips all that DOM work. The latest good
// payload is cached so showing the Server tab can paint immediately.
let lastServerPayload = null; // most recent successful /api/server-info payload

async function heartbeatPoll() {
  const root = $("#server-info");
  const visible = serverPanelVisible();

  let d;
  try {
    d = await fetchServerInfo();
  } catch {
    // Network error, non-2xx, or timeout. Publish offline (no-op when already
    // offline) for every tab. Only touch the Server DOM when it is visible.
    if (visible && root) {
      showServerOffline(root);
    } else {
      setConnState("offline");
    }
    return;
  }

  lastServerPayload = d;
  // Successful poll -> publish the shared online state (no-op when unchanged).
  setConnState("online");
  // Dashboard DOM work only when the user is on the Server tab.
  if (visible && root) renderServerDashboard(root, d);
}

// Smoothly advance the fill ring + numeric countdown toward the next refresh.
// Only runs while the Server panel is visible (started/stopped by the tab
// hooks). It animates against serverCycleStart, which the heartbeat stamps at
// the start of every tick, so the ring/countdown stay in sync with the single
// global cadence. If the dashboard scaffold isn't present yet (serverEls null,
// e.g. offline screen showing) it simply skips the ring update and keeps
// requesting frames, resuming cleanly once the dashboard is rebuilt.
function animateRing() {
  if (serverEls && serverEls.ringFill) {
    const interval = serverRefreshMs();
    const elapsed = performance.now() - serverCycleStart;
    const frac = Math.max(0, Math.min(1, elapsed / interval));
    // Offset goes from full circumference (empty) to 0 (full ring).
    serverEls.ringFill.setAttribute("stroke-dashoffset", String(RING_CIRC * (1 - frac)));
    const remaining = Math.max(0, (interval - elapsed) / 1000);
    serverEls.countVal.textContent = `${remaining.toFixed(1)}s`;
  }
  serverRingRAF = requestAnimationFrame(animateRing);
}

// Start/stop the ring+countdown animation. The ring is a Server-tab-only
// affordance, so it runs only while that panel is visible; the heartbeat poll
// keeps running regardless.
function startServerRing() {
  if (serverRingRAF) return;
  serverRingRAF = requestAnimationFrame(animateRing);
}
function stopServerRing() {
  if (serverRingRAF) { cancelAnimationFrame(serverRingRAF); serverRingRAF = null; }
}

// ---------------------------------------------------------------------------
// Global heartbeat: the single always-on poll loop.
//
// Runs for the life of the page across ALL tabs. Each tick stamps the cycle
// start (so the Server ring stays in sync), polls /api/server-info once via
// heartbeatPoll (which drives connState app-wide and renders the Server
// dashboard only when that panel is visible), then self-reschedules
// serverRefreshMs() later. Self-rescheduling setTimeout (not setInterval)
// means a slow/timed-out fetch can never overlap the next one, and an interval
// change from Settings is picked up on the very next tick. Continues polling
// while OFFLINE too, which is how recovery is detected.

// Sentinel so a reschedule that resolves after stopHeartbeat() doesn't revive
// the loop. Distinguishable from null (never started) and a timer id.
const STOPPED = Symbol("heartbeat-stopped");
let heartbeatTimer = null;

function heartbeatTick() {
  serverCycleStart = performance.now();
  // Chain the reschedule off the poll's completion so a slow fetch can't cause
  // overlapping requests; the next tick fires serverRefreshMs() AFTER this one
  // settles.
  heartbeatPoll().finally(() => {
    // Guard against a stop (page hidden / teardown) that happened mid-fetch.
    if (heartbeatTimer === STOPPED) return;
    heartbeatTimer = setTimeout(heartbeatTick, serverRefreshMs());
  });
}

function startHeartbeat() {
  if (heartbeatTimer && heartbeatTimer !== STOPPED) return; // already running
  heartbeatTimer = null;
  heartbeatTick(); // immediate poll, then self-reschedules
}

function stopHeartbeat() {
  if (heartbeatTimer && heartbeatTimer !== STOPPED) clearTimeout(heartbeatTimer);
  heartbeatTimer = STOPPED;
}

// Restart the heartbeat so a refresh-interval change from Settings applies
// promptly instead of waiting out the already-scheduled (old-interval) tick.
function restartHeartbeat() {
  stopHeartbeat();
  startHeartbeat();
}

// Page Visibility: when the whole browser tab is backgrounded there is no point
// polling, so pause the heartbeat; on return, fire an immediate poll so
// connState (and the Server dashboard, if visible) is fresh right away.
function initHeartbeatVisibility() {
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      stopHeartbeat();
    } else {
      restartHeartbeat(); // startHeartbeat does an immediate poll
    }
  });
}

function initServer() {
  tabHooks["server"] = () => {
    // The heartbeat keeps running for connState; here we only (re)prime the
    // Server-tab DOM + animation. Reset scaffold/history so a fresh visit
    // starts clean and the first post-show throughput sample can't spike.
    serverEls = null; // rebuild scaffold fresh each time the tab is shown
    serverView = null; // unknown until a poll paints (dashboard/offline)
    netPrev = null; // reset throughput baseline
    // Reset the rolling sparkline windows so a fresh visit starts empty.
    cpuHist = [];
    memHist = [];
    netUpHist = [];
    netDownHist = [];
    // Paint immediately from the latest cached payload if we have one, so the
    // user doesn't stare at a blank panel for up to a full interval; otherwise
    // reflect a known-offline state right away.
    const root = $("#server-info");
    if (root) {
      if (connState === "offline") {
        showServerOffline(root);
      } else if (lastServerPayload) {
        renderServerDashboard(root, lastServerPayload);
      }
    }
    restartHeartbeat(); // immediate fresh poll aligned to this show
    serverCycleStart = performance.now();
    startServerRing();
  };
}

// ===========================================================================
// Welcome previews: compact read-only cards that click through to full tabs
// ===========================================================================
// Each card's header click jumps to the corresponding full tab via showTab().
// User-supplied strings go through el()'s text: -> textContent (never HTML).
function previewCard(tabName, title, bodyNode) {
  const header = el("button", {
    class: "preview-head",
    type: "button",
    title: `open ${title}`,
  }, [
    el("span", { class: "preview-title", text: title }),
    el("span", { class: "preview-open", text: "open \u2192" }),
  ]);
  header.addEventListener("click", () => showTab(tabName));
  return el("div", { class: "preview-card" }, [header, bodyNode]);
}

function renderBookmarksPreview(body) {
  body.textContent = "";
  if (!bookmarks.length) {
    body.appendChild(el("p", { class: "preview-empty", text: "No bookmarks yet." }));
    return;
  }
  const tiles = el("div", { class: "preview-tiles" });
  bookmarks.slice(0, 6).forEach((bm) => {
    tiles.appendChild(el("a", {
      class: "preview-tile",
      href: bm.url,
      target: "_blank",
      rel: "noopener noreferrer",
      text: bm.name || bm.url,
    }));
  });
  body.appendChild(tiles);
}

function renderBoardPreview(body) {
  body.textContent = "";
  const cols = Array.isArray(board.columns) ? board.columns : [];
  if (!cols.length) {
    body.appendChild(el("p", { class: "preview-empty", text: "No columns yet." }));
    return;
  }
  const list = el("div", { class: "preview-cols" });
  cols.slice(0, 4).forEach((col) => {
    const cards = board.cards.filter((c) => c.columnId === col.id);
    const titles = cards.slice(0, 2).map((c) =>
      el("span", { class: "preview-col-card", text: c.name || "untitled" }));
    const summary = cards.length
      ? titles
      : [el("span", { class: "preview-empty", text: "empty" })];
    list.appendChild(el("div", { class: "preview-col" }, [
      el("div", { class: "preview-col-head" }, [
        el("span", { class: "preview-col-name", text: col.name || "column" }),
        el("span", { class: "preview-col-count", text: String(cards.length) }),
      ]),
      el("div", { class: "preview-col-cards" }, summary),
    ]));
  });
  body.appendChild(list);
}

function renderServerPreview(body, info) {
  body.textContent = "";
  if (!info) {
    body.appendChild(el("p", { class: "preview-empty", text: "loading..." }));
    return;
  }
  const cpu = (info.cpu && Number(info.cpu.percent)) || 0;
  const mem = (info.memory && Number(info.memory.percent)) || 0;
  const stats = el("div", { class: "preview-stats" }, [
    el("div", { class: "preview-stat" }, [
      el("span", { class: "preview-stat-label", text: "CPU" }),
      el("span", { class: "preview-stat-val", text: `${cpu.toFixed(1)}%` }),
    ]),
    el("div", { class: "preview-stat" }, [
      el("span", { class: "preview-stat-label", text: "Memory" }),
      el("span", { class: "preview-stat-val", text: `${mem.toFixed(1)}%` }),
    ]),
    el("div", { class: "preview-stat" }, [
      el("span", { class: "preview-stat-label", text: "Uptime" }),
      el("span", { class: "preview-stat-val", text: fmtDuration(info.uptime_seconds) }),
    ]),
  ]);
  body.appendChild(stats);
}

let welcomeServerTimer = null;

function stopWelcomeServerPoll() {
  if (welcomeServerTimer) { clearTimeout(welcomeServerTimer); welcomeServerTimer = null; }
}

function initWelcome() {
  const grid = $("#welcome-previews");
  if (!grid) return;

  const bmBody = el("div", { class: "preview-body" });
  const boardBody = el("div", { class: "preview-body" });
  const srvBody = el("div", { class: "preview-body" });

  grid.textContent = "";
  grid.appendChild(previewCard("bookmarks", "Bookmarks", bmBody));
  grid.appendChild(previewCard("board", "Board", boardBody));
  grid.appendChild(previewCard("server", "Server", srvBody));

  const renderAll = () => {
    renderBookmarksPreview(bmBody);
    renderBoardPreview(boardBody);
  };
  renderAll();
  renderServerPreview(srvBody, null);

  // Re-render bookmark/board previews whenever the Welcome tab becomes
  // visible so freshly-loaded data shows up.
  tabHooks["welcome"] = () => {
    renderAll();
    // Light slow poll for server stats only while Welcome is visible.
    const poll = async () => {
      const panel = $('.panel[data-panel="welcome"]');
      if (!panel || panel.hidden) { stopWelcomeServerPoll(); return; }
      try {
        const info = await api("/api/server-info");
        renderServerPreview(srvBody, info);
      } catch { /* leave previous preview in place */ }
      welcomeServerTimer = setTimeout(poll, 5000);
    };
    stopWelcomeServerPoll();
    poll();
  };
}

// ===========================================================================
// Settings: accent color, server refresh interval, boot-animation toggle,
// plus export / import. Persisted in state.settings via /api/settings.
// ===========================================================================
// window.__settings is populated early in init() so accent + refresh apply
// immediately; controls below write back through a debounced PUT.
function applyAccent(hex) {
  if (typeof hex === "string" && hex) {
    document.documentElement.style.setProperty("--accent", hex);
  }
}

const saveSettings = debounce(async (patch) => {
  try {
    const next = await api("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    window.__settings = next || window.__settings;
  } catch (e) { console.error(e); }
}, 400);

function initSettings() {
  const s = window.__settings || {};

  // --- Accent color picker: live apply + debounced persist ---
  const accent = $("#accent-picker");
  if (accent) {
    if (typeof s.accent === "string" && /^#[0-9a-fA-F]{6}$/.test(s.accent)) {
      accent.value = s.accent;
    }
    accent.addEventListener("input", () => {
      applyAccent(accent.value);
      saveSettings({ accent: accent.value });
    });
  }

  // --- Server refresh interval ---
  const refresh = $("#refresh-interval");
  if (refresh) {
    if (Number.isFinite(Number(s.serverRefreshMs))) refresh.value = s.serverRefreshMs;
    refresh.addEventListener("change", () => {
      let v = Math.round(Number(refresh.value));
      if (!Number.isFinite(v) || v < 100) v = 100;
      refresh.value = v;
      window.__settings = Object.assign({}, window.__settings, { serverRefreshMs: v });
      saveSettings({ serverRefreshMs: v });
      // Apply the new cadence immediately to the always-on heartbeat so the
      // next tick (on every tab) uses the new interval.
      restartHeartbeat();
    });
  }

  // --- Boot-animation toggle ---
  const boot = $("#boot-toggle");
  if (boot) {
    boot.checked = !!s.bootAnimation;
    boot.addEventListener("change", () => {
      window.__settings = Object.assign({}, window.__settings, { bootAnimation: boot.checked });
      saveSettings({ bootAnimation: boot.checked });
    });
  }

  // --- Export / import ---
  // Export is gated on the shared connectivity state: only a confirmed
  // "offline" disables it (unknown/online both allow it). Because an <a> can't
  // be truly disabled, we intercept clicks and toggle a greyed class; a small
  // status span mirrors the state.
  const exportLink = $("#export-link");
  const exportStatus = $("#export-status");
  if (exportLink) {
    exportLink.href = "/api/export";
    exportLink.addEventListener("click", (e) => {
      if (connState === "offline") e.preventDefault();
    });
    onConnState((state) => {
      const offline = state === "offline";
      exportLink.classList.toggle("is-disabled", offline);
      exportLink.setAttribute("aria-disabled", offline ? "true" : "false");
      if (exportStatus) exportStatus.textContent = offline ? "offline" : "";
    });
  }

  const fileInput = $("#import-file");
  const status = $("#import-status");
  if (!fileInput) return;
  fileInput.addEventListener("change", async () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    status.textContent = "importing...";
    status.classList.remove("ok");
    try {
      const fd = new FormData();
      fd.append("file", file);
      await api("/api/import", { method: "POST", body: fd });
      status.textContent = "imported";
      status.classList.add("ok");
      // Reload all UI state from the server.
      await Promise.all([loadBookmarks(), loadBoard()]);
    } catch (e) {
      status.textContent = "import failed";
      console.error(e);
    } finally {
      fileInput.value = "";
    }
  });
}

// ===========================================================================
// Boot
// ===========================================================================
async function loadSettings() {
  try {
    const s = await api("/api/settings");
    window.__settings = s && typeof s === "object" ? s : {};
  } catch {
    window.__settings = {};
  }
  return window.__settings;
}

async function init() {
  // Fetch settings first so the accent + refresh interval are in effect
  // before anything renders, and the boot animation can be gated on them.
  const s = await loadSettings();
  applyAccent(s.accent);

  runBoot(!!s.bootAnimation); // overlay only; never blocks the calls below
  initTabs();
  initClock();
  initConnIndicator();
  initWelcome();
  initBookmarks();
  initBoard();
  initServer();
  initSettings();
  showTab("welcome");

  // Start the always-on global heartbeat. It polls /api/server-info on the
  // refresh interval across ALL tabs and drives the shared connState, so the
  // Welcome indicator and Settings export gating stay live everywhere. The
  // first poll fires immediately so connState resolves from "unknown" fast
  // instead of waiting a full interval.
  initHeartbeatVisibility();
  startHeartbeat();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
