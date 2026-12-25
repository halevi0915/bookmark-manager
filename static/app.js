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
// Boot animation (skippable, non-blocking)
// ===========================================================================
function runBoot() {
  const overlay = $("#boot-overlay");
  const textNode = $("#boot-text");
  if (!overlay || !textNode) return;

  const lines = [
    "> initializing dashboard...",
    "> mounting /api endpoints",
    "> ok",
  ];
  const full = lines.join("\n") + "\n";
  let i = 0;

  let dismissed = false;
  const dismiss = () => {
    if (dismissed) return;
    dismissed = true;
    clearInterval(timer);
    overlay.classList.add("hidden");
    document.removeEventListener("keydown", dismiss);
  };

  // ~400ms total type-out, then auto-dismiss shortly after.
  const step = Math.max(8, Math.floor(400 / full.length));
  const timer = setInterval(() => {
    i += 1;
    textNode.textContent = full.slice(0, i);
    if (i >= full.length) {
      clearInterval(timer);
      setTimeout(dismiss, 120);
    }
  }, step);

  overlay.addEventListener("click", dismiss);
  $("#boot-skip").addEventListener("click", (e) => { e.stopPropagation(); dismiss(); });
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
// Welcome: clock + ASCII banner
// ===========================================================================
const ASCII_BANNER = [
  " ___   ___   ___  _  _  ___  ___   ___   ___  ___ ",
  "|   \\ / _ \\ / __|| || || _ )/ _ \\ / _ \\ | _ \\|   \\",
  "| |) | (_) |\\__ \\| __ || _ \\ (_) | (_) ||   /| |) |",
  "|___/ \\___/ |___/|_||_||___/\\___/ \\___/ |_|_\\|___/",
].join("\n");

function initClock() {
  const banner = $(".ascii-banner");
  if (banner) banner.textContent = ASCII_BANNER;

  const clock = $("#clock");
  const dateEl = $("#date");
  const pad = (n) => String(n).padStart(2, "0");
  const tick = () => {
    const now = new Date();
    clock.textContent = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    dateEl.textContent = now.toLocaleDateString(undefined, {
      weekday: "long", year: "numeric", month: "long", day: "numeric",
    });
  };
  tick();
  setInterval(tick, 1000);
}

// ===========================================================================
// Scratchpad (autosave debounced ~500ms)
// ===========================================================================
function initScratchpad() {
  const ta = $("#scratchpad");
  const status = $("#scratch-status");
  if (!ta) return;

  api("/api/scratchpad")
    .then((d) => { ta.value = (d && d.text) || ""; })
    .catch(() => {});

  const save = debounce(async () => {
    try {
      await api("/api/scratchpad", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: ta.value }),
      });
      status.textContent = "saved";
      status.classList.add("ok");
      setTimeout(() => { status.textContent = ""; status.classList.remove("ok"); }, 1200);
    } catch {
      status.textContent = "save failed";
    }
  }, 500);

  ta.addEventListener("input", () => { status.textContent = "..."; save(); });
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

function cardEl(card) {
  const nameEl = el("span", { class: "card-name", text: card.name });
  const node = el("div", {
    class: "card",
    draggable: true,
    dataset: { cardId: card.id },
  }, [nameEl]);

  // Native HTML5 drag-and-drop source.
  node.addEventListener("dragstart", (e) => {
    e.dataTransfer.setData("text/plain", card.id);
    e.dataTransfer.effectAllowed = "move";
    node.classList.add("dragging");
  });
  node.addEventListener("dragend", () => node.classList.remove("dragging"));

  // Click opens the Jira-like detail view (editable title + description).
  node.addEventListener("click", () => {
    if (node.classList.contains("dragging")) return;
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

  const panel = el("div", { class: "card-detail" }, [
    el("div", { class: "detail-head" }, [
      el("span", { class: "detail-label", text: "card" }),
      closeBtn,
    ]),
    titleIn,
    el("label", { class: "detail-sub", text: "description" }),
    descIn,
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

  // Drop target.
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
    if (card && card.columnId !== column.id) {
      card.columnId = column.id;
      renderBoard();
      queueBoardSave();
    }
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
// Server info (HOST stats; poll while visible)
// ===========================================================================
let serverTimer = null;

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

async function refreshServerInfo() {
  const grid = $("#server-info");
  if (!grid) return;
  let d;
  try {
    d = await api("/api/server-info");
  } catch {
    grid.textContent = "";
    grid.appendChild(el("p", { class: "note", text: "failed to load server info" }));
    return;
  }
  const cpu = d.cpu || {};
  const mem = d.memory || {};
  const disk = d.disk || {};
  const load = Array.isArray(cpu.load_average)
    ? cpu.load_average.map((x) => Number(x).toFixed(2)).join("  ")
    : "n/a";

  grid.textContent = "";
  grid.appendChild(stat("CPU", `${Number(cpu.percent || 0).toFixed(0)}%`,
    `${cpu.count != null ? cpu.count + " cores" : ""}`, Number(cpu.percent) || 0));
  grid.appendChild(stat("Memory", `${fmtBytes(mem.used)} / ${fmtBytes(mem.total)}`,
    `${Number(mem.percent || 0).toFixed(0)}% used`, Number(mem.percent) || 0));
  grid.appendChild(stat("Disk", `${fmtBytes(disk.used)} / ${fmtBytes(disk.total)}`,
    `${Number(disk.percent || 0).toFixed(0)}% used`, Number(disk.percent) || 0));
  grid.appendChild(stat("Uptime", fmtDuration(d.uptime_seconds)));
  grid.appendChild(stat("Load avg", load, "1m  5m  15m"));
  grid.appendChild(stat("Host", d.hostname || "n/a", d.platform || ""));
}

function initServer() {
  tabHooks["server"] = () => {
    refreshServerInfo();
    if (serverTimer) clearInterval(serverTimer);
    serverTimer = setInterval(() => {
      const panel = $('.panel[data-panel="server"]');
      if (panel && !panel.hidden) refreshServerInfo();
      else { clearInterval(serverTimer); serverTimer = null; }
    }, 3000);
  };
}

// ===========================================================================
// Data: export / import
// ===========================================================================
function initData() {
  // Ensure the export anchor points at the download endpoint.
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
      const ta = $("#scratchpad");
      if (ta) {
        const sp = await api("/api/scratchpad").catch(() => null);
        if (sp) ta.value = sp.text || "";
      }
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
function init() {
  runBoot(); // overlay only; does not block the calls below
  initTabs();
  initClock();
  initScratchpad();
  initBookmarks();
  initBoard();
  initServer();
  initData();
  showTab("welcome");
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
