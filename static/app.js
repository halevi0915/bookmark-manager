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
  if (tabHooks[name]) tabHooks[name]();
}

function initTabs() {
  $$(".tab").forEach((t) => {
    t.addEventListener("click", () => showTab(t.dataset.tab));
  });
}

// ===========================================================================
// Welcome: large centered clock, date, and time-of-day greeting
// ===========================================================================
function greetingFor(hour) {
  if (hour < 5) return "good night";
  if (hour < 12) return "good morning";
  if (hour < 18) return "good afternoon";
  return "good evening";
}

function initClock() {
  const clock = $("#clock");
  const dateEl = $("#date");
  const greetEl = $("#greeting");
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
    if (greetEl) greetEl.textContent = greetingFor(now.getHours());
  };
  tick();
  setInterval(tick, 1000);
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
// Server info: dense read-only host dashboard (psutil payload; poll visible)
// ===========================================================================

// Single tunable default. FEAT-004 may override at runtime via a settings
// value (window.__settings.serverRefreshMs); this constant is the fallback.
const SERVER_REFRESH_MS = 1000;

function serverRefreshMs() {
  const s = window.__settings;
  const v = s && Number(s.serverRefreshMs);
  return Number.isFinite(v) && v >= 100 ? v : SERVER_REFRESH_MS;
}

let serverTimer = null; // schedules the next fetch
let serverRingRAF = null; // animation frame for the fill ring
let serverCycleStart = 0; // timestamp the current refresh cycle began
let netPrev = null; // { bytes_sent, bytes_recv, t } from the previous sample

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

function stat(label, value, sub, percent) {
  const children = [
    el("div", { class: "stat-label", text: label }),
    el("div", { class: "stat-value", text: value }),
  ];
  if (sub) children.push(el("div", { class: "stat-sub", text: sub }));
  if (typeof percent === "number") {
    const bar = el("div", { class: "bar" }, [el("span", {})]);
    bar.firstChild.style.width = `${Math.max(0, Math.min(100, percent))}%`;
    children.push(bar);
  }
  return el("div", { class: "stat" }, children);
}

// ---------------------------------------------------------------------------
// In-place stat tiles.
//
// The server-info sections refresh ~once per second. Re-creating the tile DOM
// every cycle replayed each tile's CSS transitions (e.g. `.stat` border-color)
// and forced repaints, which showed up as a green border flicker. To avoid
// that, a tile is built ONCE and later refreshes only mutate its dynamic
// text/bar-width via the setters returned here. The tile's structure (whether
// it carries a sub line / a bar) is fixed at build time by passing the flags;
// callers that always supply a sub or percent must say so up front.
// ---------------------------------------------------------------------------
function makeStatTile(label, opts = {}) {
  const valueEl = el("div", { class: "stat-value", text: "" });
  const children = [
    el("div", { class: "stat-label", text: label }),
    valueEl,
  ];
  let subEl = null;
  if (opts.sub) {
    subEl = el("div", { class: "stat-sub", text: "" });
    children.push(subEl);
  }
  let barSpan = null;
  if (opts.bar) {
    const bar = el("div", { class: "bar" }, [el("span", {})]);
    barSpan = bar.firstChild;
    children.push(bar);
  }
  let metaEl = null;
  if (opts.meta) {
    metaEl = el("div", { class: "stat-meta", text: "" });
    children.push(metaEl);
  }
  const node = el("div", { class: "stat" }, children);
  return {
    node,
    set(value, sub, percent, meta) {
      if (value != null) valueEl.textContent = value;
      if (subEl && sub != null) subEl.textContent = sub;
      if (barSpan && typeof percent === "number") {
        barSpan.style.width = `${Math.max(0, Math.min(100, percent))}%`;
      }
      if (metaEl && meta != null) metaEl.textContent = meta;
    },
  };
}

function section(title, body) {
  return el("div", { class: "srv-section" }, [
    el("div", { class: "srv-section-title", text: title }),
    body,
  ]);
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

// Fixed scaffold (top bar with ring + countdown + identity, and the section
// hosts) is built once so live refreshes only patch the values in place.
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

  const cpuBody = el("div", {});
  const memBody = el("div", { class: "srv-grid" });
  const diskBody = el("div", { class: "srv-grid" });
  const netBody = el("div", {});
  const sysBody = el("div", { class: "srv-grid" });

  root.appendChild(topbar);
  root.appendChild(section("CPU", cpuBody));
  root.appendChild(section("Memory", memBody));
  root.appendChild(section("Disks", diskBody));
  root.appendChild(section("Network", netBody));
  root.appendChild(section("System", sysBody));

  return { ringFill: fill, countVal, hostEl, platEl, cpuBody, memBody, diskBody, netBody, sysBody };
}

let serverEls = null; // cached scaffold references for the current panel

// Each render* function builds its tile DOM ONCE (first call, caching the
// mutable setters on the section cache stashed on `serverEls`) and on every
// later refresh only writes new values in place. This avoids tearing down and
// recreating `.stat` / `.core` / disk / iface nodes each cycle, which was what
// replayed the CSS border-color transitions and caused the green flicker.

function renderCpu(body, cpu) {
  let c = serverEls.cpu;
  const cores = Array.isArray(cpu.per_core) ? cpu.per_core : [];
  const hasFreq = typeof cpu.freq_mhz === "number" && cpu.freq_mhz > 0;

  // (Re)build the stable structure only on first render or when a structural
  // aspect changed (core count, or whether the optional frequency tile shows).
  if (!c || c.coreCount !== cores.length || c.hasFreq !== hasFreq) {
    body.textContent = "";
    const grid = el("div", { class: "srv-grid" });
    const usage = makeStatTile("CPU usage", { bar: true });
    const count = makeStatTile("Cores", { sub: true });
    grid.appendChild(usage.node);
    grid.appendChild(count.node);
    let freq = null;
    if (hasFreq) {
      freq = makeStatTile("Frequency", { sub: true });
      grid.appendChild(freq.node);
    }
    body.appendChild(grid);

    const coreTiles = [];
    if (cores.length) {
      const wrap = el("div", { class: "srv-cores" });
      cores.forEach((_, i) => {
        const pctEl = el("span", { class: "core-pct", text: "" });
        const bar = el("div", { class: "bar" }, [el("span", {})]);
        wrap.appendChild(el("div", { class: "core" }, [
          el("div", { class: "core-head" }, [
            el("span", { class: "core-id", text: `c${i}` }),
            pctEl,
          ]),
          bar,
        ]));
        coreTiles.push({ pctEl, barSpan: bar.firstChild });
      });
      body.appendChild(wrap);
    }
    c = serverEls.cpu = {
      coreCount: cores.length, hasFreq, usage, count, freq, coreTiles,
    };
  }

  const pct = Number(cpu.percent) || 0;
  c.usage.set(`${pct.toFixed(1)}%`, null, pct);

  const logical = cpu.count_logical;
  const physical = cpu.count_physical;
  c.count.set(
    `${physical != null ? physical : "?"} / ${logical != null ? logical : "?"}`,
    "physical / logical",
  );

  if (c.freq) {
    c.freq.set(`${(cpu.freq_mhz / 1000).toFixed(2)} GHz`, `${Math.round(cpu.freq_mhz)} MHz`);
  }

  cores.forEach((v, i) => {
    const t = c.coreTiles[i];
    if (!t) return;
    const cp = Number(v) || 0;
    t.pctEl.textContent = `${cp.toFixed(0)}%`;
    t.barSpan.style.width = `${Math.max(0, Math.min(100, cp))}%`;
  });
}

function renderMemory(body, mem) {
  let c = serverEls.mem;
  if (!c) {
    body.textContent = "";
    const ram = makeStatTile("RAM", { sub: true, bar: true });
    const swap = makeStatTile("Swap", { sub: true, bar: true });
    body.appendChild(ram.node);
    body.appendChild(swap.node);
    c = serverEls.mem = { ram, swap };
  }

  const vpct = Number(mem.percent) || 0;
  c.ram.set(
    `${fmtBytes(mem.used)} / ${fmtBytes(mem.total)}`,
    `${vpct.toFixed(1)}% used  \u00b7  ${fmtBytes(mem.available)} available`,
    vpct,
  );
  const swap = mem.swap || {};
  const spct = Number(swap.percent) || 0;
  c.swap.set(
    `${fmtBytes(swap.used)} / ${fmtBytes(swap.total)}`,
    `${spct.toFixed(1)}% used`,
    spct,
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
      const t = makeStatTile(dk.mountpoint || dk.device || "disk", { sub: true, bar: true, meta: true });
      body.appendChild(t.node);
      return t;
    });
    let io = null;
    if (hasIo) {
      io = makeStatTile("Disk I/O", { sub: true });
      body.appendChild(io.node);
    }
    c = serverEls.disks = { key, tiles, io };
  }

  list.forEach((dk, i) => {
    const pct = Number(dk.percent) || 0;
    c.tiles[i].set(
      `${fmtBytes(dk.used)} / ${fmtBytes(dk.total)}`,
      `${pct.toFixed(1)}% used  \u00b7  ${fmtBytes(dk.free)} free`,
      pct,
      `${dk.device || ""}  ${dk.fstype || ""}`.trim(),
    );
  });

  if (c.io) {
    c.io.set(
      `\u2191 ${fmtBytes(diskIo.write_bytes)}  \u2193 ${fmtBytes(diskIo.read_bytes)}`,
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
    const grid = el("div", { class: "srv-grid" });
    const transferred = makeStatTile("Transferred", { sub: true });
    const throughput = makeStatTile("Throughput", { sub: true });
    grid.appendChild(transferred.node);
    grid.appendChild(throughput.node);
    body.appendChild(grid);
    c = serverEls.net = { transferred, throughput, ifaceKey: null, ifaceWrap: null };
  }

  c.transferred.set(
    `\u2191 ${fmtBytes(io.bytes_sent)}  \u2193 ${fmtBytes(io.bytes_recv)}`,
    `${io.packets_sent != null ? io.packets_sent : "?"} pkts sent  \u00b7  ${io.packets_recv != null ? io.packets_recv : "?"} pkts recv`,
  );

  // Throughput: rate of change of counters between successive refreshes.
  const now = performance.now();
  let upRate = null;
  let downRate = null;
  if (netIo && netPrev && now > netPrev.t) {
    const dt = (now - netPrev.t) / 1000;
    upRate = Math.max(0, (io.bytes_sent - netPrev.bytes_sent) / dt);
    downRate = Math.max(0, (io.bytes_recv - netPrev.bytes_recv) / dt);
  }
  c.throughput.set(
    upRate == null
      ? "\u2191 n/a  \u2193 n/a"
      : `\u2191 ${fmtRate(upRate)}  \u2193 ${fmtRate(downRate)}`,
    "rate since last refresh",
  );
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

function renderSystem(body, d) {
  let c = serverEls.sys;
  if (!c) {
    body.textContent = "";
    const uptime = makeStatTile("Uptime");
    const boot = makeStatTile("Boot time");
    const procs = makeStatTile("Processes");
    const load = makeStatTile("load avg (1m / 5m / 15m)");
    [uptime, boot, procs, load].forEach((t) => body.appendChild(t.node));
    c = serverEls.sys = { uptime, boot, procs, load };
  }

  const load = Array.isArray(d.load_average)
    ? d.load_average.map((x) => Number(x).toFixed(2)).join("  /  ")
    : "n/a";
  const bootDate = typeof d.boot_time === "number"
    ? new Date(d.boot_time * 1000).toLocaleString()
    : "n/a";

  c.uptime.set(fmtDuration(d.uptime_seconds));
  c.boot.set(bootDate);
  c.procs.set(d.processes != null ? String(d.processes) : "n/a");
  c.load.set(load);
}

async function refreshServerInfo() {
  const root = $("#server-info");
  if (!root) return;
  if (!serverEls || !root.firstChild) {
    serverEls = buildServerScaffold(root);
  }
  let d;
  try {
    d = await api("/api/server-info");
  } catch {
    root.textContent = "";
    root.appendChild(el("p", { class: "note", text: "failed to load server info" }));
    serverEls = null;
    return;
  }
  const e = serverEls;
  e.hostEl.textContent = d.hostname || "n/a";
  e.platEl.textContent = d.platform || "";
  renderCpu(e.cpuBody, d.cpu || {});
  renderMemory(e.memBody, d.memory || {});
  renderDisks(e.diskBody, d.disks, d.disk_io);
  renderNetwork(e.netBody, d.net_io, d.net_addrs);
  renderSystem(e.sysBody, d);
}

// Smoothly advance the fill ring + numeric countdown toward the next refresh.
function animateRing() {
  if (!serverEls) return;
  const interval = serverRefreshMs();
  const elapsed = performance.now() - serverCycleStart;
  const frac = Math.max(0, Math.min(1, elapsed / interval));
  // Offset goes from full circumference (empty) to 0 (full ring).
  serverEls.ringFill.setAttribute("stroke-dashoffset", String(RING_CIRC * (1 - frac)));
  const remaining = Math.max(0, (interval - elapsed) / 1000);
  serverEls.countVal.textContent = `${remaining.toFixed(1)}s`;
  serverRingRAF = requestAnimationFrame(animateRing);
}

function stopServerLoop() {
  if (serverTimer) { clearTimeout(serverTimer); serverTimer = null; }
  if (serverRingRAF) { cancelAnimationFrame(serverRingRAF); serverRingRAF = null; }
}

function serverTick() {
  const panel = $('.panel[data-panel="server"]');
  if (!panel || panel.hidden) { stopServerLoop(); return; }
  serverCycleStart = performance.now();
  refreshServerInfo();
  serverTimer = setTimeout(serverTick, serverRefreshMs());
}

// Restart the poll/ring loop so a refresh-interval change applies promptly
// instead of waiting out the already-scheduled (old-interval) tick. No-op
// when the Server tab isn't the active panel.
function restartServerLoop() {
  const panel = $('.panel[data-panel="server"]');
  if (!panel || panel.hidden) return;
  stopServerLoop();
  serverCycleStart = performance.now();
  serverTick();
  animateRing();
}

function initServer() {
  tabHooks["server"] = () => {
    stopServerLoop();
    serverEls = null; // rebuild scaffold fresh each time the tab is shown
    netPrev = null; // reset throughput baseline
    serverCycleStart = performance.now();
    serverTick();
    animateRing();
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
      // Apply the new cadence immediately if the Server tab is live.
      restartServerLoop();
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
  const exportLink = $("#export-link");
  if (exportLink) exportLink.href = "/api/export";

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
  initWelcome();
  initBookmarks();
  initBoard();
  initServer();
  initSettings();
  showTab("welcome");
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
