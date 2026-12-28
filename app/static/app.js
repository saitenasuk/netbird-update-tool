// NetBird 更新台 v2 — IDE Workbench Vanilla ES Module (no build step, LAN-offline friendly)

const ALL_CONTROL_SERVICES = ["management", "dashboard", "signal", "relay"];
const DEFAULT_CONTROL_PATHS = {
  compose_dir: "/opt/netbird",
  stack_name: "netbird",
  data_dir: "/opt/netbird/management",
  backup_dir: "/opt/netbird/backups",
  backup_keep: 7,
};
const SSE_RETRY_DELAYS = [1500, 3000, 5000, 8000, 12000];
const SVG_NS = "http://www.w3.org/2000/svg";

function readPref(key, fallback) {
  try {
    const val = localStorage.getItem(key);
    return val === null ? fallback : val;
  } catch {
    return fallback;
  }
}

function writePref(key, val) {
  try {
    localStorage.setItem(key, String(val));
  } catch {
    // ignore storage errors
  }
}

const state = {
  authEnabled: false,
  nodes: [],
  keys: [],
  upstream: null,
  probes: {},
  probingNodes: new Set(),
  probeProgress: { active: false, done: 0, total: 0 },
  probeSse: null,
  jobs: [],
  activeJobId: null,
  activeJobDone: false,
  renderedLogCount: 0,
  sse: null,
  sseRetryCount: 0,
  sseRetryTimer: null,
  controlSelection: {},
  sshTests: {},
  // Workbench UI state
  navView: "all", // all | control | client
  navStatus: "all", // all | update | error | healthy
  hostQuery: "",
  selectedClients: new Set(),
  selectedNodeId: null,
  inspectorTab: "overview", // overview | backups | jobs
  sidebarCollapsed: readPref("nbtool.sidebarCollapsed", "0") === "1",
  dockOpen: false,
  dockMax: false,
  dockHeight: Number(readPref("nbtool.dockHeight", "260")) || 260,
  // Dialogs
  editingNodeId: null,
  rollbackNodeId: null,
  clientVerNodeId: null,
  formSyncAria: null,
};

const $ = (sel, root = document) => root.querySelector(sel);

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k === "dataset") Object.assign(node.dataset, v);
    else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
    else if (v === true) node.setAttribute(k, "");
    else node.setAttribute(k, String(v));
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function svgIcon(name, className = "") {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  if (className) svg.setAttribute("class", className);

  const add = (tag, attrs) => {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    svg.append(node);
  };

  if (name === "check") {
    add("path", { d: "M3.2 8.4l3 3 6.6-6.8", fill: "none", stroke: "currentColor", "stroke-width": "1.7", "stroke-linecap": "round", "stroke-linejoin": "round" });
  } else if (name === "alert") {
    add("circle", { cx: "8", cy: "8", r: "6.5", fill: "none", stroke: "currentColor", "stroke-width": "1.5" });
    add("path", { d: "M8 4.8v3.7M8 11.2h.01", fill: "none", stroke: "currentColor", "stroke-width": "1.6", "stroke-linecap": "round" });
  } else if (name === "warn") {
    add("path", { d: "M8 2.2L14.2 13H1.8L8 2.2Z", fill: "none", stroke: "currentColor", "stroke-width": "1.45", "stroke-linejoin": "round" });
    add("path", { d: "M8 6.2v3.3M8 11.4h.01", fill: "none", stroke: "currentColor", "stroke-width": "1.55", "stroke-linecap": "round" });
  } else if (name === "sync") {
    add("path", { d: "M13.2 8a5.2 5.2 0 1 1-1.6-3.7M13.2 2.8v3h-3", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round", "stroke-linejoin": "round" });
  } else if (name === "more") {
    add("circle", { cx: "3.5", cy: "8", r: "1.25", fill: "currentColor" });
    add("circle", { cx: "8", cy: "8", r: "1.25", fill: "currentColor" });
    add("circle", { cx: "12.5", cy: "8", r: "1.25", fill: "currentColor" });
  } else if (name === "close") {
    add("path", { d: "M4 4l8 8M12 4l-8 8", fill: "none", stroke: "currentColor", "stroke-width": "1.6", "stroke-linecap": "round" });
  }
  return svg;
}

function toast(message, isError = false) {
  const root = $("#toast-root");
  let timer;
  const dismiss = () => {
    clearTimeout(timer);
    item.remove();
  };
  const item = el("div", { class: `toast ${isError ? "toast-error" : "toast-ok"}`, role: isError ? "alert" : "status" }, [
    svgIcon(isError ? "alert" : "check", "toast-icon"),
    el("span", { class: "toast-text", text: message }),
    el("button", { type: "button", class: "toast-close", "aria-label": "关闭提示", onclick: dismiss }, svgIcon("close")),
  ]);
  const startTimer = () => {
    clearTimeout(timer);
    timer = setTimeout(dismiss, isError ? 6000 : 3600);
  };
  item.addEventListener("pointerenter", () => clearTimeout(timer));
  item.addEventListener("pointerleave", startTimer);
  item.addEventListener("focusin", () => clearTimeout(timer));
  item.addEventListener("focusout", startTimer);
  root.append(item);
  startTimer();
}

async function setButtonBusy(btn, busyText, fn) {
  if (!btn || btn.disabled) return;
  const prevNodes = [...btn.childNodes];
  const prevAriaBusy = btn.getAttribute("aria-busy");
  btn.disabled = true;
  btn.setAttribute("aria-busy", "true");
  btn.textContent = busyText;
  try {
    return await fn();
  } finally {
    btn.disabled = false;
    if (prevAriaBusy === null) btn.removeAttribute("aria-busy");
    else btn.setAttribute("aria-busy", prevAriaBusy);
    btn.replaceChildren(...prevNodes);
  }
}

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

function formatTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function formatDuration(startIso, endIso) {
  if (!startIso || !endIso) return "";
  const start = new Date(startIso).getTime();
  const end = new Date(endIso).getTime();
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return "";
  const sec = Math.max(0, Math.round((end - start) / 1000));
  if (sec < 60) return `耗时 ${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem ? `耗时 ${min}m ${rem}s` : `耗时 ${min}m`;
}

function normVer(v) {
  return (v || "").trim().replace(/^v/, "");
}

function fmtVer(v) {
  const n = normVer(v);
  return n ? `v${n}` : "—";
}

function shortDigest(d) {
  if (!d) return "";
  const clean = d.startsWith("sha256:") ? d.slice(7) : d;
  return clean.slice(0, 12);
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function getControlSelection(node) {
  if (!state.controlSelection[node.id]) {
    state.controlSelection[node.id] = {
      services: new Set(node.control_center?.services || ALL_CONTROL_SERVICES),
      allowSkew: false,
      force: false,
    };
  }
  return state.controlSelection[node.id];
}

function statusBadge(text, kind = "neutral") {
  return el("span", { class: `status-badge status-${kind}`, text });
}

function metaChip(text) {
  return el("span", { class: "meta-chip", text });
}

async function copyText(text, okMsg = "已复制") {
  try {
    await navigator.clipboard.writeText(text);
    toast(okMsg);
  } catch {
    toast("复制失败，请手动选中文本复制", true);
  }
}

function scrollToIfNarrow(target) {
  if (!target || window.innerWidth >= 1024) return;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  target.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
}

async function api(path, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (opts.body !== undefined && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }
  const resp = await fetch(path, {
    ...opts,
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    credentials: "same-origin",
  });
  if (resp.status === 401 && path !== "/api/auth/login") {
    showLogin();
    throw new Error("登录已过期，请重新登录");
  }
  const contentType = resp.headers.get("content-type") || "";
  const data = contentType.includes("application/json") ? await resp.json() : null;
  if (!resp.ok) {
    const msg = (data && (data.detail || data.error)) || `请求失败（HTTP ${resp.status}）`;
    throw new Error(typeof msg === "string" ? msg : JSON.stringify(msg));
  }
  return data;
}

// ---------- Dialogs & Popovers ----------
function initDialogs() {
  if (!("closedBy" in HTMLDialogElement.prototype)) {
    const outside = (e, dialog) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
      let pressedOutside = false;
      dialog.addEventListener("pointerdown", (e) => {
        pressedOutside = outside(e, dialog);
      });
      dialog.addEventListener("pointerup", (e) => {
        if (pressedOutside && outside(e, dialog)) dialog.close();
      });
    }
  }
  document.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-close-dialog]");
    if (!btn) return;
    const dlg = document.getElementById(btn.dataset.closeDialog);
    if (dlg) dlg.close();
  });
}

function confirmModal({ title, message, okLabel = "确认", danger = false }) {
  return new Promise((resolve) => {
    const dialog = $("#confirm-dialog");
    $("#confirm-title").textContent = title;
    $("#confirm-message").textContent = message;
    const okBtn = $("#confirm-ok-btn");
    okBtn.textContent = okLabel;
    okBtn.className = danger ? "btn btn-danger" : "btn btn-primary";
    dialog.returnValue = "";
    const onClose = () => {
      const chosen = dialog.returnValue;
      dialog.returnValue = "";
      resolve(chosen === "ok");
    };
    dialog.addEventListener("close", onClose, { once: true });
    dialog.showModal();
  });
}

function closeAllPopovers() {
  document.querySelectorAll("[popover].action-popover").forEach((pop) => {
    try {
      if (pop.matches(":popover-open")) pop.hidePopover();
    } catch {
      pop.hidden = true;
    }
  });
}

function positionPopover(pop, trigger) {
  if (!trigger) return;
  const tr = trigger.getBoundingClientRect();
  const pr = pop.getBoundingClientRect();
  const pad = 8;
  let left = tr.right - pr.width;
  if (left < pad) left = tr.left;
  if (left + pr.width > window.innerWidth - pad) left = Math.max(pad, window.innerWidth - pr.width - pad);
  let top = tr.bottom + 4;
  if (top + pr.height > window.innerHeight - pad && tr.top - pr.height - 4 >= pad) {
    top = tr.top - pr.height - 4;
  }
  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;
}

function makeActionMenu(id, label, items) {
  const trigger = el(
    "button",
    {
      type: "button",
      class: "btn btn-sm btn-ghost btn-icon-only",
      popovertarget: id,
      "aria-expanded": "false",
      "aria-label": label,
      title: label,
    },
    svgIcon("more")
  );
  const pop = el("div", { id, popover: "auto", class: "action-popover" });
  const list = el("div", { class: "popover-list" });
  for (const item of items) {
    if (!item) continue;
    if (item === "sep") {
      list.append(el("hr", { class: "popover-sep", "aria-hidden": "true" }));
      continue;
    }
    list.append(
      el("button", {
        type: "button",
        class: `popover-item${item.danger ? " is-danger" : ""}`,
        text: item.label,
        onclick: async () => {
          try {
            pop.hidePopover();
          } catch {
            // ignore
          }
          await item.onclick(trigger);
        },
      })
    );
  }
  pop.append(list);
  pop.addEventListener("toggle", (ev) => {
    const isOpen = ev.newState === "open";
    trigger.setAttribute("aria-expanded", isOpen ? "true" : "false");
    if (isOpen) positionPopover(pop, trigger);
  });
  return el("span", { class: "menu-anchor" }, [trigger, pop]);
}

// ---------- Form Validation & ARIA ----------
function initFormValidation() {
  const linkError = (input, shown) => {
    const errorId = input.dataset.error;
    if (!errorId) return;
    const ids = (input.getAttribute("aria-describedby") || "")
      .split(/\s+/)
      .filter((id) => id && id !== errorId);
    if (shown) ids.push(errorId);
    if (ids.length) input.setAttribute("aria-describedby", ids.join(" "));
    else input.removeAttribute("aria-describedby");
  };

  const announcer = el("div", { class: "visually-hidden", "aria-live": "polite" });
  document.body.append(announcer);
  let announceTimer;
  let announcedField;
  const flagged = new WeakSet();
  const announced = new WeakSet();

  const spokenText = (node) => {
    const copy = node.cloneNode(true);
    copy.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
    copy.querySelectorAll('[role="img"][aria-label]').forEach((n) => {
      n.replaceWith(`${n.getAttribute("aria-label")}: `);
    });
    return copy.textContent.replace(/\s+/g, " ").trim();
  };

  const announceError = (input) => {
    const error = document.getElementById(input.dataset.error);
    if (!error) return;
    const label = input.labels?.[0] ? `${spokenText(input.labels[0])}: ` : "";
    clearTimeout(announceTimer);
    announcer.textContent = "";
    announcedField = input;
    announceTimer = setTimeout(() => {
      announcer.textContent = label + spokenText(error);
    }, 500);
  };

  const supportsUserInvalid = CSS.supports("selector(:user-invalid)");
  const dirty = new WeakMap();

  const isFieldInvalid = (input) => {
    if (supportsUserInvalid && !input.classList.contains("user-invalid-fallback")) {
      return input.matches(":user-invalid");
    }
    return input.classList.contains("user-invalid-fallback");
  };

  const syncAria = (input, allowAnnounce = false) => {
    if (!input.matches?.("input, select, textarea")) return;
    const invalid = isFieldInvalid(input);
    if (invalid) {
      if (allowAnnounce && !announced.has(input)) {
        announceError(input);
        announced.add(input);
      }
      input.setAttribute("aria-invalid", "true");
      linkError(input, true);
      flagged.add(input);
    } else if (flagged.has(input) || input.getAttribute("aria-invalid") !== "true") {
      input.setAttribute("aria-invalid", "false");
      linkError(input, false);
      flagged.delete(input);
      announced.delete(input);
      if (announcedField === input) {
        clearTimeout(announceTimer);
        announcer.textContent = "";
      }
    }
  };

  state.formSyncAria = syncAria;

  const updateFallback = (input, eventType) => {
    if (!input.checkValidity) return;
    if (supportsUserInvalid && eventType !== "force") return;
    const st = dirty.get(input) || { interacted: false, blurred: false };
    if (eventType === "invalid" || eventType === "force") {
      st.interacted = true;
      st.blurred = true;
    } else if (eventType === "blur") {
      st.blurred = true;
    } else if (eventType === "input" || eventType === "change") {
      st.interacted = true;
    }
    dirty.set(input, st);
    if ((st.interacted && st.blurred) || eventType === "invalid" || eventType === "force") {
      input.classList.toggle("user-invalid-fallback", !input.validity.valid);
    }
  };

  document.querySelectorAll("input, select, textarea").forEach((i) => syncAria(i));
  document.addEventListener("blur", (e) => { updateFallback(e.target, "blur"); syncAria(e.target, true); }, true);
  document.addEventListener("input", (e) => {
    if (e.target.classList?.contains("user-invalid-fallback") && e.target.validity?.valid) {
      e.target.classList.remove("user-invalid-fallback");
    }
    updateFallback(e.target, "input");
    if (e.target.hasAttribute("aria-invalid")) syncAria(e.target);
  });
  document.addEventListener("change", (e) => {
    if (e.target.classList?.contains("user-invalid-fallback") && e.target.validity?.valid) {
      e.target.classList.remove("user-invalid-fallback");
    }
    updateFallback(e.target, "change");
    syncAria(e.target, true);
  }, true);
  document.addEventListener("invalid", (e) => { updateFallback(e.target, "invalid"); announced.add(e.target); syncAria(e.target); }, true);
  document.addEventListener("reset", (e) => {
    setTimeout(() => {
      for (const c of e.target.elements || []) {
        dirty.delete(c);
        c.classList?.remove("user-invalid-fallback");
        syncAria(c);
      }
    });
  }, true);
}

function validateForm(form) {
  let firstInvalid = null;
  for (const field of form.elements) {
    if (!field.matches?.("input, select, textarea") || field.disabled) continue;
    if (!field.checkValidity()) {
      field.classList.add("user-invalid-fallback");
      state.formSyncAria?.(field, false);
      if (!firstInvalid) firstInvalid = field;
    } else {
      field.classList.remove("user-invalid-fallback");
      state.formSyncAria?.(field, false);
    }
  }
  if (firstInvalid) {
    firstInvalid.focus();
    return false;
  }
  return true;
}

// ---------- Streams & Auth Views ----------
function stopJobSse() {
  clearTimeout(state.sseRetryTimer);
  state.sseRetryTimer = null;
  if (state.sse) {
    state.sse.close();
    state.sse = null;
  }
}

function stopProbeSse() {
  if (state.probeSse) {
    state.probeSse.close();
    state.probeSse = null;
  }
  state.probingNodes.clear();
  state.probeProgress = { active: false, done: 0, total: 0 };
  updateProbeProgressPill();
}

function updateProbeProgressPill() {
  const pill = $("#probe-progress");
  const txt = $("#probe-progress-text");
  if (!state.probeProgress.active) {
    pill.hidden = true;
    return;
  }
  pill.hidden = false;
  txt.textContent = `探测中 ${state.probeProgress.done}/${state.probeProgress.total}`;
}

function showLogin() {
  stopJobSse();
  stopProbeSse();
  closeAllPopovers();
  $("#app-view").hidden = true;
  $("#login-view").hidden = false;
  $("#login-password").focus();
}

function showApp() {
  $("#login-view").hidden = true;
  $("#app-view").hidden = false;
  $("#btn-logout").hidden = !state.authEnabled;
  syncSidebarUI();
  syncDockUI();
}

// ---------- Workbench Layout Helpers ----------
function syncSidebarUI() {
  const wb = $("#main-content");
  wb.classList.toggle("sidebar-collapsed", state.sidebarCollapsed);
  $("#btn-toggle-sidebar").setAttribute("aria-expanded", state.sidebarCollapsed ? "false" : "true");
}

function syncDockUI() {
  const dock = $("#terminal-dock");
  dock.dataset.open = state.dockOpen ? "true" : "false";
  dock.dataset.max = state.dockMax ? "true" : "false";
  dock.style.setProperty("--dock-height", `${Math.max(150, Math.min(540, state.dockHeight))}px`);
  $("#btn-toggle-dock").setAttribute("aria-expanded", state.dockOpen ? "true" : "false");
  $("#btn-dock-max").textContent = state.dockMax ? "还原" : "放大";
}

function setDockOpen(open, { max = null } = {}) {
  state.dockOpen = Boolean(open);
  if (max !== null) state.dockMax = Boolean(max);
  if (!state.dockOpen) state.dockMax = false;
  syncDockUI();
}

function setInspectorTab(tabName) {
  state.inspectorTab = tabName;
  document.querySelectorAll("[data-ins-tab]").forEach((btn) => {
    const active = btn.dataset.insTab === tabName;
    btn.setAttribute("aria-selected", active ? "true" : "false");
    btn.setAttribute("tabindex", active ? "0" : "-1");
  });
  $("#panel-overview").hidden = tabName !== "overview";
  $("#panel-backups").hidden = tabName !== "backups";
  $("#panel-jobs").hidden = tabName !== "jobs";
}

// ---------- Data Loading: Cached Instant Boot + SSE Streaming Probe ----------
async function loadAll(refreshUpstream = false) {
  stopProbeSse();
  try {
    const [nodesRes, keysRes, jobsRes, cachedRes] = await Promise.all([
      api("/api/nodes"),
      api("/api/keys"),
      api("/api/jobs?limit=30"),
      api("/api/probe/cached").catch(() => ({ probes: {} })),
    ]);

    state.nodes = nodesRes.nodes || [];
    state.keys = keysRes.keys || [];
    state.jobs = jobsRes.jobs || [];
    state.probes = { ...(cachedRes?.probes || {}) };

    const validIds = new Set(state.nodes.map((n) => n.id));
    for (const id of [...state.selectedClients]) {
      if (!validIds.has(id)) state.selectedClients.delete(id);
    }
    for (const id of Object.keys(state.controlSelection)) {
      if (!validIds.has(id)) delete state.controlSelection[id];
    }
    if (!state.selectedNodeId || !validIds.has(state.selectedNodeId)) {
      state.selectedNodeId = state.nodes[0]?.id || null;
    }

    // Immediate paint from disk cache before live SSH probes complete
    renderAll();

    const running = state.jobs.find((j) => j.status === "running");
    if (running) {
      setDockOpen(true);
      if (state.activeJobId !== running.id) openJobStream(running.id);
    } else if (!state.activeJobId && state.jobs.length > 0) {
      openJobStream(state.jobs[0].id, { autoOpenDock: false });
    }

    // Fetch upstream snapshot and start per-node streaming probe concurrently
    const upPromise = api(`/api/upstream?refresh=${refreshUpstream ? 1 : 0}`)
      .then((snap) => {
        state.upstream = snap;
        renderAll();
      })
      .catch((err) => {
        toast(`查询官方版本失败: ${err.message}`, true);
      });

    if (state.nodes.length > 0) {
      startProbeStream();
    }
    await upPromise;
  } catch (err) {
    if (err.message !== "登录已过期，请重新登录") {
      toast(err.message, true);
    }
  }
}

function startProbeStream() {
  stopProbeSse();
  if (!state.nodes.length) return;

  let receivedAny = false;
  state.probingNodes = new Set(state.nodes.map((n) => n.id));
  state.probeProgress = { active: true, done: 0, total: state.nodes.length };
  updateProbeProgressPill();
  renderAll();

  const es = new EventSource("/api/probe/stream");
  state.probeSse = es;

  es.onmessage = (ev) => {
    let payload;
    try {
      payload = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (payload.type === "start") {
      state.probeProgress = { active: true, done: 0, total: payload.total || state.nodes.length };
      updateProbeProgressPill();
    } else if (payload.type === "probe") {
      receivedAny = true;
      state.probes[payload.node_id] = payload.probe;
      state.probingNodes.delete(payload.node_id);
      state.probeProgress = {
        active: true,
        done: payload.done ?? state.probeProgress.done + 1,
        total: payload.total ?? state.probeProgress.total,
      };
      updateProbeProgressPill();
      renderAll();
    } else if (payload.type === "done") {
      stopProbeSse();
      renderAll();
    }
  };

  es.onerror = async () => {
    if (state.probeSse !== es) return;
    stopProbeSse();
    if (!receivedAny) {
      // Fallback to batch probe if streaming endpoint is unavailable (e.g. old proxy)
      try {
        const res = await api("/api/probe");
        state.probes = res.probes || {};
      } catch (err) {
        toast(`探测节点状态失败: ${err.message}`, true);
      }
    }
    renderAll();
  };
}

async function probeSingle(nodeId, triggerBtn = null) {
  const run = async () => {
    state.probingNodes.add(nodeId);
    renderAll();
    try {
      const res = await api(`/api/nodes/${encodeURIComponent(nodeId)}/probe`, { method: "POST" });
      state.probes[nodeId] = res;
      toast(res.error ? `探测完成（有异常）: ${res.error}` : `节点 ${nodeId} 探测完成`, Boolean(res.error));
    } catch (err) {
      toast(err.message, true);
    } finally {
      state.probingNodes.delete(nodeId);
      renderAll();
    }
  };
  if (triggerBtn) return setButtonBusy(triggerBtn, "探测中…", run);
  return run();
}

async function testSingle(nodeId, triggerBtn = null) {
  const run = async () => {
    try {
      const res = await api(`/api/nodes/${encodeURIComponent(nodeId)}/test`, { method: "POST" });
      if (!res.ok) {
        state.sshTests[nodeId] = {
          ok: false,
          summary: "SSH 连通性测试失败",
          details: res.error || "未知错误",
          testedAt: new Date().toISOString(),
        };
        toast(`SSH 测试失败: ${res.error}`, true);
      } else {
        const missing = Object.entries(res.deps || {})
          .filter(([, ok]) => !ok)
          .map(([k]) => k);
        const sudoText = res.sudo_ok === "na" ? "root" : res.sudo_ok === "1" ? "sudo 可用" : "sudo 不可用";
        const details = `用户 ${res.user} · 架构 ${res.arch} · ${sudoText}` + (missing.length ? ` · 缺少命令: ${missing.join(", ")}` : " · 依赖完整");
        state.sshTests[nodeId] = {
          ok: missing.length === 0 && res.sudo_ok !== "0",
          summary: "SSH 连通正常",
          details,
          testedAt: new Date().toISOString(),
        };
        toast(`SSH 连通正常（${res.user}, ${res.arch}）`);
      }
      renderAll();
    } catch (err) {
      state.sshTests[nodeId] = {
        ok: false,
        summary: "SSH 测试请求失败",
        details: err.message,
        testedAt: new Date().toISOString(),
      };
      renderAll();
      toast(err.message, true);
    }
  };
  if (triggerBtn) return setButtonBusy(triggerBtn, "测试中…", run);
  return run();
}

async function deleteNodeFlow(node) {
  const hasControl = node.roles.includes("control_center");
  const hasClient = node.roles.includes("client");
  const isDual = hasControl && hasClient;
  const roleLabel = isDual ? "控制中心 + 客户端" : hasControl ? "控制中心" : "客户端";
  const message = isDual
    ? `节点「${node.name}」（${node.id}）同时承担【控制中心】与【客户端】双角色。\n\n继续删除将一并移除这两个角色的配置（不会停止目标机上的 NetBird）。如仅需移除其中一个角色，请点击「取消」后在「编辑」中取消勾选对应角色。`
    : `确定从更新台移除【${roleLabel}】节点「${node.name}」（${node.id}）吗？\n\n这不会停止或卸载目标机上的 NetBird。`;

  const ok = await confirmModal({
    title: isDual ? "删除双角色节点" : "删除节点",
    message,
    okLabel: isDual ? "确认删除全部角色" : "确认删除",
    danger: true,
  });
  if (!ok) return false;
  try {
    await api(`/api/nodes/${encodeURIComponent(node.id)}`, { method: "DELETE" });
    delete state.probes[node.id];
    delete state.controlSelection[node.id];
    delete state.sshTests[node.id];
    state.selectedClients.delete(node.id);
    if (state.selectedNodeId === node.id) state.selectedNodeId = null;
    toast(`已移除节点 ${node.name}`);
    await loadAll(false);
    return true;
  } catch (err) {
    toast(err.message, true);
    return false;
  }
}

// ---------- Host State Analysis ----------
function analyzeHost(node) {
  const wrap = state.probes[node.id];
  const isProbing = state.probingNodes.has(node.id);
  const hasControl = node.roles.includes("control_center");
  const hasClient = node.roles.includes("client");

  let controlUpdates = 0;
  let controlErrors = 0;
  let controlRunning = 0;
  let controlTotal = 0;
  if (hasControl) {
    const p = wrap?.control_center;
    const svcs = node.control_center?.services || ALL_CONTROL_SERVICES;
    for (const svc of svcs) {
      controlTotal++;
      const cur = p?.services?.[svc];
      if (cur?.container_state === "running") controlRunning++;
      else if (cur && cur.container_state && cur.container_state !== "running") controlErrors++;
      const img = state.upstream?.images?.[svc];
      if (
        node.control_center?.image_mode === "controller_push" &&
        img?.config_digest &&
        cur?.image_id &&
        cur.image_id !== img.config_digest
      ) {
        controlUpdates++;
      }
    }
  }

  let clientUpdate = false;
  let clientError = false;
  let clientOnline = false;
  let clientLatest = "";
  let clientCur = "";
  if (hasClient) {
    const p = wrap?.client;
    clientLatest = state.upstream?.apt?.[p?.arch]?.latest || state.upstream?.releases?.netbird?.version || "";
    clientCur = p?.cli_version || "";
    if (p?.service_active === "active") clientOnline = true;
    else if (p && p.service_active !== "active") clientError = true;
    if ((clientCur && clientLatest && normVer(clientCur) !== normVer(clientLatest)) || p?.version_mismatch) {
      clientUpdate = true;
    }
  }

  const probeErr = wrap?.error || "";
  const hasError = Boolean(probeErr || controlErrors > 0 || clientError);
  const hasUpdate = controlUpdates > 0 || clientUpdate;
  const hasData = Boolean(wrap && (wrap.control_center || wrap.client));

  let overallKind = "neutral";
  let overallLabel = isProbing ? "探测中" : "待探测";
  if (hasError) {
    overallKind = "danger";
    overallLabel = probeErr ? "探测失败" : "运行异常";
  } else if (hasUpdate) {
    overallKind = "warn";
    overallLabel = controlUpdates > 0 && clientUpdate ? `可更新 ${controlUpdates + 1}` : "可更新";
  } else if (hasData) {
    overallKind = "ok";
    overallLabel = "已最新";
  } else if (isProbing) {
    overallKind = "info";
    overallLabel = "探测中";
  }

  return {
    node,
    wrap,
    isProbing,
    hasControl,
    hasClient,
    controlRunning,
    controlTotal,
    controlUpdates,
    controlErrors,
    clientOnline,
    clientUpdate,
    clientError,
    clientLatest,
    clientCur,
    probeErr,
    hasError,
    hasUpdate,
    hasData,
    overallKind,
    overallLabel,
  };
}

function analyzeFleet() {
  const hostInfos = state.nodes.map(analyzeHost);
  const controlNodes = hostInfos.filter((h) => h.hasControl);
  const clientNodes = hostInfos.filter((h) => h.hasClient);
  const errorHosts = hostInfos.filter((h) => h.hasError);
  const updateHosts = hostInfos.filter((h) => h.hasUpdate);
  const healthyHosts = hostInfos.filter((h) => !h.hasError && !h.hasUpdate && h.hasData);

  const controlUpdates = controlNodes.reduce((sum, h) => sum + h.controlUpdates, 0);
  const clientUpdates = clientNodes.reduce((sum, h) => sum + (h.clientUpdate ? 1 : 0), 0);
  const runningJob = state.jobs.find((j) => j.status === "running") || null;

  return {
    hostInfos,
    controlNodes,
    clientNodes,
    errorHosts,
    updateHosts,
    healthyHosts,
    controlUpdates,
    clientUpdates,
    totalUpdates: controlUpdates + clientUpdates,
    runningJob,
  };
}

function getFilteredHosts(hostInfos) {
  const q = state.hostQuery.trim().toLowerCase();
  return hostInfos.filter((h) => {
    if (state.navView === "control" && !h.hasControl) return false;
    if (state.navView === "client" && !h.hasClient) return false;
    if (state.navStatus === "update" && !h.hasUpdate) return false;
    if (state.navStatus === "error" && !h.hasError) return false;
    if (state.navStatus === "healthy" && (h.hasError || h.hasUpdate || !h.hasData)) return false;
    if (q) {
      const hay = `${h.node.name} ${h.node.id} ${h.node.ssh.host} ${h.node.note || ""} ${h.wrap?.client?.netbird_ip || ""} ${h.wrap?.client?.fqdn || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

// ---------- Render All ----------
function renderAll() {
  renderUpstream();
  const fleet = analyzeFleet();
  const filtered = getFilteredHosts(fleet.hostInfos);
  renderSidebar(fleet);
  renderHostList(fleet, filtered);
  renderInspector(fleet);
  renderJobs();
  renderTopbarCta(fleet);
}

function renderUpstream() {
  const up = state.upstream;
  const nb = up?.releases?.netbird;
  const db = up?.releases?.dashboard;
  $("#rel-netbird-ver").textContent = nb?.version ? fmtVer(nb.version) : nb?.error ? "查询失败" : "—";
  if (nb?.url) $("#rel-netbird").href = nb.url;
  $("#rel-dashboard-ver").textContent = db?.version ? fmtVer(db.version) : db?.error ? "查询失败" : "—";
  if (db?.url) $("#rel-dashboard").href = db.url;
  $("#upstream-time").textContent = up?.checked_at ? `源更新于 ${formatTime(up.checked_at)}` : "";
}

function renderTopbarCta(fleet) {
  const cta = $("#btn-upgrade-all");
  const hasNodes = fleet.hostInfos.length > 0;
  cta.disabled = !hasNodes || Boolean(fleet.runningJob);
  if (fleet.runningJob) {
    cta.className = "btn btn-sm btn-secondary-neutral";
    cta.textContent = "编排执行中…";
  } else if (fleet.totalUpdates > 0) {
    cta.className = "btn btn-sm btn-primary";
    cta.textContent = `一键编排 (${fleet.totalUpdates})`;
  } else {
    cta.className = "btn btn-sm btn-secondary-neutral";
    cta.textContent = "一键编排升级";
  }
}

function renderSidebar(fleet) {
  const box = $("#fleet-status-box");
  const icon = $("#fleet-icon");
  const headline = $("#fleet-headline");
  const detail = $("#fleet-detail");
  const jump = $("#fleet-jump-btn");
  jump.hidden = true;
  jump.onclick = null;

  if (fleet.runningJob) {
    box.dataset.state = "running";
    icon.replaceChildren(svgIcon("sync"));
    headline.textContent = "任务执行中";
    detail.textContent = fleet.runningJob.title;
    jump.textContent = "查看实时日志";
    jump.hidden = false;
    jump.onclick = () => setDockOpen(true);
  } else if (fleet.errorHosts.length > 0) {
    box.dataset.state = "error";
    icon.replaceChildren(svgIcon("alert"));
    headline.textContent = `${fleet.errorHosts.length} 台主机异常`;
    detail.textContent = fleet.totalUpdates > 0
      ? `另有 ${fleet.controlUpdates} 项控制中心 · ${fleet.clientUpdates} 台客户端待更新`
      : "点击查看异常主机并就地排障";
    jump.textContent = "筛选异常主机";
    jump.hidden = false;
    jump.onclick = () => {
      state.navView = "all";
      state.navStatus = "error";
      state.selectedNodeId = fleet.errorHosts[0].node.id;
      renderAll();
    };
  } else if (fleet.totalUpdates > 0) {
    box.dataset.state = "updates";
    icon.replaceChildren(svgIcon("warn"));
    headline.textContent = `${fleet.totalUpdates} 项可更新`;
    detail.textContent = `步骤 1 控制中心 (${fleet.controlUpdates}) → 步骤 2 客户端 (${fleet.clientUpdates})`;
    jump.textContent = "筛选待更新";
    jump.hidden = false;
    jump.onclick = () => {
      state.navView = "all";
      state.navStatus = "update";
      state.selectedNodeId = fleet.updateHosts[0].node.id;
      renderAll();
    };
  } else if (state.probeProgress.active && fleet.healthyHosts.length === 0) {
    box.dataset.state = "probing";
    icon.replaceChildren(svgIcon("sync"));
    headline.textContent = "正在流式探测…";
    detail.textContent = `已完成 ${state.probeProgress.done}/${state.probeProgress.total} 台主机`;
  } else if (fleet.hostInfos.length === 0) {
    box.dataset.state = "healthy";
    icon.replaceChildren(svgIcon("check"));
    headline.textContent = "尚未接入节点";
    detail.textContent = "先在「SSH 密钥」生成公钥，再添加主机";
  } else {
    box.dataset.state = "healthy";
    icon.replaceChildren(svgIcon("check"));
    headline.textContent = "全网状态健康";
    detail.textContent = "全部已探测节点均为最新版本";
  }

  // Nav counts
  $("#nav-cnt-all").textContent = String(fleet.hostInfos.length);
  $("#nav-cnt-control").textContent = String(fleet.controlNodes.length);
  $("#nav-cnt-client").textContent = String(fleet.clientNodes.length);
  $("#nav-cnt-status-all").textContent = String(fleet.hostInfos.length);

  const updEl = $("#nav-cnt-update");
  updEl.textContent = String(fleet.updateHosts.length);
  updEl.className = `nav-count tabular${fleet.updateHosts.length > 0 ? " tone-warn" : ""}`;

  const errEl = $("#nav-cnt-error");
  errEl.textContent = String(fleet.errorHosts.length);
  errEl.className = `nav-count tabular${fleet.errorHosts.length > 0 ? " tone-danger" : ""}`;

  $("#nav-cnt-healthy").textContent = String(fleet.healthyHosts.length);

  // Sync mobile filter counts too
  $("#mob-cnt-all").textContent = String(fleet.hostInfos.length);
  $("#mob-cnt-update").textContent = String(fleet.updateHosts.length);
  $("#mob-cnt-error").textContent = String(fleet.errorHosts.length);

  document.querySelectorAll("[data-nav-view]").forEach((btn) => {
    const active = btn.dataset.navView === state.navView;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });
  document.querySelectorAll("[data-nav-status]").forEach((btn) => {
    const active = btn.dataset.navStatus === state.navStatus;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });
  document.querySelectorAll("[data-mob-filter]").forEach((btn) => {
    const mode = btn.dataset.mobFilter;
    const active =
      (mode === "all" && state.navView === "all" && state.navStatus === "all") ||
      (mode === "control" && state.navView === "control") ||
      (mode === state.navStatus && state.navView === "all");
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });

  // Compact recent jobs list
  const sJobs = $("#sidebar-jobs");
  sJobs.replaceChildren();
  if (!state.jobs.length) {
    sJobs.append(el("li", { class: "muted small sidebar-empty", text: "暂无任务" }));
    return;
  }
  for (const job of state.jobs.slice(0, 4)) {
    const dotClass = job.status === "success" ? "dot-ok" : job.status === "failed" ? "dot-danger" : "dot-info";
    sJobs.append(
      el("li", {}, el("button", {
        type: "button",
        class: "sidebar-job-btn",
        title: job.title,
        onclick: () => openJobStream(job.id, { autoOpenDock: true }),
      }, [
        el("span", { class: `mini-dot ${dotClass}`, "aria-hidden": "true" }),
        el("span", { class: "sidebar-job-title", text: job.title }),
      ]))
    );
  }
}

function renderHostList(fleet, filtered) {
  const list = $("#hosts-list");
  list.replaceChildren();

  const hasFilter = state.navView !== "all" || state.navStatus !== "all" || Boolean(state.hostQuery.trim());
  $("#active-filter-reset").hidden = !hasFilter;
  $("#list-count-text").textContent = hasFilter
    ? `${filtered.length} / ${fleet.hostInfos.length} 台主机`
    : `${fleet.hostInfos.length} 台主机`;

  // Bulk select checkbox state (targets visible client nodes)
  const visibleClients = filtered.filter((h) => h.hasClient);
  const selAll = $("#hosts-select-all");
  const selectedVisible = visibleClients.filter((h) => state.selectedClients.has(h.node.id)).length;
  selAll.checked = visibleClients.length > 0 && selectedVisible === visibleClients.length;
  selAll.indeterminate = selectedVisible > 0 && selectedVisible < visibleClients.length;
  selAll.disabled = visibleClients.length === 0;

  const bulkCount = state.selectedClients.size;
  $("#bulk-bar").hidden = bulkCount === 0;
  $("#list-footer-default").hidden = bulkCount > 0;
  if (bulkCount > 0) {
    $("#bulk-count-text").textContent = `已选 ${bulkCount} 台客户端`;
    $("#btn-upgrade-selected").textContent = `批量升级 (${bulkCount})`;
  }

  if (fleet.hostInfos.length === 0) {
    list.append(el("div", { class: "pane-empty muted small", text: "暂无纳管主机，点击右上角「添加节点」接入。" }));
    return;
  }

  if (filtered.length === 0) {
    list.append(
      el("div", { class: "pane-empty muted small" }, [
        el("span", { text: "没有匹配当前筛选条件的主机。" }),
        " ",
        el("button", { type: "button", class: "link-btn", text: "清除筛选", onclick: clearAllFilters }),
      ])
    );
    return;
  }

  for (const info of filtered) {
    const { node } = info;
    const isSelected = state.selectedNodeId === node.id;
    const dotClass = info.isProbing
      ? "dot-probing"
      : info.overallKind === "danger"
      ? "dot-danger"
      : info.overallKind === "warn"
      ? "dot-warn"
      : info.overallKind === "ok"
      ? "dot-ok"
      : "dot-neutral";

    const checkSlot = info.hasClient
      ? el("label", {
          class: "host-row-check",
          onclick: (e) => e.stopPropagation(),
        }, el("input", {
          type: "checkbox",
          checked: state.selectedClients.has(node.id),
          "aria-label": `选择客户端 ${node.name}`,
          onchange: (e) => {
            if (e.target.checked) state.selectedClients.add(node.id);
            else state.selectedClients.delete(node.id);
            renderHostList(fleet, filtered);
          },
        }))
      : el("span", { class: "host-row-check is-placeholder", "aria-hidden": "true" });

    let verSummary = "";
    if (info.hasClient && info.clientCur) {
      verSummary = info.clientUpdate && info.clientLatest
        ? `${fmtVer(info.clientCur)} → ${fmtVer(info.clientLatest)}`
        : fmtVer(info.clientCur);
    } else if (info.hasControl && info.controlTotal > 0) {
      verSummary = `容器 ${info.controlRunning}/${info.controlTotal}`;
    } else {
      verSummary = "—";
    }

    const row = el(
      "div",
      {
        class: `host-row${isSelected ? " is-selected" : ""}`,
        id: `host-row-${node.id}`,
        role: "option",
        "aria-selected": isSelected ? "true" : "false",
        onclick: () => {
          state.selectedNodeId = node.id;
          renderAll();
          scrollToIfNarrow($("#inspector-pane"));
        },
      },
      [
        checkSlot,
        el("div", { class: "host-row-main" }, [
          el("div", { class: "host-row-top" }, [
            el("div", { class: "host-name-group" }, [
              el("span", { class: `mini-dot ${dotClass}`, "aria-hidden": "true" }),
              el("span", { class: "host-name", text: node.name }),
              el("span", { class: "role-chip-row" }, [
                info.hasControl ? el("span", { class: "role-tag", text: "控", title: "控制中心" }) : null,
                info.hasClient ? el("span", { class: "role-tag", text: "客", title: "客户端" }) : null,
              ]),
            ]),
            el("span", { class: `host-status-text tone-${info.overallKind}`, text: info.overallLabel }),
          ]),
          el("div", { class: "host-row-mid" }, [
            el("span", { class: "host-addr mono", text: `${node.ssh.user}@${node.ssh.host}:${node.ssh.port}` }),
            el("span", { class: `host-ver${info.hasUpdate ? " tone-warn" : ""}`, text: verSummary }),
          ]),
          info.probeErr
            ? el("div", { class: "host-row-err", text: info.probeErr, title: info.probeErr })
            : null,
        ]),
      ]
    );
    list.append(row);
  }
}

function renderInspector(fleet) {
  const emptyEl = $("#inspector-empty");
  const contentEl = $("#inspector-content");
  const info = fleet.hostInfos.find((h) => h.node.id === state.selectedNodeId) || null;

  if (!info) {
    emptyEl.hidden = false;
    contentEl.hidden = true;
    $("#empty-add-node-btn").hidden = fleet.hostInfos.length > 0;
    $("#inspector-empty-text").textContent = fleet.hostInfos.length === 0
      ? "还没有纳管任何主机。先在「SSH 密钥」中创建公钥，再添加控制中心或客户端节点。"
      : "请在左侧列表选择一台主机查看运行状态与可执行操作。";
    return;
  }

  emptyEl.hidden = true;
  contentEl.hidden = false;

  const { node, wrap } = info;
  $("#ins-title").textContent = node.name;
  const roleChips = [];
  if (info.hasControl) roleChips.push(metaChip("控制中心"));
  if (info.hasClient) roleChips.push(metaChip("客户端"));
  $("#ins-roles").replaceChildren(...roleChips);
  $("#ins-status-badge").replaceChildren(statusBadge(info.overallLabel, info.overallKind));
  const probedText = wrap?.probed_at ? ` · 上次探测 ${formatTime(wrap.probed_at)}` : "";
  $("#ins-meta").textContent = `${node.id} · ${node.ssh.user}@${node.ssh.host}:${node.ssh.port}${probedText}`;
  const noteEl = $("#ins-note");
  noteEl.textContent = node.note || "";
  noteEl.hidden = !node.note;

  // Header actions
  const probeBtn = el("button", {
    type: "button",
    class: "btn btn-sm btn-secondary-neutral",
    text: info.isProbing ? "探测中…" : "探测",
    disabled: info.isProbing,
    onclick: () => probeSingle(node.id, probeBtn),
  });
  const sshBtn = el("button", {
    type: "button",
    class: "btn btn-sm btn-ghost",
    text: "测试 SSH",
    onclick: () => testSingle(node.id, sshBtn),
  });
  const editBtn = el("button", {
    type: "button",
    class: "btn btn-sm btn-ghost",
    text: "编辑",
    onclick: () => openNodeDialog(node),
  });
  const moreMenu = makeActionMenu(
    `ins-menu-${node.id}`,
    `更多主机操作：${node.name}`,
    [
      { label: "探测状态", onclick: () => probeSingle(node.id) },
      { label: "测试 SSH 连通性", onclick: () => testSingle(node.id) },
      { label: "编辑节点配置", onclick: () => openNodeDialog(node) },
      "sep",
      { label: "删除节点…", danger: true, onclick: () => deleteNodeFlow(node) },
    ]
  );
  $("#ins-actions").replaceChildren(probeBtn, sshBtn, editBtn, moreMenu);

  // Tab counts
  const backupsCount = wrap?.control_center?.backups?.length || 0;
  const nodeJobs = state.jobs.filter((j) => (j.node_ids || []).includes(node.id));
  $("#tab-backups-count").textContent = backupsCount ? String(backupsCount) : "";
  $("#tab-jobs-count").textContent = nodeJobs.length ? String(nodeJobs.length) : "";
  setInspectorTab(state.inspectorTab);

  // Diagnostic banners (probe error / SSH test)
  const diagSlot = $("#ins-diag-slot");
  diagSlot.replaceChildren();
  if (info.probeErr) {
    diagSlot.append(
      el("div", { class: "diag-box is-danger" }, [
        el("div", { class: "diag-text" }, [
          el("strong", { text: "探测失败原因" }),
          el("span", { class: "diag-detail", text: info.probeErr }),
        ]),
        el("div", { class: "diag-actions" }, [
          el("button", { type: "button", class: "btn btn-sm btn-secondary-neutral", text: "测试 SSH", onclick: (e) => testSingle(node.id, e.currentTarget) }),
          el("button", { type: "button", class: "btn btn-sm btn-ghost", text: "复制错误", onclick: () => copyText(info.probeErr, "已复制错误信息") }),
        ]),
      ])
    );
  }
  const sshTest = state.sshTests[node.id];
  if (sshTest) {
    diagSlot.append(
      el("div", { class: `diag-box ${sshTest.ok ? "is-ok" : "is-danger"}` }, [
        el("div", { class: "diag-text" }, [
          el("strong", { text: `${sshTest.summary}（${formatTime(sshTest.testedAt)}）` }),
          el("span", { class: "diag-detail", text: sshTest.details }),
        ]),
        el("div", { class: "diag-actions" }, [
          el("button", { type: "button", class: "btn btn-sm btn-ghost", text: "复制结果", onclick: () => copyText(`${sshTest.summary}: ${sshTest.details}`, "已复制诊断结果") }),
          el("button", { type: "button", class: "btn btn-sm btn-ghost", text: "关闭", onclick: () => { delete state.sshTests[node.id]; renderAll(); } }),
        ]),
      ])
    );
  }

  renderInspectorOverview(info);
  renderInspectorBackups(info);
  renderInspectorJobs(nodeJobs);
}

function renderInspectorOverview(info) {
  const panel = $("#panel-overview");
  panel.replaceChildren();
  const { node, wrap } = info;

  if (info.hasControl) {
    const cc = node.control_center || {};
    const probe = wrap?.control_center;
    const modeLabel = cc.image_mode === "registry_proxy"
      ? `Registry 反代 (${cc.registry_proxy})`
      : "官方镜像流式推送";
    const sel = getControlSelection(node);
    const matrix = el("div", { class: "svc-matrix" });

    for (const svc of ALL_CONTROL_SERVICES) {
      const cur = probe?.services?.[svc];
      const up = state.upstream?.images?.[svc];
      const curVer = fmtVer(cur?.container_version || cur?.image_version);
      const upVer = up?.version ? fmtVer(up.version) : up?.error ? "查询失败" : "—";
      const stateText = cur?.container_state || (info.isProbing ? "探测中" : "待探测");
      const isRunning = stateText === "running";
      const hasUpdate =
        cc.image_mode === "controller_push" &&
        Boolean(up?.config_digest && cur?.image_id && cur.image_id !== up.config_digest);
      const isUpToDate =
        cc.image_mode === "controller_push" &&
        Boolean(up?.config_digest && cur?.image_id && cur.image_id === up.config_digest && isRunning);

      const checkbox = el("input", {
        type: "checkbox",
        checked: sel.services.has(svc),
        value: svc,
        onchange: () => {
          if (checkbox.checked) sel.services.add(svc);
          else sel.services.delete(svc);
        },
      });

      let badge;
      if (!cur) badge = statusBadge(info.isProbing ? "探测中" : "待探测", info.isProbing ? "info" : "neutral");
      else if (!isRunning) badge = statusBadge(stateText, "danger");
      else if (hasUpdate) badge = statusBadge("可更新", "warn");
      else if (isUpToDate) badge = statusBadge("已最新", "ok");
      else badge = statusBadge("运行中", "info");

      let digestText = `容器: ${cur?.container_name || `netbird-${svc}`}`;
      if (up?.error) digestText = `查询错误: ${up.error}`;
      else if (up?.config_digest && cur?.image_id) {
        const upShort = shortDigest(up.config_digest);
        const curShort = shortDigest(cur.image_id);
        digestText = cur.image_id === up.config_digest
          ? `摘要一致 · ${upShort}`
          : `本地 ${curShort} → 官方 ${upShort}`;
      } else if (up?.config_digest) {
        digestText = `官方摘要: ${shortDigest(up.config_digest)}`;
      }

      matrix.append(
        el("div", { class: `svc-cell${!isRunning && cur ? " has-error" : hasUpdate ? " has-update" : ""}` }, [
          el("div", { class: "svc-top" }, [
            el("label", { class: "svc-check" }, [checkbox, el("span", { text: svc })]),
            badge,
          ]),
          el("div", { class: "svc-versions" }, [
            el("span", { class: "svc-cur", text: curVer }),
            el("span", { class: "svc-target", text: `最新 ${upVer}` }),
          ]),
          el("div", { class: "svc-meta mono", text: digestText, title: digestText }),
        ])
      );
    }

    const allowSkewCb = el("input", {
      type: "checkbox",
      checked: sel.allowSkew,
      onchange: () => {
        sel.allowSkew = allowSkewCb.checked;
        allowSkewLabel.classList.toggle("is-active", allowSkewCb.checked);
      },
    });
    const allowSkewLabel = el(
      "label",
      {
        class: `inline-check risk-check${sel.allowSkew ? " is-active" : ""}`,
        title: "仅在明确知晓风险时开启；跳过 management / signal / relay 版本一致性校验",
      },
      [allowSkewCb, el("span", { text: "允许核心组件版本差异" })]
    );

    const forceCb = el("input", {
      type: "checkbox",
      checked: sel.force,
      onchange: () => {
        sel.force = forceCb.checked;
        forceLabel.classList.toggle("is-active", forceCb.checked);
        upgradeBtn.className = info.controlUpdates > 0 || sel.force ? "btn btn-sm btn-primary" : "btn btn-sm btn-secondary-neutral";
      },
    });
    const forceLabel = el(
      "label",
      {
        class: `inline-check risk-check${sel.force ? " is-active" : ""}`,
        title: "即使镜像摘要相同，也会重新推送/拉取并重建容器且生成新备份",
      },
      [forceCb, el("span", { text: "强制重建" })]
    );

    const upgradeBtn = el("button", {
      type: "button",
      class: info.controlUpdates > 0 || sel.force ? "btn btn-sm btn-primary" : "btn btn-sm btn-secondary-neutral",
      text: "更新控制中心",
      onclick: async () => {
        const services = ALL_CONTROL_SERVICES.filter((svc) => sel.services.has(svc));
        if (!services.length) {
          toast("请至少勾选一个组件", true);
          return;
        }
        const notes = [];
        if (sel.force) notes.push("已勾选「强制重建」：即使镜像未变化，也会重新推送镜像、重建所选容器并生成新备份（可能造成数秒闪断）。");
        else notes.push("如无镜像变更将自动跳过，不产生额外传输与备份。");
        if (sel.allowSkew) notes.push("已勾选「允许核心组件版本差异」：将跳过防版本撕裂校验。");
        const ok = await confirmModal({
          title: `更新控制中心：${node.name}`,
          message: `目标组件：${services.join("、")}\n\n${notes.join("\n")}`,
          okLabel: sel.force ? "确认强制重建" : "开始更新",
          danger: sel.force || sel.allowSkew,
        });
        if (!ok) return;
        await setButtonBusy(upgradeBtn, "提交中…", async () => {
          try {
            const job = await api("/api/jobs/upgrade-control", {
              method: "POST",
              body: { node_id: node.id, services, allow_skew: sel.allowSkew, force: sel.force },
            });
            toast("控制中心更新任务已启动");
            await refreshJobs();
            openJobStream(job.id, { autoOpenDock: true });
          } catch (err) {
            toast(err.message, true);
          }
        });
      },
    });

    panel.append(
      el("section", { class: "ins-section" }, [
        el("div", { class: "ins-section-head" }, [
          el("div", { class: "ins-section-title" }, [
            el("h3", { text: "控制中心（4 容器）" }),
            metaChip(modeLabel),
            metaChip(cc.platform || "linux/amd64"),
          ]),
          el("button", {
            type: "button",
            class: "btn btn-sm btn-ghost",
            text: `回滚备份 (${probe?.backups?.length || 0})`,
            onclick: () => openRollbackDialog(node),
          }),
        ]),
        el("div", { class: "ins-section-head", style: "padding-block: 7px; background: var(--surface-sub);" }, [
          el("span", { class: "ins-section-meta mono", text: `${cc.compose_dir} · 备份目录 ${cc.backup_dir}（保留 ${cc.backup_keep ?? 7} 份）` }),
        ]),
        matrix,
        el("div", { class: "ins-section-foot" }, [
          el("div", { class: "control-opts" }, [allowSkewLabel, forceLabel]),
          upgradeBtn,
        ]),
      ])
    );
  }

  if (info.hasClient) {
    const cl = node.client || {};
    const p = wrap?.client;
    const modeLabel = cl.download_mode === "direct" ? "海外直连 APT" : "离线推送 · 免代理";
    const installLabel = cl.install_mode === "apt" ? "强制 APT/.deb" : cl.install_mode === "script" ? "强制二进制包" : "自动检测";

    const cells = [
      ["当前 CLI 版本", fmtVer(p?.cli_version), info.clientUpdate ? "tone-warn" : ""],
      ["官方最新版本", fmtVer(info.clientLatest), ""],
      ["系统 / 架构", p ? `${p.arch} · ${p.os_pretty || p.os_id || "linux"}` : "—", ""],
      ["服务状态", p?.service_active || "—", p && p.service_active !== "active" ? "tone-danger" : p ? "tone-ok" : ""],
      ["Daemon 版本", p?.daemon_version ? fmtVer(p.daemon_version) : "—", p?.version_mismatch ? "tone-warn" : ""],
      ["NetBird IP", p?.netbird_ip || "—", "mono"],
      ["FQDN", p?.fqdn || "—", "mono"],
      [
        "控制面连通",
        p && (p.management_connected !== null || p.signal_connected !== null)
          ? `Mgmt ${p.management_connected ? "已连" : "断开"} · Sig ${p.signal_connected ? "已连" : "断开"}`
          : "—",
        p && p.management_connected === false ? "tone-danger" : p?.management_connected ? "tone-ok" : "",
      ],
    ];

    const grid = el("div", { class: "telemetry-grid" });
    for (const [label, val, cls] of cells) {
      grid.append(
        el("div", { class: "telemetry-cell" }, [
          el("span", { class: "telemetry-label", text: label }),
          el("span", { class: `telemetry-val tabular ${cls}`, text: val }),
        ])
      );
    }

    const upgradeClientBtn = el("button", {
      type: "button",
      class: `btn btn-sm ${info.clientUpdate ? "btn-primary" : "btn-secondary-neutral"}`,
      text: "升级客户端",
      onclick: async () => {
        const warns = [];
        if (info.hasControl) warns.push("提示：该主机同时承载【控制中心】，升级期间 NetBird 连接可能短暂闪断。");
        if (!p) warns.push("当前尚未成功探测该节点版本，建议先点击「探测」确认连通性。");
        const verLine = info.clientLatest
          ? `当前 ${fmtVer(info.clientCur)} → 目标最新 ${fmtVer(info.clientLatest)}`
          : "将检测并升级至官方最新稳定版";
        const ok = await confirmModal({
          title: `升级客户端：${node.name}`,
          message: `${verLine}\n\n${warns.length ? warns.join("\n") : "若版本已一致将自动跳过。"}`,
          okLabel: "开始升级",
          danger: info.hasControl && !info.clientUpdate,
        });
        if (!ok) return;
        await setButtonBusy(upgradeClientBtn, "启动中…", async () => {
          try {
            const job = await api("/api/jobs/upgrade-client", {
              method: "POST",
              body: { node_ids: [node.id] },
            });
            toast(`已启动 ${node.name} 客户端升级`);
            await refreshJobs();
            openJobStream(job.id, { autoOpenDock: true });
          } catch (err) {
            toast(err.message, true);
          }
        });
      },
    });

    panel.append(
      el("section", { class: "ins-section" }, [
        el("div", { class: "ins-section-head" }, [
          el("div", { class: "ins-section-title" }, [
            el("h3", { text: "Linux 客户端" }),
            metaChip(modeLabel),
            metaChip(installLabel),
            cl.detach !== false ? metaChip("脱离 SSH 执行") : null,
          ]),
          el("button", {
            type: "button",
            class: "btn btn-sm btn-ghost",
            text: "指定版本 / 回滚",
            onclick: () => openClientVerDialog(node),
          }),
        ]),
        grid,
        el("div", { class: "ins-section-foot" }, [
          el("span", {
            class: "muted small",
            text: p?.has_systemd_run ? "支持 systemd-run 脱离会话防断网" : "回退使用 nohup setsid 后台执行",
          }),
          upgradeClientBtn,
        ]),
      ])
    );
  }
}

function renderInspectorBackups(info) {
  const panel = $("#panel-backups");
  panel.replaceChildren();
  const { node, wrap } = info;

  if (info.hasControl) {
    const backups = wrap?.control_center?.backups || [];
    const list = el("div", { class: "item-list" });
    if (!backups.length) {
      list.append(el("div", { class: "item-row-empty", text: "暂未检测到控制中心历史备份标签（执行过更新或探测后可见）。" }));
    } else {
      for (const b of backups) {
        const hasSvcs = Boolean(b.services?.length);
        list.append(
          el("div", { class: "item-row" }, [
            el("div", { class: "item-row-main" }, [
              el("div", { class: "item-row-title mono" }, [
                el("span", { text: `backup-${b.timestamp}` }),
                b.data_file ? metaChip(`含数据 ${formatBytes(b.data_size)}`) : metaChip("仅镜像"),
              ]),
              el("div", { class: "item-row-sub", text: hasSvcs ? `镜像：${b.services.join("、")}` : "无镜像标签（仅存在数据归档）" }),
            ]),
            el("button", {
              type: "button",
              class: "btn btn-sm btn-danger",
              text: "回滚至此",
              disabled: !hasSvcs,
              onclick: () => openRollbackDialog(node, b.timestamp),
            }),
          ])
        );
      }
    }
    panel.append(
      el("section", { class: "ins-section" }, [
        el("div", { class: "ins-section-head" }, [
          el("h3", { text: `控制中心备份点（${backups.length}）` }),
        ]),
        list,
      ])
    );
  }

  if (info.hasClient) {
    const arch = wrap?.client?.arch || "amd64";
    const versions = state.upstream?.apt?.[arch]?.versions || [];
    const curNorm = normVer(wrap?.client?.cli_version);
    const list = el("div", { class: "item-list" });
    if (!versions.length) {
      list.append(el("div", { class: "item-row-empty", text: `暂未获取到 ${arch} 官方 APT 版本列表，可使用右上角手动指定版本号。` }));
    } else {
      for (const item of versions.slice(0, 12)) {
        const isCurrent = curNorm && normVer(item.version) === curNorm;
        list.append(
          el("div", { class: "item-row" }, [
            el("div", { class: "item-row-main" }, [
              el("div", { class: "item-row-title tabular" }, [
                el("span", { text: fmtVer(item.version) }),
                isCurrent ? statusBadge("当前安装", "ok") : null,
              ]),
              el("div", { class: "item-row-sub tabular", text: `${arch} · ${formatBytes(item.size)}` }),
            ]),
            el("button", {
              type: "button",
              class: `btn btn-sm ${isCurrent ? "btn-ghost" : "btn-secondary-neutral"}`,
              text: isCurrent ? "重装" : "切换至此",
              onclick: () => openClientVerDialog(node, item.version, isCurrent),
            }),
          ])
        );
      }
    }
    panel.append(
      el("section", { class: "ins-section" }, [
        el("div", { class: "ins-section-head" }, [
          el("h3", { text: `客户端历史版本（${arch}）` }),
          el("button", { type: "button", class: "btn btn-sm btn-ghost", text: "手动输入版本", onclick: () => openClientVerDialog(node) }),
        ]),
        list,
      ])
    );
  }
}

function renderInspectorJobs(nodeJobs) {
  const panel = $("#panel-jobs");
  panel.replaceChildren();
  const list = el("div", { class: "item-list" });
  if (!nodeJobs.length) {
    list.append(el("div", { class: "item-row-empty", text: "暂无涉及该主机的任务记录。" }));
  } else {
    for (const job of nodeJobs) {
      const kindClass = job.status === "success" ? "ok" : job.status === "failed" ? "danger" : "info";
      const statusLabel = job.status === "success" ? "成功" : job.status === "failed" ? "失败" : "执行中";
      const dur = formatDuration(job.created_at, job.finished_at);
      list.append(
        el("div", { class: "item-row" }, [
          el("div", { class: "item-row-main" }, [
            el("div", { class: "item-row-title" }, [
              el("span", { text: job.title }),
              statusBadge(statusLabel, kindClass),
            ]),
            el("div", { class: "item-row-sub tabular", text: `${formatTime(job.created_at)}${dur ? ` · ${dur}` : ""} · ${job.id}` }),
          ]),
          el("button", {
            type: "button",
            class: "btn btn-sm btn-secondary-neutral",
            text: "查看日志",
            onclick: () => openJobStream(job.id, { autoOpenDock: true }),
          }),
        ])
      );
    }
  }
  panel.append(
    el("section", { class: "ins-section" }, [
      el("div", { class: "ins-section-head" }, [
        el("h3", { text: `本机任务记录（${nodeJobs.length}）` }),
      ]),
      list,
    ])
  );
}

// ---------- Terminal Dock, Jobs & SSE ----------
function renderJobs() {
  const ul = $("#jobs-list");
  ul.replaceChildren();
  if (!state.jobs.length) {
    ul.append(el("li", { class: "muted small history-empty", text: "暂无历史任务" }));
    return;
  }
  for (const job of state.jobs) {
    const kindClass = job.status === "success" ? "ok" : job.status === "failed" ? "danger" : "info";
    const statusLabel = job.status === "success" ? "成功" : job.status === "failed" ? "失败" : "执行中";
    const isActive = state.activeJobId === job.id;
    const dur = formatDuration(job.created_at, job.finished_at);
    const metaText = dur ? `${formatTime(job.created_at)} · ${dur}` : `${formatTime(job.created_at)} · 进行中`;

    ul.append(
      el("li", {}, el("button", {
        type: "button",
        class: `job-item${isActive ? " active" : ""}`,
        "aria-current": isActive ? "true" : null,
        onclick: () => openJobStream(job.id, { autoOpenDock: true }),
      }, [
        el("div", { class: "job-item-top" }, [
          el("span", { class: "job-item-title", text: job.title, title: job.title }),
          statusBadge(statusLabel, kindClass),
        ]),
        el("span", { class: "job-item-meta", text: metaText }),
      ]))
    );
  }
}

async function refreshJobs(triggerBtn = null) {
  const run = async () => {
    try {
      const res = await api("/api/jobs?limit=30");
      state.jobs = res.jobs || [];
      renderAll();
    } catch (err) {
      toast(err.message, true);
    }
  };
  if (triggerBtn) return setButtonBusy(triggerBtn, "刷新中…", run);
  return run();
}

function appendLogLine(container, rawLine) {
  const line = document.createElement("div");
  line.className = "log-line";
  const m = rawLine.match(/^(\[\d{2}:\d{2}:\d{2}\]\s*)(.*)$/);
  const body = m ? m[2] : rawLine;

  if (/任务失败|失败:|❌|\[error\]|ERROR|Traceback/i.test(body)) line.classList.add("log-err");
  else if (/^====|^────|^\[\d+\/\d+\]|^▶ /.test(body)) line.classList.add("log-stage");
  else if (/升级流程完成|全部完成|🎉|已更新|\[跳过\]|backup-\d{8}/.test(body)) line.classList.add("log-ok");
  else if (/警告|WARN|重连|中断|回滚/.test(body)) line.classList.add("log-warn");
  else if (/^\[stderr\]/.test(body)) line.classList.add("log-stderr");

  if (m) {
    const ts = document.createElement("span");
    ts.className = "log-ts";
    ts.textContent = m[1];
    line.append(ts, document.createTextNode(m[2]));
  } else {
    line.textContent = rawLine;
  }
  container.append(line);
}

function setLogStatus(text, kind) {
  const pillEl = $("#log-status-pill");
  pillEl.className = `status-badge status-${kind}`;
  pillEl.textContent = text;
}

function openJobStream(jobId, { autoOpenDock = true, isReconnect = false } = {}) {
  stopJobSse();
  const isSameJob = isReconnect && state.activeJobId === jobId;
  state.activeJobId = jobId;
  state.activeJobDone = false;
  if (!isSameJob) {
    state.renderedLogCount = 0;
    state.sseRetryCount = 0;
  }
  if (autoOpenDock) {
    setDockOpen(true);
    scrollToIfNarrow($("#terminal-dock"));
  }

  const meta = state.jobs.find((j) => j.id === jobId);
  $("#log-job-title").textContent = meta ? meta.title : jobId;
  $("#log-job-title").title = meta ? meta.title : jobId;
  $("#btn-reconnect-log").hidden = true;
  setLogStatus(isSameJob ? "重连中" : "连接中", "info");

  const out = $("#log-output");
  if (!isSameJob) out.replaceChildren();
  renderJobs();

  let seenThisConn = 0;
  const sse = new EventSource(`/api/jobs/${encodeURIComponent(jobId)}/stream`);
  state.sse = sse;

  sse.onmessage = (ev) => {
    let payload;
    try {
      payload = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (payload.type === "log") {
      seenThisConn++;
      if (seenThisConn <= state.renderedLogCount) return;
      state.renderedLogCount = seenThisConn;
      state.sseRetryCount = 0;
      appendLogLine(out, payload.line);
      if ($("#log-autoscroll").checked) out.scrollTop = out.scrollHeight;
      setLogStatus("执行中", "info");
    } else if (payload.type === "done") {
      state.activeJobDone = true;
      const m = payload.meta || {};
      const ok = m.status === "success";
      setLogStatus(ok ? "成功" : "失败", ok ? "ok" : "danger");
      $("#btn-reconnect-log").hidden = true;
      stopJobSse();
      refreshJobs();
      if (ok) {
        for (const nid of m.node_ids || []) {
          probeSingle(nid);
        }
      }
    } else if (payload.type === "error") {
      state.activeJobDone = true;
      appendLogLine(out, `[error] ${payload.message}`);
      setLogStatus("错误", "danger");
      stopJobSse();
    }
  };

  sse.onerror = async () => {
    if (state.sse !== sse || state.activeJobDone) return;
    sse.close();
    state.sse = null;

    try {
      const latest = await api(`/api/jobs/${encodeURIComponent(jobId)}`);
      if (latest && latest.status !== "running") {
        state.activeJobDone = true;
        const lines = (latest.log || "").split(/\r?\n/).filter(Boolean);
        while (state.renderedLogCount < lines.length) {
          appendLogLine(out, lines[state.renderedLogCount]);
          state.renderedLogCount++;
        }
        const ok = latest.status === "success";
        setLogStatus(ok ? "成功" : "失败", ok ? "ok" : "danger");
        $("#btn-reconnect-log").hidden = true;
        refreshJobs();
        return;
      }
    } catch {
      // fall through
    }

    if (state.sseRetryCount < SSE_RETRY_DELAYS.length) {
      const delay = SSE_RETRY_DELAYS[state.sseRetryCount];
      state.sseRetryCount++;
      setLogStatus(`连接中断 · 重连中 (${state.sseRetryCount}/${SSE_RETRY_DELAYS.length})`, "warn");
      clearTimeout(state.sseRetryTimer);
      state.sseRetryTimer = setTimeout(() => {
        if (state.activeJobId === jobId && !state.activeJobDone) {
          openJobStream(jobId, { autoOpenDock: false, isReconnect: true });
        }
      }, delay);
    } else {
      setLogStatus("连接已断开", "warn");
      $("#btn-reconnect-log").hidden = false;
    }
  };
}

// ---------- Dock Drag Resizer (pointer-capture hardened) ----------
function initDockResizer() {
  const resizer = $("#dock-resizer");
  let activePointer = null;
  let startY = 0;
  let startH = 0;

  const stopDrag = () => {
    if (activePointer === null) return;
    try {
      resizer.releasePointerCapture(activePointer);
    } catch {
      // ignore
    }
    activePointer = null;
    resizer.classList.remove("is-dragging");
    writePref("nbtool.dockHeight", state.dockHeight);
  };

  resizer.addEventListener("pointerdown", (e) => {
    if (!state.dockOpen || activePointer !== null) return;
    activePointer = e.pointerId;
    startY = e.clientY;
    startH = $("#dock-body").getBoundingClientRect().height;
    resizer.classList.add("is-dragging");
    try {
      resizer.setPointerCapture(activePointer);
    } catch {
      // ignore
    }
    e.preventDefault();
  });

  resizer.addEventListener("pointermove", (e) => {
    if (e.pointerId !== activePointer) return;
    const maxH = Math.round(window.innerHeight * 0.62);
    const nextH = Math.max(150, Math.min(maxH, Math.round(startH + (startY - e.clientY))));
    state.dockMax = false;
    state.dockHeight = nextH;
    syncDockUI();
  });

  resizer.addEventListener("pointerup", stopDrag);
  resizer.addEventListener("pointercancel", stopDrag);
  resizer.addEventListener("lostpointercapture", stopDrag);
  window.addEventListener("blur", stopDrag);

  resizer.addEventListener("keydown", (e) => {
    if (!state.dockOpen) return;
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const maxH = Math.round(window.innerHeight * 0.62);
      const delta = e.key === "ArrowUp" ? 28 : -28;
      state.dockMax = false;
      state.dockHeight = Math.max(150, Math.min(maxH, state.dockHeight + delta));
      syncDockUI();
      writePref("nbtool.dockHeight", state.dockHeight);
    }
  });
}

// ---------- Node Dialog ----------
function populateKeySelect(selected) {
  const sel = $("#n-key");
  sel.replaceChildren();
  const manageBtn = $("#n-key-manage-btn");
  if (!state.keys.length) {
    sel.append(el("option", { value: "", text: "请先创建或导入 SSH 密钥" }));
    manageBtn.hidden = false;
    return;
  }
  manageBtn.hidden = true;
  for (const k of state.keys) {
    const opt = el("option", {
      value: k.name,
      text: `${k.name}${k.fingerprint ? ` (${k.fingerprint.slice(0, 18)})` : ""}`,
    });
    if (k.name === selected) opt.selected = true;
    sel.append(opt);
  }
}

function syncNodeDialogSections() {
  $("#fs-control").hidden = !$("#n-role-control").checked;
  $("#fs-client").hidden = !$("#n-role-client").checked;
  $("#wrap-registry-proxy").hidden = $("#n-image-mode").value !== "registry_proxy";
}

function updateAdvancedControlSummary(cc = {}) {
  const dir = cc.compose_dir || DEFAULT_CONTROL_PATHS.compose_dir;
  const keep = cc.backup_keep ?? DEFAULT_CONTROL_PATHS.backup_keep;
  $("#n-control-advanced-summary").textContent = `目录路径与备份保留策略（${dir} · 保留 ${keep} 份）`;
}

function openNodeDialog(node = null) {
  closeAllPopovers();
  state.editingNodeId = node ? node.id : null;
  $("#node-dialog-title").textContent = node ? `编辑节点：${node.name}` : "添加节点";
  $("#node-form-error").hidden = true;
  $("#node-delete-btn").hidden = !node;
  $("#node-form").reset();

  const idInput = $("#n-id");
  idInput.readOnly = Boolean(node);
  idInput.value = node?.id || "";
  $("#n-name").value = node?.name || "";
  $("#n-host").value = node?.ssh?.host || "";
  $("#n-port").value = node?.ssh?.port ?? 22;
  $("#n-user").value = node?.ssh?.user || "root";
  $("#n-sudo").checked = Boolean(node?.ssh?.sudo);
  populateKeySelect(node?.ssh?.key_name || state.keys[0]?.name || "");

  const roles = node?.roles || ["client"];
  $("#n-role-control").checked = roles.includes("control_center");
  $("#n-role-client").checked = roles.includes("client");

  const cc = node?.control_center || {};
  $("#n-compose-dir").value = cc.compose_dir || DEFAULT_CONTROL_PATHS.compose_dir;
  $("#n-stack-name").value = cc.stack_name || DEFAULT_CONTROL_PATHS.stack_name;
  $("#n-data-dir").value = cc.data_dir || DEFAULT_CONTROL_PATHS.data_dir;
  $("#n-backup-dir").value = cc.backup_dir || DEFAULT_CONTROL_PATHS.backup_dir;
  $("#n-backup-keep").value = cc.backup_keep ?? DEFAULT_CONTROL_PATHS.backup_keep;
  $("#n-platform").value = cc.platform || "linux/amd64";
  $("#n-image-mode").value = cc.image_mode || "controller_push";
  $("#n-registry-proxy").value = cc.registry_proxy || "";
  updateAdvancedControlSummary(cc);

  const hasCustomPaths = Boolean(
    node &&
      ((cc.compose_dir && cc.compose_dir !== DEFAULT_CONTROL_PATHS.compose_dir) ||
        (cc.stack_name && cc.stack_name !== DEFAULT_CONTROL_PATHS.stack_name) ||
        (cc.data_dir && cc.data_dir !== DEFAULT_CONTROL_PATHS.data_dir) ||
        (cc.backup_dir && cc.backup_dir !== DEFAULT_CONTROL_PATHS.backup_dir) ||
        (cc.backup_keep && cc.backup_keep !== DEFAULT_CONTROL_PATHS.backup_keep))
  );
  $("#n-control-advanced").open = hasCustomPaths;

  const cl = node?.client || {};
  $("#n-download-mode").value = cl.download_mode || "relay_push";
  $("#n-install-mode").value = cl.install_mode || "auto";
  $("#n-detach").checked = cl.detach !== false;
  $("#n-note").value = node?.note || "";

  syncNodeDialogSections();
  $("#node-dialog").showModal();
}

// ---------- Keys Dialog ----------
function renderKeysList() {
  const root = $("#keys-list-root");
  root.replaceChildren();
  if (!state.keys.length) {
    root.append(el("div", { class: "muted small", text: "暂无托管 SSH 密钥，请在下方生成或导入。" }));
    return;
  }
  for (const k of state.keys) {
    const refs = k.referenced_by || [];
    const usedText = refs.length ? `引用节点: ${refs.join(", ")}` : "未被引用";
    const delBtn = el("button", {
      type: "button",
      class: "btn btn-sm btn-danger",
      text: "删除",
      disabled: refs.length > 0,
      title: refs.length > 0 ? `正在被以下节点使用，无法删除：${refs.join(", ")}` : `永久删除私钥 ${k.name}`,
      "aria-label": refs.length > 0 ? `无法删除 ${k.name}，正在被 ${refs.join(", ")} 引用` : `删除密钥 ${k.name}`,
      onclick: async () => {
        const ok = await confirmModal({
          title: `删除 SSH 密钥：${k.name}`,
          message: `确定永久删除托管私钥「${k.name}」吗？\n删除后无法恢复（目标机器上的 authorized_keys 需手动清理）。`,
          okLabel: "永久删除",
          danger: true,
        });
        if (!ok) return;
        try {
          await api(`/api/keys/${encodeURIComponent(k.name)}`, { method: "DELETE" });
          const kr = await api("/api/keys");
          state.keys = kr.keys || [];
          renderKeysList();
          toast(`已删除密钥 ${k.name}`);
        } catch (err) {
          $("#keys-error").textContent = err.message;
          $("#keys-error").hidden = false;
        }
      },
    });

    const authCmd = k.public_key
      ? `mkdir -p ~/.ssh && chmod 700 ~/.ssh && echo ${shellQuote(k.public_key)} >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys`
      : "";

    root.append(
      el("div", { class: "key-card" }, [
        el("div", { class: "key-card-head" }, [
          el("div", {}, [
            el("strong", { text: k.name }),
            el("span", { class: "muted small", text: ` · ${usedText}` }),
          ]),
          el("div", { class: "btn-group" }, [
            k.public_key ? el("button", { type: "button", class: "btn btn-sm btn-ghost", text: "复制公钥", onclick: () => copyText(k.public_key, "公钥已复制") }) : null,
            authCmd ? el("button", { type: "button", class: "btn btn-sm btn-secondary-neutral", text: "复制授权命令", onclick: () => copyText(authCmd, "已复制 authorized_keys 写入命令") }) : null,
            delBtn,
          ]),
        ]),
        k.fingerprint ? el("div", { class: "muted small mono", text: k.fingerprint }) : null,
        k.public_key ? el("div", { class: "key-pub", text: k.public_key }) : null,
      ])
    );
  }
}

async function openKeysDialog() {
  closeAllPopovers();
  $("#keys-error").hidden = true;
  try {
    const kr = await api("/api/keys");
    state.keys = kr.keys || [];
  } catch (err) {
    toast(err.message, true);
    return;
  }
  renderKeysList();
  $("#keys-dialog").showModal();
}

// ---------- Rollback Dialog ----------
function syncRollbackDataOption() {
  const node = state.nodes.find((n) => n.id === state.rollbackNodeId);
  const backups = node ? state.probes[node.id]?.control_center?.backups || [] : [];
  const chosen = backups.find((b) => b.timestamp === $("#rb-ts").value);
  const hasData = Boolean(chosen?.data_file);
  const restoreCb = $("#rb-restore-data");
  restoreCb.disabled = !hasData;
  if (!hasData) restoreCb.checked = false;
  $("#rb-no-data-note").hidden = hasData;
  $("#rb-data-warn").hidden = !restoreCb.checked;
}

function openRollbackDialog(node, preselectTs = null) {
  closeAllPopovers();
  const backups = state.probes[node.id]?.control_center?.backups || [];
  if (!backups.length) {
    toast("暂未检测到历史备份标签（请先探测或执行过一次更新）", true);
    return;
  }
  state.rollbackNodeId = node.id;
  $("#rb-form-error").hidden = true;
  $("#rb-desc").textContent = `节点：${node.name}（${node.ssh.host}）`;
  const sel = $("#rb-ts");
  sel.replaceChildren();
  for (const b of backups) {
    const dataNote = b.data_file ? ` · 含数据 ${formatBytes(b.data_size)}` : " · 无数据归档";
    const svcsNote = b.services?.length ? b.services.join(",") : "无镜像标签";
    const opt = el("option", {
      value: b.timestamp,
      text: `${b.timestamp} [${svcsNote}]${dataNote}`,
      disabled: !b.services?.length,
    });
    if (preselectTs && b.timestamp === preselectTs) opt.selected = true;
    sel.append(opt);
  }
  $("#rb-restore-data").checked = false;
  syncRollbackDataOption();
  $("#rollback-dialog").showModal();
}

// ---------- Client Version Dialog ----------
function openClientVerDialog(node, preselectVer = "", forceCheck = false) {
  closeAllPopovers();
  state.clientVerNodeId = node.id;
  const arch = state.probes[node.id]?.client?.arch || "amd64";
  const versions = state.upstream?.apt?.[arch]?.versions || [];
  const cur = state.probes[node.id]?.client?.cli_version;
  $("#cv-desc").textContent = `节点：${node.name}（当前 ${cur ? fmtVer(cur) : "未知"}，架构 ${arch}）`;
  $("#cv-form-error").hidden = true;
  const sel = $("#cv-select");
  sel.replaceChildren();
  if (versions.length) {
    for (const item of versions) {
      const opt = el("option", { value: item.version, text: `${fmtVer(item.version)} (${formatBytes(item.size)})` });
      if (preselectVer && item.version === preselectVer) opt.selected = true;
      sel.append(opt);
    }
  } else {
    sel.append(el("option", { value: "", text: "暂未获取到 APT 版本列表，请在下方手动输入" }));
  }
  $("#cv-custom").value = "";
  $("#cv-force").checked = Boolean(forceCheck);
  $("#client-ver-dialog").showModal();
}

function clearAllFilters() {
  state.navView = "all";
  state.navStatus = "all";
  state.hostQuery = "";
  $("#host-search").value = "";
  renderAll();
}

// ---------- Events ----------
function bindEvents() {
  const pwToggle = $("#login-pw-toggle");
  pwToggle.addEventListener("click", () => {
    const input = $("#login-password");
    const reveal = input.type === "password";
    input.type = reveal ? "text" : "password";
    pwToggle.setAttribute("aria-pressed", reveal ? "true" : "false");
    pwToggle.setAttribute("aria-label", reveal ? "隐藏密码" : "显示密码");
    $(".icon-eye-open", pwToggle).hidden = reveal;
    $(".icon-eye-closed", pwToggle).hidden = !reveal;
  });

  $("#login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errBox = $("#login-server-error");
    errBox.hidden = true;
    if (!validateForm(e.target)) return;
    await setButtonBusy($("#login-submit"), "登录中…", async () => {
      try {
        await api("/api/auth/login", { method: "POST", body: { password: $("#login-password").value } });
        $("#login-password").value = "";
        showApp();
        await loadAll(false);
      } catch (err) {
        errBox.textContent = err.message;
        errBox.hidden = false;
      }
    });
  });

  $("#btn-logout").addEventListener("click", async () => {
    try {
      await api("/api/auth/logout", { method: "POST" });
    } finally {
      showLogin();
    }
  });

  $("#btn-toggle-sidebar").addEventListener("click", () => {
    state.sidebarCollapsed = !state.sidebarCollapsed;
    writePref("nbtool.sidebarCollapsed", state.sidebarCollapsed ? "1" : "0");
    syncSidebarUI();
  });

  $("#btn-refresh").addEventListener("click", (e) =>
    setButtonBusy(e.currentTarget, "刷新中…", async () => {
      await loadAll(true);
      toast("已刷新官方源并启动流式探测");
    })
  );

  $("#btn-keys").addEventListener("click", openKeysDialog);
  $("#btn-add-node").addEventListener("click", () => openNodeDialog(null));
  $("#empty-add-node-btn").addEventListener("click", () => openNodeDialog(null));
  $("#btn-back-to-list").addEventListener("click", () => scrollToIfNarrow($("#host-list-pane")));
  $("#n-key-manage-btn").addEventListener("click", () => {
    $("#node-dialog").close();
    openKeysDialog();
  });
  $("#node-delete-btn").addEventListener("click", async () => {
    const node = state.nodes.find((n) => n.id === state.editingNodeId);
    if (!node) return;
    if (await deleteNodeFlow(node)) $("#node-dialog").close();
  });

  // Sidebar & mobile filters
  document.querySelectorAll("[data-nav-view]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.navView = btn.dataset.navView;
      renderAll();
    });
  });
  document.querySelectorAll("[data-nav-status]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.navStatus = btn.dataset.navStatus;
      renderAll();
    });
  });
  document.querySelectorAll("[data-mob-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const m = btn.dataset.mobFilter;
      if (m === "all") { state.navView = "all"; state.navStatus = "all"; }
      else if (m === "control") { state.navView = "control"; state.navStatus = "all"; }
      else { state.navView = "all"; state.navStatus = m; }
      renderAll();
    });
  });
  $("#active-filter-reset").addEventListener("click", clearAllFilters);
  $("#host-search").addEventListener("input", (e) => {
    state.hostQuery = e.target.value;
    renderAll();
  });

  $("#hosts-select-all").addEventListener("change", (e) => {
    const filtered = getFilteredHosts(analyzeFleet().hostInfos).filter((h) => h.hasClient);
    for (const h of filtered) {
      if (e.target.checked) state.selectedClients.add(h.node.id);
      else state.selectedClients.delete(h.node.id);
    }
    renderAll();
  });

  $("#btn-clear-selection").addEventListener("click", () => {
    state.selectedClients.clear();
    renderAll();
  });

  // Inspector tabs + keyboard arrow nav
  const tabBtns = [...document.querySelectorAll("[data-ins-tab]")];
  tabBtns.forEach((btn, idx) => {
    btn.addEventListener("click", () => setInspectorTab(btn.dataset.insTab));
    btn.addEventListener("keydown", (e) => {
      let nextIdx = -1;
      if (e.key === "ArrowRight") nextIdx = (idx + 1) % tabBtns.length;
      else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + tabBtns.length) % tabBtns.length;
      else if (e.key === "Home") nextIdx = 0;
      else if (e.key === "End") nextIdx = tabBtns.length - 1;
      if (nextIdx >= 0) {
        e.preventDefault();
        const nextBtn = tabBtns[nextIdx];
        setInspectorTab(nextBtn.dataset.insTab);
        nextBtn.focus();
      }
    });
  });

  // Terminal Dock controls
  $("#btn-toggle-dock").addEventListener("click", () => setDockOpen(!state.dockOpen));
  $("#sidebar-open-dock").addEventListener("click", () => setDockOpen(true));
  $("#btn-dock-max").addEventListener("click", () => setDockOpen(true, { max: !state.dockMax }));
  $("#btn-refresh-jobs").addEventListener("click", (e) => refreshJobs(e.currentTarget));
  $("#btn-reconnect-log").addEventListener("click", () => {
    if (state.activeJobId) openJobStream(state.activeJobId, { autoOpenDock: true, isReconnect: true });
  });
  $("#btn-copy-log").addEventListener("click", () => copyText($("#log-output").textContent || "", "日志已复制"));
  $("#btn-clear-log").addEventListener("click", () => {
    $("#log-output").replaceChildren(
      el("div", { class: "log-placeholder", text: "已清屏。点击右侧「全部任务历史」中的任意任务即可重新载入完整日志。" })
    );
  });

  // Bulk & global upgrades
  $("#btn-upgrade-all").addEventListener("click", async (e) => {
    const fleet = analyzeFleet();
    const ok = await confirmModal({
      title: "一键编排升级",
      message: `将按顺序执行：\n1) 升级控制中心（${fleet.controlNodes.length} 个节点）并通过健康检查\n2) 顺序升级全部客户端（${fleet.clientNodes.length} 台，国内机免代理离线推送）\n\n若控制中心阶段失败，会自动中止后续客户端升级；无变更节点会自动跳过。`,
      okLabel: "开始编排升级",
    });
    if (!ok) return;
    await setButtonBusy(e.currentTarget, "启动中…", async () => {
      try {
        const job = await api("/api/jobs/upgrade-all", { method: "POST", body: {} });
        toast("一键编排任务已启动");
        await refreshJobs();
        openJobStream(job.id, { autoOpenDock: true });
      } catch (err) {
        toast(err.message, true);
      }
    });
  });

  $("#btn-upgrade-selected").addEventListener("click", async (e) => {
    const ids = [...state.selectedClients];
    if (!ids.length) return;
    const names = ids.map((id) => state.nodes.find((n) => n.id === id)?.name || id);
    const ok = await confirmModal({
      title: `批量升级已选客户端（${ids.length} 台）`,
      message: `目标节点：${names.join("、")}\n\n将按顺序升级至官方最新稳定版（已是最新会自动跳过）。`,
      okLabel: "开始批量升级",
    });
    if (!ok) return;
    await setButtonBusy(e.currentTarget, "启动中…", async () => {
      try {
        const job = await api("/api/jobs/upgrade-client", { method: "POST", body: { node_ids: ids } });
        toast(`已启动 ${ids.length} 台客户端升级`);
        state.selectedClients.clear();
        await refreshJobs();
        openJobStream(job.id, { autoOpenDock: true });
      } catch (err) {
        toast(err.message, true);
      }
    });
  });

  $("#btn-upgrade-all-clients").addEventListener("click", async (e) => {
    const ids = state.nodes.filter((n) => n.roles.includes("client")).map((n) => n.id);
    if (!ids.length) {
      toast("暂无客户端节点", true);
      return;
    }
    const ok = await confirmModal({
      title: "升级全部客户端",
      message: `将按顺序检测并升级 ${ids.length} 台客户端节点至官方最新稳定版（已是最新会自动跳过）。`,
      okLabel: "开始升级",
    });
    if (!ok) return;
    await setButtonBusy(e.currentTarget, "启动中…", async () => {
      try {
        const job = await api("/api/jobs/upgrade-client", { method: "POST", body: { node_ids: ids } });
        toast("批量客户端升级任务已启动");
        await refreshJobs();
        openJobStream(job.id, { autoOpenDock: true });
      } catch (err) {
        toast(err.message, true);
      }
    });
  });

  // Dialog field reactions & submits
  $("#n-role-control").addEventListener("change", syncNodeDialogSections);
  $("#n-role-client").addEventListener("change", syncNodeDialogSections);
  $("#n-image-mode").addEventListener("change", syncNodeDialogSections);
  $("#rb-ts").addEventListener("change", syncRollbackDataOption);
  $("#rb-restore-data").addEventListener("change", () => {
    $("#rb-data-warn").hidden = !$("#rb-restore-data").checked;
  });

  $("#node-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errBox = $("#node-form-error");
    errBox.hidden = true;
    if (!validateForm(e.target)) return;

    const roles = [];
    if ($("#n-role-control").checked) roles.push("control_center");
    if ($("#n-role-client").checked) roles.push("client");
    if (!roles.length) {
      errBox.textContent = "请至少选择一个节点角色。";
      errBox.hidden = false;
      return;
    }
    if (roles.includes("control_center") && $("#n-image-mode").value === "registry_proxy" && !$("#n-registry-proxy").value.trim()) {
      $("#n-registry-proxy").focus();
      errBox.textContent = "使用自建 Registry 反代模式时必须填写反代地址。";
      errBox.hidden = false;
      return;
    }

    const payload = {
      id: $("#n-id").value.trim(),
      name: $("#n-name").value.trim(),
      ssh: {
        host: $("#n-host").value.trim(),
        port: Number($("#n-port").value),
        user: $("#n-user").value.trim(),
        key_name: $("#n-key").value,
        sudo: $("#n-sudo").checked,
      },
      roles,
      note: $("#n-note").value.trim(),
    };
    if (roles.includes("control_center")) {
      const existingNode = state.editingNodeId ? state.nodes.find((n) => n.id === state.editingNodeId) : null;
      payload.control_center = {
        compose_dir: $("#n-compose-dir").value.trim(),
        stack_name: $("#n-stack-name").value.trim(),
        data_dir: $("#n-data-dir").value.trim(),
        backup_dir: $("#n-backup-dir").value.trim(),
        backup_keep: Number($("#n-backup-keep").value),
        services: existingNode?.control_center?.services?.length ? existingNode.control_center.services : ALL_CONTROL_SERVICES,
        platform: $("#n-platform").value,
        image_mode: $("#n-image-mode").value,
        registry_proxy: $("#n-registry-proxy").value.trim(),
      };
    }
    if (roles.includes("client")) {
      payload.client = {
        download_mode: $("#n-download-mode").value,
        install_mode: $("#n-install-mode").value,
        detach: $("#n-detach").checked,
      };
    }

    await setButtonBusy($("#node-save-btn"), "保存中…", async () => {
      try {
        if (state.editingNodeId) {
          await api(`/api/nodes/${encodeURIComponent(state.editingNodeId)}`, { method: "PUT", body: payload });
          toast(`已更新节点 ${payload.name}`);
        } else {
          await api("/api/nodes", { method: "POST", body: payload });
          state.selectedNodeId = payload.id;
          toast(`已添加节点 ${payload.name}`);
        }
        $("#node-dialog").close();
        await loadAll(false);
      } catch (err) {
        errBox.textContent = err.message;
        errBox.hidden = false;
      }
    });
  });

  $("#key-gen-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("#keys-error").hidden = true;
    if (!validateForm(e.target)) return;
    await setButtonBusy($("#kg-submit-btn"), "生成中…", async () => {
      try {
        await api("/api/keys/generate", {
          method: "POST",
          body: { name: $("#kg-name").value.trim(), comment: $("#kg-comment").value.trim() },
        });
        e.target.reset();
        const kr = await api("/api/keys");
        state.keys = kr.keys || [];
        renderKeysList();
        toast("Ed25519 密钥对已生成");
      } catch (err) {
        $("#keys-error").textContent = err.message;
        $("#keys-error").hidden = false;
      }
    });
  });

  $("#key-import-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("#keys-error").hidden = true;
    if (!validateForm(e.target)) return;
    await setButtonBusy($("#ki-submit-btn"), "导入中…", async () => {
      try {
        await api("/api/keys/import", {
          method: "POST",
          body: { name: $("#ki-name").value.trim(), private_key: $("#ki-content").value },
        });
        e.target.reset();
        const kr = await api("/api/keys");
        state.keys = kr.keys || [];
        renderKeysList();
        toast("私钥校验通过并已导入");
      } catch (err) {
        $("#keys-error").textContent = err.message;
        $("#keys-error").hidden = false;
      }
    });
  });

  $("#rollback-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("#rb-form-error").hidden = true;
    if (!validateForm(e.target)) return;
    const ts = $("#rb-ts").value;
    const restoreData = $("#rb-restore-data").checked && !$("#rb-restore-data").disabled;
    if (!ts || !state.rollbackNodeId) return;

    if (restoreData) {
      const ok = await confirmModal({
        title: "确认连同数据目录一起回滚",
        message: `将把控制中心镜像回滚至 backup-${ts}，并覆盖还原对应的数据库归档（还原前会自动备份当前数据）。\n\n此回滚点之后新增的设备与配置将会丢失，确定继续吗？`,
        okLabel: "确认覆盖并回滚",
        danger: true,
      });
      if (!ok) return;
    }

    await setButtonBusy($("#rb-submit-btn"), "提交中…", async () => {
      try {
        const job = await api("/api/jobs/rollback-control", {
          method: "POST",
          body: { node_id: state.rollbackNodeId, timestamp: ts, restore_data: restoreData },
        });
        $("#rollback-dialog").close();
        toast(`回滚任务已启动（backup-${ts}）`);
        await refreshJobs();
        openJobStream(job.id, { autoOpenDock: true });
      } catch (err) {
        $("#rb-form-error").textContent = err.message;
        $("#rb-form-error").hidden = false;
      }
    });
  });

  $("#client-ver-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("#cv-form-error").hidden = true;
    if (!validateForm(e.target)) return;
    const targetVer = $("#cv-custom").value.trim() || $("#cv-select").value;
    if (!targetVer || !state.clientVerNodeId) {
      $("#cv-form-error").textContent = "请选择或手动输入目标版本号。";
      $("#cv-form-error").hidden = false;
      return;
    }
    await setButtonBusy($("#cv-submit-btn"), "提交中…", async () => {
      try {
        const job = await api("/api/jobs/upgrade-client", {
          method: "POST",
          body: { node_ids: [state.clientVerNodeId], target_version: targetVer, force: $("#cv-force").checked },
        });
        $("#client-ver-dialog").close();
        toast(`已启动切换至 ${fmtVer(targetVer)}`);
        await refreshJobs();
        openJobStream(job.id, { autoOpenDock: true });
      } catch (err) {
        $("#cv-form-error").textContent = err.message;
        $("#cv-form-error").hidden = false;
      }
    });
  });

  // Keyboard shortcuts
  document.addEventListener("keydown", (e) => {
    if ($("#app-view").hidden) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (document.querySelector("dialog[open]")) return;
    const tag = e.target.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.target.isContentEditable) return;
    if (e.target.closest?.('[role="tablist"]')) return;

    if (e.key === "/") {
      e.preventDefault();
      $("#host-search").focus();
    } else if (e.key === "`") {
      e.preventDefault();
      setDockOpen(!state.dockOpen);
    } else if (e.key === "r" || e.key === "R") {
      e.preventDefault();
      $("#btn-refresh").click();
    } else if (e.key === "ArrowDown" || e.key === "j" || e.key === "ArrowUp" || e.key === "k") {
      const filtered = getFilteredHosts(analyzeFleet().hostInfos);
      if (!filtered.length) return;
      e.preventDefault();
      const idx = filtered.findIndex((h) => h.node.id === state.selectedNodeId);
      const step = e.key === "ArrowDown" || e.key === "j" ? 1 : -1;
      const next = filtered[(idx + step + filtered.length) % filtered.length];
      state.selectedNodeId = next.node.id;
      renderAll();
      $(`#host-row-${CSS.escape(next.node.id)}`)?.scrollIntoView({ block: "nearest" });
    }
  });
}

// ---------- Boot ----------
async function boot() {
  initDialogs();
  initFormValidation();
  initDockResizer();
  bindEvents();
  try {
    const status = await api("/api/auth/status");
    state.authEnabled = Boolean(status.auth_enabled);
    if (!status.auth_enabled || status.authenticated) {
      showApp();
      await loadAll(false);
    } else {
      showLogin();
    }
  } catch (err) {
    showLogin();
    toast(err.message, true);
  }
}

boot();
