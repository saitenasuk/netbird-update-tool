// NetBird 更新台 v2 — Vanilla ES module frontend (no build step, LAN-offline friendly)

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

const state = {
  authEnabled: false,
  nodes: [],
  keys: [],
  upstream: null,
  probes: {},
  probing: true,
  jobs: [],
  activeJobId: null,
  activeJobDone: false,
  renderedLogCount: 0,
  sse: null,
  sseRetryCount: 0,
  sseRetryTimer: null,
  controlSelection: {},
  sshTests: {},
  clientFilter: "all",
  clientQuery: "",
  selectedClients: new Set(),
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
    add("path", {
      d: "M3.2 8.4l3 3 6.6-6.8",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.7",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    });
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

function metaChip(text, href = null, onclick = null) {
  if (onclick) {
    return el("button", { type: "button", class: "meta-chip meta-chip-link", text, onclick });
  }
  if (href) {
    return el("a", { class: "meta-chip meta-chip-link", href, text });
  }
  return el("span", { class: "meta-chip", text });
}

function scrollToEl(target) {
  if (!target) return;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  target.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
}

async function copyText(text, okMsg = "已复制") {
  try {
    await navigator.clipboard.writeText(text);
    toast(okMsg);
  } catch {
    toast("复制失败，请手动选中文本复制", true);
  }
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

// ---------- Native Dialogs ----------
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

// ---------- Native Popover Action Menus (with anchor-positioning fallback) ----------
const supportsAnchorArea = typeof CSS !== "undefined" && CSS.supports("position-area: block-end");

function closeAllPopovers() {
  document.querySelectorAll("[popover].action-popover").forEach((pop) => {
    try {
      if (pop.matches(":popover-open")) pop.hidePopover();
    } catch {
      pop.hidden = true;
    }
  });
}

function positionPopoverFallback(pop, trigger) {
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
    const btn = el("button", {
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
    });
    list.append(btn);
  }
  pop.append(list);
  pop.addEventListener("toggle", (ev) => {
    const isOpen = ev.newState === "open";
    trigger.setAttribute("aria-expanded", isOpen ? "true" : "false");
    if (isOpen) positionPopoverFallback(pop, trigger);
  });
  // Render popover right after trigger so implicit anchor & aria-details align
  const wrapper = el("span", { class: "menu-anchor" }, [trigger, pop]);
  return [wrapper];
}

// ---------- Form Validation & Accessible Error Announcements ----------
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
  document.addEventListener(
    "blur",
    (e) => {
      updateFallback(e.target, "blur");
      syncAria(e.target, true);
    },
    true
  );
  document.addEventListener("input", (e) => {
    if (e.target.classList?.contains("user-invalid-fallback") && e.target.validity?.valid) {
      e.target.classList.remove("user-invalid-fallback");
    }
    updateFallback(e.target, "input");
    if (e.target.hasAttribute("aria-invalid")) syncAria(e.target);
  });
  document.addEventListener(
    "change",
    (e) => {
      if (e.target.classList?.contains("user-invalid-fallback") && e.target.validity?.valid) {
        e.target.classList.remove("user-invalid-fallback");
      }
      updateFallback(e.target, "change");
      syncAria(e.target, true);
    },
    true
  );
  document.addEventListener(
    "invalid",
    (e) => {
      updateFallback(e.target, "invalid");
      announced.add(e.target);
      syncAria(e.target);
    },
    true
  );
  document.addEventListener(
    "reset",
    (e) => {
      setTimeout(() => {
        for (const c of e.target.elements || []) {
          dirty.delete(c);
          c.classList?.remove("user-invalid-fallback");
          syncAria(c);
        }
      });
    },
    true
  );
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

// ---------- Auth views ----------
function stopSse() {
  clearTimeout(state.sseRetryTimer);
  state.sseRetryTimer = null;
  if (state.sse) {
    state.sse.close();
    state.sse = null;
  }
}

function showLogin() {
  stopSse();
  closeAllPopovers();
  $("#app-view").hidden = true;
  $("#login-view").hidden = false;
  $("#login-password").focus();
}

function showApp() {
  $("#login-view").hidden = true;
  $("#app-view").hidden = false;
  $("#btn-logout").hidden = !state.authEnabled;
}

// ---------- Data loading ----------
async function loadAll(refreshUpstream = false) {
  try {
    state.probing = true;
    const [nodesRes, keysRes, jobsRes] = await Promise.all([
      api("/api/nodes"),
      api("/api/keys"),
      api("/api/jobs?limit=30"),
    ]);
    state.nodes = nodesRes.nodes || [];
    state.keys = keysRes.keys || [];
    state.jobs = jobsRes.jobs || [];

    const validIds = new Set(state.nodes.map((n) => n.id));
    for (const id of [...state.selectedClients]) {
      if (!validIds.has(id)) state.selectedClients.delete(id);
    }
    for (const id of Object.keys(state.controlSelection)) {
      if (!validIds.has(id)) delete state.controlSelection[id];
    }
    renderAll();

    const [upRes, probeRes] = await Promise.allSettled([
      api(`/api/upstream?refresh=${refreshUpstream ? 1 : 0}`),
      api("/api/probe"),
    ]);
    if (upRes.status === "fulfilled") state.upstream = upRes.value;
    else toast(`查询官方版本失败: ${upRes.reason?.message || upRes.reason}`, true);

    if (probeRes.status === "fulfilled") state.probes = probeRes.value.probes || {};
    else toast(`探测节点状态失败: ${probeRes.reason?.message || probeRes.reason}`, true);

    state.probing = false;
    renderAll();

    if (!state.activeJobId && state.jobs.length > 0) {
      const running = state.jobs.find((j) => j.status === "running");
      openJobStream((running || state.jobs[0]).id);
    }
  } catch (err) {
    state.probing = false;
    renderAll();
    if (err.message !== "登录已过期，请重新登录") {
      toast(err.message, true);
    }
  }
}

async function probeSingle(nodeId, triggerBtn = null) {
  const run = async () => {
    try {
      const res = await api(`/api/nodes/${encodeURIComponent(nodeId)}/probe`, { method: "POST" });
      state.probes[nodeId] = res;
      renderAll();
      toast(res.error ? `探测完成（有异常）: ${res.error}` : `节点 ${nodeId} 探测完成`, Boolean(res.error));
    } catch (err) {
      toast(err.message, true);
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
        renderAll();
        toast(`SSH 测试失败: ${res.error}`, true);
        return;
      }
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
      renderAll();
      toast(`SSH 连通正常（${res.user}, ${res.arch}）`);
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
    toast(`已移除节点 ${node.name}`);
    await loadAll(false);
    return true;
  } catch (err) {
    toast(err.message, true);
    return false;
  }
}

// ---------- Computed summary ----------
function analyzeFleet() {
  const controlNodes = state.nodes.filter((n) => n.roles.includes("control_center"));
  const clientNodes = state.nodes.filter((n) => n.roles.includes("client"));

  let controlRunning = 0;
  let controlTotal = 0;
  let controlUpdates = 0;
  let controlErrors = 0;

  for (const node of controlNodes) {
    const wrap = state.probes[node.id];
    const p = wrap?.control_center;
    if (wrap?.error) controlErrors++;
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

  let clientOnline = 0;
  let clientUpdates = 0;
  let clientErrors = 0;
  const clientErrorNames = [];

  for (const node of clientNodes) {
    const wrap = state.probes[node.id];
    const p = wrap?.client;
    const latest = state.upstream?.apt?.[p?.arch]?.latest || state.upstream?.releases?.netbird?.version;
    const hasUpdate = Boolean(
      (latest && p?.cli_version && normVer(p.cli_version) !== normVer(latest)) || p?.version_mismatch
    );
    const hasError = Boolean(wrap?.error || (p && p.service_active !== "active"));
    if (p?.service_active === "active") clientOnline++;
    if (hasUpdate) clientUpdates++;
    if (hasError) {
      clientErrors++;
      clientErrorNames.push(node.name);
    }
  }

  const runningJob = state.jobs.find((j) => j.status === "running") || null;
  const lastJob = state.jobs[0] || null;

  return {
    controlNodes,
    clientNodes,
    controlRunning,
    controlTotal,
    controlUpdates,
    controlErrors,
    clientOnline,
    clientUpdates,
    clientErrors,
    clientErrorNames,
    totalUpdates: controlUpdates + clientUpdates,
    totalErrors: controlErrors + clientErrors,
    runningJob,
    lastJob,
  };
}

// ---------- Rendering ----------
function renderAll() {
  renderUpstream();
  const stats = analyzeFleet();
  renderCommandBar(stats);
  renderControlNodes();
  renderClientNodes(stats);
  renderJobs();
}

function renderUpstream() {
  const up = state.upstream;
  const nb = up?.releases?.netbird;
  const db = up?.releases?.dashboard;
  $("#rel-netbird-ver").textContent = nb?.version ? fmtVer(nb.version) : nb?.error ? "查询失败" : "—";
  if (nb?.url) $("#rel-netbird").href = nb.url;
  $("#rel-dashboard-ver").textContent = db?.version ? fmtVer(db.version) : db?.error ? "查询失败" : "—";
  if (db?.url) $("#rel-dashboard").href = db.url;
  $("#upstream-time").textContent = up?.checked_at ? `检测于 ${formatTime(up.checked_at)}` : "";
}

function renderCommandBar(s) {
  const bar = $("#command-bar");
  const iconWrap = $("#cmd-icon");
  const headline = $("#cmd-headline");
  const detail = $("#cmd-detail");
  const jumpBtn = $("#cmd-jump-btn");
  const ctaBtn = $("#btn-upgrade-all");

  let barState = "healthy";
  let iconName = "check";
  jumpBtn.hidden = true;
  jumpBtn.onclick = null;

  if (state.probing && Object.keys(state.probes).length === 0) {
    barState = "probing";
    iconName = "sync";
    headline.textContent = "正在检测全网节点状态…";
    detail.textContent = "并行拉取官方源与 SSH 探测结果";
  } else if (s.runningJob) {
    barState = "running";
    iconName = "sync";
    headline.textContent = `任务执行中：${s.runningJob.title}`;
    detail.textContent = "实时日志流已连接，完成后将自动复检节点";
    jumpBtn.textContent = "查看实时日志";
    jumpBtn.hidden = false;
    jumpBtn.onclick = () => scrollToEl($("#logs-section"));
  } else if (s.totalErrors > 0) {
    barState = "error";
    iconName = "alert";
    const errText = s.clientErrorNames.length
      ? `${s.clientErrorNames.slice(0, 2).join("、")}${s.clientErrorNames.length > 2 ? " 等" : ""}`
      : `${s.totalErrors} 项异常`;
    headline.textContent = `检测到 ${s.totalErrors} 处异常（${errText}）`;
    const parts = [];
    if (s.totalUpdates > 0) {
      parts.push(`另有 ${s.controlUpdates} 项控制中心与 ${s.clientUpdates} 台客户端待更新`);
    } else {
      parts.push("其余已探测节点版本与官方源一致，故障节点版本未知");
    }
    detail.textContent = parts.join(" · ");
    jumpBtn.textContent = s.clientErrors > 0 ? "定位故障节点" : "查看控制中心";
    jumpBtn.hidden = false;
    jumpBtn.onclick = () => {
      if (s.clientErrors > 0) {
        state.clientFilter = "error";
        state.clientQuery = "";
        $("#client-search").value = "";
        renderClientNodes(analyzeFleet());
        scrollToEl($("#sec-clients"));
      } else {
        scrollToEl($("#sec-control"));
      }
    };
  } else if (s.totalUpdates > 0) {
    barState = "updates";
    iconName = "warn";
    headline.textContent = `发现 ${s.totalUpdates} 项可更新版本`;
    detail.textContent = `建议顺序：步骤 1 控制中心（${s.controlUpdates} 项） → 步骤 2 客户端（${s.clientUpdates} 台）`;
  } else if (s.controlNodes.length === 0 && s.clientNodes.length === 0) {
    barState = "healthy";
    iconName = "check";
    headline.textContent = "尚未添加纳管节点";
    detail.textContent = "先在「SSH 密钥」中创建公钥，再点击「添加节点」接入服务器";
  } else {
    barState = "healthy";
    iconName = "check";
    headline.textContent = "全网运行正常，均已为最新版本";
    detail.textContent = "无变更时一键编排将自动跳过，不产生额外备份";
  }

  bar.dataset.state = barState;
  iconWrap.replaceChildren(svgIcon(iconName));

  // Promote One-click Orchestration CTA to primary green only when updates actually exist
  const hasAnyNodes = s.controlNodes.length + s.clientNodes.length > 0;
  ctaBtn.disabled = !hasAnyNodes || Boolean(s.runningJob);
  ctaBtn.className = s.totalUpdates > 0 && !s.runningJob ? "btn btn-primary" : "btn btn-secondary-neutral";

  // Compact telemetry jump buttons
  const ctrlEl = $("#stat-control");
  const cliEl = $("#stat-clients");
  const updEl = $("#stat-updates");
  const jobEl = $("#stat-job");

  if (state.probing && Object.keys(state.probes).length === 0) {
    ctrlEl.textContent = "探测中";
    cliEl.textContent = "探测中";
    updEl.textContent = "—";
    $("#metric-control").dataset.tone = "neutral";
    $("#metric-clients").dataset.tone = "neutral";
    $("#metric-updates").dataset.tone = "neutral";
  } else {
    ctrlEl.textContent = s.controlNodes.length ? `${s.controlRunning}/${s.controlTotal || 4}` : "未配置";
    $("#metric-control").dataset.tone = s.controlErrors > 0 ? "danger" : s.controlNodes.length ? "ok" : "neutral";

    cliEl.textContent = s.clientNodes.length ? `${s.clientOnline}/${s.clientNodes.length}` : "0";
    $("#metric-clients").dataset.tone = s.clientErrors > 0 ? "danger" : s.clientNodes.length ? "ok" : "neutral";

    updEl.textContent = String(s.totalUpdates);
    $("#metric-updates").dataset.tone = s.totalUpdates > 0 ? "warn" : "neutral";
  }

  if (s.runningJob) {
    jobEl.textContent = "执行中";
    $("#metric-job").dataset.tone = "info";
  } else if (s.lastJob) {
    jobEl.textContent = s.lastJob.status === "success" ? "上次成功" : "上次失败";
    $("#metric-job").dataset.tone = s.lastJob.status === "success" ? "ok" : "danger";
  } else {
    jobEl.textContent = "空闲";
    $("#metric-job").dataset.tone = "neutral";
  }
}

function renderControlNodes() {
  const root = $("#control-nodes-root");
  root.replaceChildren();
  const controlNodes = state.nodes.filter((n) => n.roles.includes("control_center"));
  if (controlNodes.length === 0) {
    root.append(el("div", { class: "empty-card muted", text: "尚未配置控制中心节点，请点击右上角「添加节点」。" }));
    return;
  }

  for (const node of controlNodes) {
    const cc = node.control_center || {};
    const wrap = state.probes[node.id];
    const probe = wrap?.control_center;
    const probeErr = wrap?.error;
    const modeLabel = cc.image_mode === "registry_proxy"
      ? `Registry 反代 (${cc.registry_proxy})`
      : "官方镜像流式推送";
    const isDual = node.roles.includes("client");
    const sel = getControlSelection(node);
    const sshTest = state.sshTests[node.id];

    let nodeHasUpdates = false;
    const matrix = el("div", { class: "svc-matrix" });

    for (const svc of ALL_CONTROL_SERVICES) {
      const cur = probe?.services?.[svc];
      const up = state.upstream?.images?.[svc];
      const curVer = fmtVer(cur?.container_version || cur?.image_version);
      const upVer = up?.version ? fmtVer(up.version) : up?.error ? "查询失败" : "—";
      const stateText = cur?.container_state || (state.probing ? "探测中" : "待探测");
      const isRunning = stateText === "running";
      const hasUpdate =
        cc.image_mode === "controller_push" &&
        Boolean(up?.config_digest && cur?.image_id && cur.image_id !== up.config_digest);
      const isUpToDate =
        cc.image_mode === "controller_push" &&
        Boolean(up?.config_digest && cur?.image_id && cur.image_id === up.config_digest && isRunning);
      if (hasUpdate) nodeHasUpdates = true;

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
      if (!cur) badge = statusBadge(state.probing ? "探测中" : "待探测", "neutral");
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

      const cellClass = `svc-cell${!isRunning && cur ? " has-error" : hasUpdate ? " has-update" : ""}`;
      matrix.append(
        el("div", { class: cellClass }, [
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
        upgradeBtn.className = nodeHasUpdates || sel.force ? "btn btn-primary" : "btn btn-secondary-neutral";
      },
    });
    const forceLabel = el(
      "label",
      {
        class: `inline-check risk-check${sel.force ? " is-active" : ""}`,
        title: "即使镜像摘要相同，也会重新推送/拉取并重建容器且生成新备份",
      },
      [forceCb, el("span", { text: "强制重新推送/重建" })]
    );

    const upgradeBtn = el("button", {
      type: "button",
      class: nodeHasUpdates || sel.force ? "btn btn-primary" : "btn btn-secondary-neutral",
      text: "更新控制中心",
      onclick: async () => {
        const services = ALL_CONTROL_SERVICES.filter((svc) => sel.services.has(svc));
        if (!services.length) {
          toast("请至少勾选一个组件", true);
          return;
        }
        const notes = [];
        if (sel.force) {
          notes.push("已勾选「强制重新推送/重建」：即使镜像未变化，也会重新推送镜像、重建所选容器并生成新备份（可能造成数秒服务闪断）。");
        } else {
          notes.push("如无镜像变更将自动跳过，不产生额外传输与备份。");
        }
        if (sel.allowSkew) {
          notes.push("已勾选「允许核心组件版本差异」：将跳过防版本撕裂校验。");
        }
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
              body: {
                node_id: node.id,
                services,
                allow_skew: sel.allowSkew,
                force: sel.force,
              },
            });
            toast("控制中心更新任务已启动");
            await refreshJobs();
            openJobStream(job.id, { focusLog: true });
          } catch (err) {
            toast(err.message, true);
          }
        });
      },
    });

    const probeBtn = el("button", {
      type: "button",
      class: "btn btn-sm btn-ghost",
      text: "探测",
      onclick: () => probeSingle(node.id, probeBtn),
    });

    const menuItems = [
      { label: "测试 SSH 连通性", onclick: (trig) => testSingle(node.id, trig) },
      { label: "编辑节点配置", onclick: () => openNodeDialog(node) },
      "sep",
      { label: "删除节点…", danger: true, onclick: () => deleteNodeFlow(node) },
    ];
    const [menuEl] = makeActionMenu(
      `ctrl-menu-${node.id}`,
      `更多控制中心操作：${node.name}`,
      menuItems
    );

    const backupCount = probe?.backups?.length || 0;
    const card = el("article", { class: "panel control-card", id: `ctrl-node-${node.id}` }, [
      el("div", { class: "control-card-head" }, [
        el("div", { class: "node-title-group" }, [
          el("div", { class: "node-title-row" }, [
            el("h3", { text: node.name }),
            metaChip(modeLabel),
            metaChip(cc.platform || "linux/amd64"),
            isDual
              ? metaChip("兼任客户端", null, () => scrollToEl($(`#cli-row-${node.id}`) || $("#sec-clients")))
              : null,
            probeErr ? statusBadge("探测异常", "danger") : null,
          ]),
          el("div", {
            class: "node-meta-line mono",
            text: `${node.ssh.user}@${node.ssh.host}:${node.ssh.port} · ${cc.compose_dir} · 保留 ${cc.backup_keep ?? 7} 份备份（当前 ${backupCount} 份）`,
          }),
        ]),
        el("div", { class: "btn-group" }, [
          probeBtn,
          el("button", { type: "button", class: "btn btn-sm btn-secondary-neutral", text: "回滚备份", onclick: () => openRollbackDialog(node) }),
          menuEl,
        ]),
      ]),
      probeErr
        ? el("div", { class: "control-alert-strip is-danger" }, [
            el("span", { class: "mono", text: `探测失败：${probeErr}` }),
            el("button", { type: "button", class: "btn btn-sm btn-ghost", text: "测试 SSH", onclick: (e) => testSingle(node.id, e.currentTarget) }),
          ])
        : null,
      sshTest
        ? el("div", { class: `control-alert-strip ${sshTest.ok ? "is-neutral" : "is-danger"}` }, [
            el("div", { class: "diag-text" }, [
              el("strong", { text: `${sshTest.summary}（${formatTime(sshTest.testedAt)}）` }),
              el("span", { class: "diag-detail", text: sshTest.details }),
            ]),
            el("div", { class: "diag-actions" }, [
              el("button", { type: "button", class: "btn btn-sm btn-ghost", text: "复制结果", onclick: () => copyText(`${sshTest.summary}: ${sshTest.details}`, "已复制诊断结果") }),
              el("button", { type: "button", class: "btn btn-sm btn-ghost", text: "关闭", onclick: () => { delete state.sshTests[node.id]; renderAll(); } }),
            ]),
          ])
        : null,
      matrix,
      el("div", { class: "control-footer" }, [
        el("div", { class: "control-opts" }, [allowSkewLabel, forceLabel]),
        upgradeBtn,
      ]),
    ]);
    root.append(card);
  }
}

function getClientRowState(node) {
  const wrap = state.probes[node.id];
  const p = wrap?.client;
  const latest = state.upstream?.apt?.[p?.arch]?.latest || state.upstream?.releases?.netbird?.version || "";
  const curVer = p?.cli_version || "";
  const hasUpdate = Boolean(
    (curVer && latest && normVer(curVer) !== normVer(latest)) || p?.version_mismatch
  );
  const isCurrent = Boolean(
    curVer && latest && normVer(curVer) === normVer(latest) && !p.version_mismatch && p.service_active === "active"
  );
  const hasError = Boolean(wrap?.error || (p && p.service_active !== "active"));
  return { wrap, p, latest, curVer, hasUpdate, isCurrent, hasError };
}

function renderClientNodes() {
  const tbody = $("#clients-tbody");
  tbody.replaceChildren();
  const allClients = state.nodes.filter((n) => n.roles.includes("client"));

  // Update filter counts
  let updateCount = 0;
  let errorCount = 0;
  for (const node of allClients) {
    const info = getClientRowState(node);
    if (info.hasUpdate) updateCount++;
    if (info.hasError) errorCount++;
  }
  const setCount = (id, count) => {
    const node = $(id);
    node.textContent = String(count);
    node.classList.toggle("has-items", count > 0);
  };
  setCount("#cnt-filter-all", allClients.length);
  setCount("#cnt-filter-update", updateCount);
  setCount("#cnt-filter-error", errorCount);

  document.querySelectorAll(".filter-chip").forEach((chip) => {
    const active = chip.dataset.clientFilter === state.clientFilter;
    chip.classList.toggle("is-active", active);
    chip.setAttribute("aria-pressed", active ? "true" : "false");
  });

  const q = state.clientQuery.trim().toLowerCase();
  const visible = allClients.filter((node) => {
    const info = getClientRowState(node);
    if (state.clientFilter === "update" && !info.hasUpdate) return false;
    if (state.clientFilter === "error" && !info.hasError) return false;
    if (q) {
      const hay = `${node.name} ${node.id} ${node.ssh.host} ${node.note || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  // Update bulk selection controls
  const selAllCb = $("#clients-select-all");
  const visibleSelected = visible.filter((n) => state.selectedClients.has(n.id)).length;
  selAllCb.checked = visible.length > 0 && visibleSelected === visible.length;
  selAllCb.indeterminate = visibleSelected > 0 && visibleSelected < visible.length;
  selAllCb.disabled = visible.length === 0;

  const selUpgradeBtn = $("#btn-upgrade-selected");
  const totalSelected = state.selectedClients.size;
  selUpgradeBtn.hidden = totalSelected === 0;
  selUpgradeBtn.textContent = `升级已选 (${totalSelected})`;

  if (allClients.length === 0) {
    tbody.append(
      el("tr", {}, el("td", {
        colspan: "9",
        class: "table-empty muted",
        text: "暂无客户端节点，点击右上角「添加节点」接入新机器（目标机无需安装任何脚本）。",
      }))
    );
    return;
  }

  if (visible.length === 0) {
    tbody.append(
      el("tr", {}, el("td", { colspan: "9", class: "table-empty muted" }, [
        el("span", { text: "没有符合当前筛选条件的客户端节点。" }),
        " ",
        el("button", {
          type: "button",
          class: "link-btn",
          text: "清除筛选",
          onclick: () => {
            state.clientFilter = "all";
            state.clientQuery = "";
            $("#client-search").value = "";
            renderClientNodes();
          },
        }),
      ]))
    );
    return;
  }

  for (const node of visible) {
    const cc = node.client || {};
    const { wrap, p, latest, curVer, hasUpdate, isCurrent, hasError } = getClientRowState(node);
    const isDual = node.roles.includes("control_center");
    const sshTest = state.sshTests[node.id];
    const showDiag = Boolean(wrap?.error || sshTest);

    let statusEl;
    if (!p) {
      statusEl = statusBadge(
        wrap?.error ? "探测失败" : state.probing ? "探测中" : "待探测",
        wrap?.error ? "danger" : "neutral"
      );
    } else if (p.service_active !== "active") {
      statusEl = statusBadge(`服务 ${p.service_active}`, "danger");
    } else if (p.version_mismatch) {
      statusEl = statusBadge(`Daemon ${fmtVer(p.daemon_version)}`, "warn");
    } else if (hasUpdate) {
      statusEl = statusBadge("可更新", "warn");
    } else if (isCurrent) {
      statusEl = statusBadge("已最新", "ok");
    } else {
      statusEl = statusBadge("运行中", "info");
    }

    const verCell = el("div", { class: "tabular" }, [
      el("strong", { text: fmtVer(curVer) }),
      p?.daemon_version && p.daemon_version !== p.cli_version
        ? el("div", { class: "small", style: "color: var(--warn)", text: `daemon: ${fmtVer(p.daemon_version)}` })
        : null,
    ]);

    const modeChip = metaChip(cc.download_mode === "direct" ? "海外直连 APT" : "离线推送 · 免代理");

    const rowCb = el("input", {
      type: "checkbox",
      checked: state.selectedClients.has(node.id),
      "aria-label": `选择客户端 ${node.name}`,
      onchange: () => {
        if (rowCb.checked) state.selectedClients.add(node.id);
        else state.selectedClients.delete(node.id);
        renderClientNodes();
      },
    });

    const primaryAction = hasError
      ? el("button", {
          type: "button",
          class: "btn btn-sm btn-secondary-neutral",
          text: "重试探测",
          onclick: (e) => probeSingle(node.id, e.currentTarget),
        })
      : el("button", {
          type: "button",
          class: `btn btn-sm ${hasUpdate ? "btn-primary" : "btn-secondary-neutral"}`,
          text: "升级",
          onclick: async (e) => {
            const btn = e.currentTarget;
            const warns = [];
            if (isDual) warns.push("提示：该主机同时承载【控制中心】，升级期间 NetBird 连接可能短暂闪断。");
            if (!p) warns.push("当前尚未成功探测该节点版本，建议先执行「探测」确认连通性。");
            const verLine = latest ? `当前 ${fmtVer(curVer)} → 目标最新 ${fmtVer(latest)}` : `将检测并升级至官方最新稳定版`;
            const ok = await confirmModal({
              title: `升级客户端：${node.name}`,
              message: `${verLine}\n\n${warns.length ? warns.join("\n") : "若版本已一致将自动跳过。"}`,
              okLabel: "开始升级",
              danger: isDual && !hasUpdate,
            });
            if (!ok) return;
            await setButtonBusy(btn, "启动中…", async () => {
              try {
                const job = await api("/api/jobs/upgrade-client", {
                  method: "POST",
                  body: { node_ids: [node.id] },
                });
                toast(`已启动 ${node.name} 客户端升级`);
                await refreshJobs();
                openJobStream(job.id, { focusLog: true });
              } catch (err) {
                toast(err.message, true);
              }
            });
          },
        });

    const [menuEl] = makeActionMenu(
      `cli-menu-${node.id}`,
      `更多操作：${node.name}`,
      [
        { label: "探测状态", onclick: () => probeSingle(node.id) },
        { label: "测试 SSH 连通性", onclick: () => testSingle(node.id) },
        { label: "编辑节点配置", onclick: () => openNodeDialog(node) },
        "sep",
        { label: "删除节点…", danger: true, onclick: () => deleteNodeFlow(node) },
      ]
    );

    const row = el("tr", { class: `client-row${showDiag ? " has-diag" : ""}`, id: `cli-row-${node.id}` }, [
      el("td", { class: "col-check" }, el("label", { class: "check-hit" }, rowCb)),
      el("th", { scope: "row" }, [
        el("div", { class: "client-name-line" }, [
          el("span", { text: node.name }),
          isDual ? metaChip("含控制中心", null, () => scrollToEl($(`#ctrl-node-${node.id}`) || $("#sec-control"))) : null,
        ]),
        node.note ? el("div", { class: "client-note", text: node.note }) : null,
      ]),
      el("td", { class: "mono small", text: `${node.ssh.user}@${node.ssh.host}:${node.ssh.port}` }),
      el("td", { class: "small col-arch", text: p ? `${p.arch} · ${p.os_id || p.os_pretty || "linux"}` : "—" }),
      el("td", {}, modeChip),
      el("td", {}, verCell),
      el("td", { class: "tabular", text: fmtVer(latest) }),
      el("td", {}, statusEl),
      el("td", { class: "col-actions" }, el("div", { class: "row-actions" }, [
        primaryAction,
        el("button", { type: "button", class: "btn btn-sm btn-ghost", text: "版本/回滚", onclick: () => openClientVerDialog(node) }),
        menuEl,
      ])),
    ]);
    tbody.append(row);

    if (showDiag) {
      const diagStack = el("div", { class: "client-diag-stack" });
      if (wrap?.error) {
        diagStack.append(
          el("div", { class: "diag-box is-danger" }, [
            el("div", { class: "diag-text" }, [
              el("strong", { text: "探测失败原因" }),
              el("span", { class: "diag-detail", text: wrap.error }),
            ]),
            el("div", { class: "diag-actions" }, [
              el("button", { type: "button", class: "btn btn-sm btn-secondary-neutral", text: "测试 SSH", onclick: (e) => testSingle(node.id, e.currentTarget) }),
              el("button", { type: "button", class: "btn btn-sm btn-ghost", text: "复制错误", onclick: () => copyText(wrap.error, "已复制错误信息") }),
            ]),
          ])
        );
      }
      if (sshTest) {
        diagStack.append(
          el("div", { class: `diag-box ${sshTest.ok ? "is-ok" : "is-danger"}` }, [
            el("div", { class: "diag-text" }, [
              el("strong", { text: `${sshTest.summary}（${formatTime(sshTest.testedAt)}）` }),
              el("span", { class: "diag-detail", text: sshTest.details }),
            ]),
            el("div", { class: "diag-actions" }, [
              el("button", { type: "button", class: "btn btn-sm btn-ghost", text: "复制结果", onclick: () => copyText(`${sshTest.summary}: ${sshTest.details}`, "已复制诊断结果") }),
              el("button", { type: "button", class: "btn btn-sm btn-ghost", text: "关闭", onclick: () => { delete state.sshTests[node.id]; renderClientNodes(); } }),
            ]),
          ])
        );
      }
      tbody.append(el("tr", { class: "client-diag-row" }, el("td", { colspan: "9" }, diagStack)));
    }
  }
}

function renderJobs() {
  const ul = $("#jobs-list");
  ul.replaceChildren();
  if (!state.jobs.length) {
    ul.append(el("li", { class: "muted small history-empty", text: "暂无历史任务" }));
    return;
  }
  for (const job of state.jobs) {
    const kindClass =
      job.status === "success" ? "ok" : job.status === "failed" ? "danger" : "info";
    const statusLabel =
      job.status === "success" ? "成功" : job.status === "failed" ? "失败" : "执行中";
    const isActive = state.activeJobId === job.id;
    const dur = formatDuration(job.created_at, job.finished_at);
    const metaText = dur ? `${formatTime(job.created_at)} · ${dur}` : `${formatTime(job.created_at)} · 进行中`;

    const btn = el(
      "button",
      {
        type: "button",
        class: `job-item${isActive ? " active" : ""}`,
        "aria-current": isActive ? "true" : null,
        onclick: () => openJobStream(job.id),
      },
      [
        el("div", { class: "job-item-top" }, [
          el("span", { class: "job-item-title", text: job.title, title: job.title }),
          statusBadge(statusLabel, kindClass),
        ]),
        el("span", { class: "job-item-meta", text: metaText }),
      ]
    );
    ul.append(el("li", {}, btn));
  }
}

async function refreshJobs(triggerBtn = null) {
  const run = async () => {
    try {
      const res = await api("/api/jobs?limit=30");
      state.jobs = res.jobs || [];
      renderJobs();
      renderCommandBar(analyzeFleet());
    } catch (err) {
      toast(err.message, true);
    }
  };
  if (triggerBtn) return setButtonBusy(triggerBtn, "刷新中…", run);
  return run();
}

// ---------- Terminal semantic log rendering & SSE reconnect ----------
function appendLogLine(container, rawLine) {
  const line = document.createElement("div");
  line.className = "log-line";

  const m = rawLine.match(/^(\[\d{2}:\d{2}:\d{2}\]\s*)(.*)$/);
  const body = m ? m[2] : rawLine;

  if (/任务失败|失败:|❌|\[error\]|ERROR|Traceback/i.test(body)) {
    line.classList.add("log-err");
  } else if (/^====|^────|^\[\d+\/\d+\]|^▶ /.test(body)) {
    line.classList.add("log-stage");
  } else if (/升级流程完成|全部完成|🎉|已更新|\[跳过\]|backup-\d{8}/.test(body)) {
    line.classList.add("log-ok");
  } else if (/警告|WARN|重连|中断|回滚/.test(body)) {
    line.classList.add("log-warn");
  } else if (/^\[stderr\]/.test(body)) {
    line.classList.add("log-stderr");
  }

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

function openJobStream(jobId, { focusLog = false, isReconnect = false } = {}) {
  stopSse();
  const isSameJob = isReconnect && state.activeJobId === jobId;
  state.activeJobId = jobId;
  state.activeJobDone = false;
  if (!isSameJob) {
    state.renderedLogCount = 0;
    state.sseRetryCount = 0;
  }

  const meta = state.jobs.find((j) => j.id === jobId);
  $("#log-job-title").textContent = meta ? meta.title : jobId;
  $("#log-job-title").title = meta ? meta.title : jobId;
  $("#btn-reconnect-log").hidden = true;
  setLogStatus(isSameJob ? "重连中" : "连接中", "info");

  const out = $("#log-output");
  if (!isSameJob) {
    out.replaceChildren();
  }
  renderJobs();
  if (focusLog) scrollToEl($("#logs-section"));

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
      if ($("#log-autoscroll").checked) {
        out.scrollTop = out.scrollHeight;
      }
      setLogStatus("执行中", "info");
    } else if (payload.type === "done") {
      state.activeJobDone = true;
      const m = payload.meta || {};
      const ok = m.status === "success";
      setLogStatus(ok ? "成功" : "失败", ok ? "ok" : "danger");
      $("#btn-reconnect-log").hidden = true;
      stopSse();
      refreshJobs();
      if (ok) {
        for (const nid of m.node_ids || []) {
          api(`/api/nodes/${encodeURIComponent(nid)}/probe`, { method: "POST" })
            .then((res) => {
              state.probes[nid] = res;
              renderAll();
            })
            .catch(() => {});
        }
      }
    } else if (payload.type === "error") {
      state.activeJobDone = true;
      appendLogLine(out, `[error] ${payload.message}`);
      setLogStatus("错误", "danger");
      stopSse();
    }
  };

  sse.onerror = async () => {
    if (state.sse !== sse || state.activeJobDone) return;
    sse.close();
    state.sse = null;

    // First verify whether the job already finished while the network blipped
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
      // Fall through to retry
    }

    if (state.sseRetryCount < SSE_RETRY_DELAYS.length) {
      const delay = SSE_RETRY_DELAYS[state.sseRetryCount];
      state.sseRetryCount++;
      setLogStatus(`连接中断 · 重连中 (${state.sseRetryCount}/${SSE_RETRY_DELAYS.length})`, "warn");
      clearTimeout(state.sseRetryTimer);
      state.sseRetryTimer = setTimeout(() => {
        if (state.activeJobId === jobId && !state.activeJobDone) {
          openJobStream(jobId, { isReconnect: true });
        }
      }, delay);
    } else {
      setLogStatus("连接已断开", "warn");
      $("#btn-reconnect-log").hidden = false;
    }
  };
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
            k.public_key
              ? el("button", {
                  type: "button",
                  class: "btn btn-sm btn-ghost",
                  text: "复制公钥",
                  onclick: () => copyText(k.public_key, "公钥已复制"),
                })
              : null,
            authCmd
              ? el("button", {
                  type: "button",
                  class: "btn btn-sm btn-secondary-neutral",
                  text: "复制授权命令",
                  onclick: () => copyText(authCmd, "已复制 authorized_keys 写入命令"),
                })
              : null,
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

function openRollbackDialog(node) {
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
    sel.append(
      el("option", {
        value: b.timestamp,
        text: `${b.timestamp} [${svcsNote}]${dataNote}`,
        disabled: !b.services?.length,
      })
    );
  }
  $("#rb-restore-data").checked = false;
  syncRollbackDataOption();
  $("#rollback-dialog").showModal();
}

// ---------- Client Version / Rollback Dialog ----------
function openClientVerDialog(node) {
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
      sel.append(el("option", { value: item.version, text: `${fmtVer(item.version)} (${formatBytes(item.size)})` }));
    }
  } else {
    sel.append(el("option", { value: "", text: "暂未获取到 APT 版本列表，请在下方手动输入" }));
  }
  $("#cv-custom").value = "";
  $("#cv-force").checked = false;
  $("#client-ver-dialog").showModal();
}

// ---------- Event bindings ----------
function bindEvents() {
  // Password reveal toggle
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
        await api("/api/auth/login", {
          method: "POST",
          body: { password: $("#login-password").value },
        });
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

  $("#btn-refresh").addEventListener("click", (e) =>
    setButtonBusy(e.currentTarget, "刷新中…", async () => {
      await loadAll(true);
      toast("已完成全网版本与状态检测");
    })
  );

  $("#btn-keys").addEventListener("click", openKeysDialog);
  $("#btn-add-node").addEventListener("click", () => openNodeDialog(null));
  $("#n-key-manage-btn").addEventListener("click", () => {
    $("#node-dialog").close();
    openKeysDialog();
  });
  $("#node-delete-btn").addEventListener("click", async () => {
    const node = state.nodes.find((n) => n.id === state.editingNodeId);
    if (!node) return;
    const deleted = await deleteNodeFlow(node);
    if (deleted) $("#node-dialog").close();
  });

  $("#btn-refresh-jobs").addEventListener("click", (e) => refreshJobs(e.currentTarget));
  $("#btn-reconnect-log").addEventListener("click", () => {
    if (state.activeJobId) openJobStream(state.activeJobId, { isReconnect: true });
  });

  // Command bar telemetry jump actions
  $("#metric-control").addEventListener("click", () => scrollToEl($("#sec-control")));
  $("#metric-clients").addEventListener("click", () => {
    const stats = analyzeFleet();
    if (stats.clientErrors > 0) {
      state.clientFilter = "error";
      state.clientQuery = "";
      $("#client-search").value = "";
      renderClientNodes();
    }
    scrollToEl($("#sec-clients"));
  });
  $("#metric-updates").addEventListener("click", () => {
    const stats = analyzeFleet();
    if (stats.controlUpdates > 0) scrollToEl($("#sec-control"));
    else if (stats.clientUpdates > 0) {
      state.clientFilter = "update";
      renderClientNodes();
      scrollToEl($("#sec-clients"));
    } else {
      scrollToEl($("#sec-control"));
    }
  });
  $("#metric-job").addEventListener("click", () => scrollToEl($("#logs-section")));

  // Filters, search & bulk select
  document.querySelectorAll(".filter-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      state.clientFilter = chip.dataset.clientFilter;
      renderClientNodes();
    });
  });

  $("#client-search").addEventListener("input", (e) => {
    state.clientQuery = e.target.value;
    renderClientNodes();
  });

  $("#clients-select-all").addEventListener("change", (e) => {
    const q = state.clientQuery.trim().toLowerCase();
    const visible = state.nodes
      .filter((n) => n.roles.includes("client"))
      .filter((node) => {
        const info = getClientRowState(node);
        if (state.clientFilter === "update" && !info.hasUpdate) return false;
        if (state.clientFilter === "error" && !info.hasError) return false;
        if (q) {
          const hay = `${node.name} ${node.id} ${node.ssh.host} ${node.note || ""}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
    for (const n of visible) {
      if (e.target.checked) state.selectedClients.add(n.id);
      else state.selectedClients.delete(n.id);
    }
    renderClientNodes();
  });

  $("#btn-upgrade-all").addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const stats = analyzeFleet();
    const ok = await confirmModal({
      title: "一键编排升级",
      message: `将按顺序执行：\n1) 升级控制中心（${stats.controlNodes.length} 个节点）并通过健康检查\n2) 顺序升级全部客户端（${stats.clientNodes.length} 台，国内机免代理离线推送）\n\n若控制中心阶段失败，会自动中止后续客户端升级；无变更节点会自动跳过。`,
      okLabel: "开始编排升级",
    });
    if (!ok) return;
    await setButtonBusy(btn, "启动中…", async () => {
      try {
        const job = await api("/api/jobs/upgrade-all", { method: "POST", body: {} });
        toast("一键编排任务已启动");
        await refreshJobs();
        openJobStream(job.id, { focusLog: true });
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
      title: `升级已选客户端（${ids.length} 台）`,
      message: `目标节点：${names.join("、")}\n\n将按顺序升级至官方最新稳定版（已是最新会自动跳过）。`,
      okLabel: "开始升级",
    });
    if (!ok) return;
    await setButtonBusy(e.currentTarget, "启动中…", async () => {
      try {
        const job = await api("/api/jobs/upgrade-client", { method: "POST", body: { node_ids: ids } });
        toast(`已启动 ${ids.length} 台客户端升级`);
        state.selectedClients.clear();
        renderClientNodes();
        await refreshJobs();
        openJobStream(job.id, { focusLog: true });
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
        openJobStream(job.id, { focusLog: true });
      } catch (err) {
        toast(err.message, true);
      }
    });
  });

  $("#btn-copy-log").addEventListener("click", () =>
    copyText($("#log-output").textContent || "", "日志已复制")
  );

  $("#btn-clear-log").addEventListener("click", () => {
    $("#log-output").replaceChildren(
      el("div", {
        class: "log-placeholder",
        text: "已清屏。点击右侧「任务历史」中的任意任务即可重新载入完整日志。",
      })
    );
  });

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
      const existingNode = state.editingNodeId
        ? state.nodes.find((n) => n.id === state.editingNodeId)
        : null;
      payload.control_center = {
        compose_dir: $("#n-compose-dir").value.trim(),
        stack_name: $("#n-stack-name").value.trim(),
        data_dir: $("#n-data-dir").value.trim(),
        backup_dir: $("#n-backup-dir").value.trim(),
        backup_keep: Number($("#n-backup-keep").value),
        services: existingNode?.control_center?.services?.length
          ? existingNode.control_center.services
          : ALL_CONTROL_SERVICES,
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
        openJobStream(job.id, { focusLog: true });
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
          body: {
            node_ids: [state.clientVerNodeId],
            target_version: targetVer,
            force: $("#cv-force").checked,
          },
        });
        $("#client-ver-dialog").close();
        toast(`已启动切换至 ${fmtVer(targetVer)}`);
        await refreshJobs();
        openJobStream(job.id, { focusLog: true });
      } catch (err) {
        $("#cv-form-error").textContent = err.message;
        $("#cv-form-error").hidden = false;
      }
    });
  });

  // Lightweight keyboard shortcuts (ignored inside form inputs / open dialogs)
  document.addEventListener("keydown", (e) => {
    if ($("#app-view").hidden) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (document.querySelector("dialog[open]")) return;
    const tag = e.target.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.target.isContentEditable) {
      return;
    }
    if (e.key === "/") {
      e.preventDefault();
      $("#client-search").focus();
    } else if (e.key === "r" || e.key === "R") {
      e.preventDefault();
      $("#btn-refresh").click();
    } else if (e.key === "l" || e.key === "L") {
      e.preventDefault();
      scrollToEl($("#logs-section"));
    }
  });
}

// ---------- Boot ----------
async function boot() {
  initDialogs();
  initFormValidation();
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
