// NetBird 更新台 v2 — Vanilla ES module frontend (no build step, LAN-offline friendly)

const ALL_CONTROL_SERVICES = ["management", "dashboard", "signal", "relay"];

const state = {
  authEnabled: false,
  nodes: [],
  keys: [],
  upstream: null,
  probes: {},
  jobs: [],
  activeJobId: null,
  sse: null,
  editingNodeId: null,
  rollbackNodeId: null,
  clientVerNodeId: null,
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

function toast(message, isError = false) {
  const root = $("#toast-root");
  const item = el("div", { class: `toast${isError ? " toast-error" : ""}`, text: message });
  root.append(item);
  setTimeout(() => item.remove(), isError ? 5200 : 3200);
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

function normVer(v) {
  return (v || "").trim().replace(/^v/, "");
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

// ---------- Modern Web Guidance: Dialog light-dismiss fallback & returnValue reset ----------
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

// ---------- Modern Web Guidance: Form validation ARIA sync & fallback ----------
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
    if (supportsUserInvalid) return input.matches(":user-invalid");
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

  const updateFallback = (input, eventType) => {
    if (supportsUserInvalid || !input.checkValidity) return;
    const st = dirty.get(input) || { interacted: false, blurred: false };
    if (eventType === "invalid") {
      st.interacted = true;
      st.blurred = true;
    } else if (eventType === "blur") {
      st.blurred = true;
    } else if (eventType === "input" || eventType === "change") {
      st.interacted = true;
    }
    dirty.set(input, st);
    if ((st.interacted && st.blurred) || eventType === "invalid") {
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
    updateFallback(e.target, "input");
    if (e.target.hasAttribute("aria-invalid")) syncAria(e.target);
  });
  document.addEventListener(
    "change",
    (e) => {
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

// ---------- Auth views ----------
function showLogin() {
  if (state.sse) {
    state.sse.close();
    state.sse = null;
  }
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
    const [nodesRes, keysRes, jobsRes] = await Promise.all([
      api("/api/nodes"),
      api("/api/keys"),
      api("/api/jobs?limit=30"),
    ]);
    state.nodes = nodesRes.nodes || [];
    state.keys = keysRes.keys || [];
    state.jobs = jobsRes.jobs || [];
    renderAll();

    // Load upstream and probe concurrently without blocking initial paint
    const [upRes, probeRes] = await Promise.allSettled([
      api(`/api/upstream?refresh=${refreshUpstream ? 1 : 0}`),
      api("/api/probe"),
    ]);
    if (upRes.status === "fulfilled") state.upstream = upRes.value;
    else toast(`查询官方版本失败: ${upRes.reason?.message || upRes.reason}`, true);

    if (probeRes.status === "fulfilled") state.probes = probeRes.value.probes || {};
    else toast(`探测节点状态失败: ${probeRes.reason?.message || probeRes.reason}`, true);

    renderAll();

    if (!state.activeJobId && state.jobs.length > 0) {
      const running = state.jobs.find((j) => j.status === "running");
      openJobStream((running || state.jobs[0]).id);
    }
  } catch (err) {
    if (err.message !== "登录已过期，请重新登录") {
      toast(err.message, true);
    }
  }
}

async function probeSingle(nodeId) {
  try {
    toast(`正在探测 ${nodeId}...`);
    const res = await api(`/api/nodes/${encodeURIComponent(nodeId)}/probe`, { method: "POST" });
    state.probes[nodeId] = res;
    renderAll();
    toast(res.error ? `探测完成（有警告）: ${res.error}` : `节点 ${nodeId} 探测完成`, Boolean(res.error));
  } catch (err) {
    toast(err.message, true);
  }
}

async function testSingle(nodeId) {
  try {
    const res = await api(`/api/nodes/${encodeURIComponent(nodeId)}/test`, { method: "POST" });
    if (!res.ok) {
      toast(`SSH 测试失败: ${res.error}`, true);
      return;
    }
    const missing = Object.entries(res.deps || {})
      .filter(([, ok]) => !ok)
      .map(([k]) => k);
    toast(
      `SSH 连通（${res.user}, ${res.arch}, sudo=${res.sudo_ok}）` +
        (missing.length ? `；缺少: ${missing.join(",")}` : ""),
      false
    );
  } catch (err) {
    toast(err.message, true);
  }
}

// ---------- Rendering ----------
function renderAll() {
  renderUpstream();
  renderSummary();
  renderControlNodes();
  renderClientNodes();
  renderJobs();
}

function renderUpstream() {
  const up = state.upstream;
  const nb = up?.releases?.netbird;
  const db = up?.releases?.dashboard;
  $("#rel-netbird-ver").textContent = nb?.version || (nb?.error ? "查询失败" : "—");
  if (nb?.url) $("#rel-netbird").href = nb.url;
  $("#rel-dashboard-ver").textContent = db?.version || (db?.error ? "查询失败" : "—");
  if (db?.url) $("#rel-dashboard").href = db.url;
  $("#upstream-time").textContent = up?.checked_at ? `检测于 ${formatTime(up.checked_at)}` : "";
}

function countUpdates() {
  let controlUpdates = 0;
  let clientUpdates = 0;
  let controlRunning = 0;
  let controlTotal = 0;
  let clientOnline = 0;

  const controlNodes = state.nodes.filter((n) => n.roles.includes("control_center"));
  const clientNodes = state.nodes.filter((n) => n.roles.includes("client"));

  for (const node of controlNodes) {
    const p = state.probes[node.id]?.control_center;
    if (!p) continue;
    for (const svc of node.control_center?.services || ALL_CONTROL_SERVICES) {
      controlTotal++;
      const cur = p.services?.[svc];
      if (cur?.container_state === "running") controlRunning++;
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

  for (const node of clientNodes) {
    const p = state.probes[node.id]?.client;
    if (!p) continue;
    if (p.service_active === "active") clientOnline++;
    const latest = state.upstream?.apt?.[p.arch]?.latest || state.upstream?.releases?.netbird?.version;
    if (latest && p.cli_version && normVer(p.cli_version) !== normVer(latest)) {
      clientUpdates++;
    } else if (p.version_mismatch) {
      clientUpdates++;
    }
  }

  return {
    controlNodes,
    clientNodes,
    controlRunning,
    controlTotal,
    clientOnline,
    controlUpdates,
    clientUpdates,
  };
}

function renderSummary() {
  const s = countUpdates();
  $("#stat-control").textContent = s.controlNodes.length ? `${s.controlRunning}/${s.controlTotal || 4}` : "未配置";
  $("#stat-control-sub").textContent = s.controlNodes.length
    ? `${s.controlNodes.length} 个控制中心节点 · ${s.controlUpdates} 项待更新`
    : "点击「添加节点」配置";

  $("#stat-clients").textContent = s.clientNodes.length ? `${s.clientOnline}/${s.clientNodes.length}` : "0";
  $("#stat-clients-sub").textContent = s.clientNodes.length
    ? `在线 · ${s.clientUpdates} 台待更新`
    : "尚无客户端节点";

  const totalUpd = s.controlUpdates + s.clientUpdates;
  $("#stat-updates").textContent = String(totalUpd);
  $("#stat-updates-sub").textContent = totalUpd > 0 ? "建议先更新控制中心" : "全部已是最新";

  const running = state.jobs.find((j) => j.status === "running");
  if (running) {
    $("#stat-job").textContent = "执行中";
    $("#stat-job-sub").textContent = running.title;
  } else if (state.jobs.length > 0) {
    const last = state.jobs[0];
    $("#stat-job").textContent = last.status === "success" ? "上次成功" : "上次失败";
    $("#stat-job-sub").textContent = last.title;
  } else {
    $("#stat-job").textContent = "空闲";
    $("#stat-job-sub").textContent = "就绪";
  }
}

function pill(text, kind = "neutral") {
  return el("span", { class: `pill pill-${kind}`, text });
}

function renderControlNodes() {
  const root = $("#control-nodes-root");
  root.innerHTML = "";
  const controlNodes = state.nodes.filter((n) => n.roles.includes("control_center"));
  if (controlNodes.length === 0) {
    root.append(el("div", { class: "empty-card muted", text: "尚未配置控制中心节点，请点击右上角「添加节点」。" }));
    return;
  }

  for (const node of controlNodes) {
    const cc = node.control_center || {};
    const probe = state.probes[node.id]?.control_center;
    const probeErr = state.probes[node.id]?.error;
    const modeLabel = cc.image_mode === "registry_proxy"
      ? `Registry 反代 (${cc.registry_proxy})`
      : "官方镜像流式推送";

    const selectedSet = new Set(cc.services || ALL_CONTROL_SERVICES);
    const svcChecks = [];

    const svcGrid = el("div", { class: "svc-grid" });
    for (const svc of ALL_CONTROL_SERVICES) {
      const cur = probe?.services?.[svc];
      const up = state.upstream?.images?.[svc];
      const curVer = cur?.container_version || cur?.image_version || "—";
      const upVer = up?.version || (up?.error ? "查询失败" : "—");
      const stateText = cur?.container_state || "待探测";
      const isRunning = stateText === "running";
      const hasUpdate =
        cc.image_mode === "controller_push" &&
        Boolean(up?.config_digest && cur?.image_id && cur.image_id !== up.config_digest);
      const isUpToDate =
        cc.image_mode === "controller_push" &&
        Boolean(up?.config_digest && cur?.image_id && cur.image_id === up.config_digest && isRunning);

      const checkbox = el("input", { type: "checkbox", checked: selectedSet.has(svc), value: svc });
      svcChecks.push(checkbox);

      let badge;
      if (!cur) badge = pill("待探测", "neutral");
      else if (!isRunning) badge = pill(stateText, "danger");
      else if (hasUpdate) badge = pill("可更新", "warn");
      else if (isUpToDate) badge = pill("已最新", "ok");
      else badge = pill("运行中", "info");

      const digestNote = up?.config_digest
        ? `官方摘要: ${up.config_digest.slice(7, 19)}`
        : up?.error
        ? `查询错误: ${up.error}`
        : "";

      svcGrid.append(
        el("div", { class: `svc-card${hasUpdate ? " has-update" : ""}` }, [
          el("div", { class: "svc-top" }, [
            el("label", { class: "svc-check" }, [checkbox, svc]),
            badge,
          ]),
          el("div", { class: "svc-versions" }, [
            el("span", { class: "svc-cur", text: curVer }),
            el("span", { class: "svc-target", text: `最新 ${upVer}` }),
          ]),
          el("div", { class: "svc-meta mono", text: digestNote || `容器: ${cur?.container_name || `netbird-${svc}`}` }),
        ])
      );
    }

    const allowSkewCb = el("input", { type: "checkbox" });
    const forceCb = el("input", { type: "checkbox" });
    const backupCount = probe?.backups?.length || 0;

    const card = el("article", { class: "control-card" }, [
      el("div", { class: "control-card-head" }, [
        el("div", { class: "node-title-group" }, [
          el("div", { class: "node-title-row" }, [
            el("h3", { text: node.name }),
            pill(modeLabel, "info"),
            pill(cc.platform || "linux/amd64", "neutral"),
            probeErr ? pill("探测警告", "warn") : null,
          ]),
          el("div", {
            class: "muted small mono",
            text: `${node.ssh.user}@${node.ssh.host}:${node.ssh.port} · ${cc.compose_dir} · 保留 ${cc.backup_keep ?? 7} 份备份（当前 ${backupCount} 份）`,
          }),
        ]),
        el("div", { class: "btn-group" }, [
          el("button", { type: "button", class: "btn btn-sm btn-ghost", text: "测试 SSH", onclick: () => testSingle(node.id) }),
          el("button", { type: "button", class: "btn btn-sm btn-ghost", text: "探测", onclick: () => probeSingle(node.id) }),
          el("button", { type: "button", class: "btn btn-sm btn-ghost", text: "编辑", onclick: () => openNodeDialog(node) }),
          el("button", { type: "button", class: "btn btn-sm btn-danger", text: "回滚备份", onclick: () => openRollbackDialog(node) }),
        ]),
      ]),
      probeErr ? el("div", { class: "inline-alert inline-alert-warn small", text: probeErr }) : null,
      svcGrid,
      el("div", { class: "control-footer" }, [
        el("div", { class: "control-opts small" }, [
          el("label", { class: "inline-check" }, [allowSkewCb, "允许核心组件版本差异"]),
          el("label", { class: "inline-check" }, [forceCb, "强制重新推送/重建"]),
        ]),
        el("button", {
          type: "button",
          class: "btn btn-primary",
          text: "更新控制中心",
          onclick: async () => {
            const services = svcChecks.filter((c) => c.checked).map((c) => c.value);
            if (!services.length) {
              toast("请至少勾选一个组件", true);
              return;
            }
            const ok = await confirmModal({
              title: `更新控制中心：${node.name}`,
              message: `将检查并更新以下组件：${services.join("、")}。如无变更会自动跳过且不产生备份。`,
              okLabel: "开始更新",
            });
            if (!ok) return;
            try {
              const job = await api("/api/jobs/upgrade-control", {
                method: "POST",
                body: {
                  node_id: node.id,
                  services,
                  allow_skew: allowSkewCb.checked,
                  force: forceCb.checked,
                },
              });
              toast("控制中心更新任务已启动");
              await refreshJobs();
              openJobStream(job.id);
            } catch (err) {
              toast(err.message, true);
            }
          },
        }),
      ]),
    ]);
    root.append(card);
  }
}

function renderClientNodes() {
  const tbody = $("#clients-tbody");
  tbody.innerHTML = "";
  const clientNodes = state.nodes.filter((n) => n.roles.includes("client"));
  if (clientNodes.length === 0) {
    tbody.append(el("tr", {}, el("td", { colspan: "8", class: "table-empty muted", text: "暂无客户端节点，点击「添加节点」接入新机器（无需在目标机放置任何脚本）。" })));
    return;
  }

  for (const node of clientNodes) {
    const cc = node.client || {};
    const pWrap = state.probes[node.id];
    const p = pWrap?.client;
    const latest = state.upstream?.apt?.[p?.arch]?.latest || state.upstream?.releases?.netbird?.version || "—";
    const curVer = p?.cli_version || "—";
    const hasUpdate = Boolean(p?.cli_version && latest !== "—" && normVer(p.cli_version) !== normVer(latest));
    const isCurrent = Boolean(p?.cli_version && latest !== "—" && normVer(p.cli_version) === normVer(latest) && !p.version_mismatch && p.service_active === "active");

    let statusEl;
    if (!p) statusEl = pill(pWrap?.error ? "探测失败" : "待探测", pWrap?.error ? "danger" : "neutral");
    else if (p.service_active !== "active") statusEl = pill(`服务 ${p.service_active}`, "danger");
    else if (p.version_mismatch) statusEl = pill(`Daemon ${p.daemon_version}`, "warn");
    else if (hasUpdate) statusEl = pill("可更新", "warn");
    else if (isCurrent) statusEl = pill("已最新", "ok");
    else statusEl = pill("运行中", "info");

    const verCell = el("div", { class: "tabular" }, [
      el("strong", { text: curVer }),
      p?.daemon_version && p.daemon_version !== p.cli_version
        ? el("div", { class: "small", style: "color: var(--warn)", text: `daemon: ${p.daemon_version}` })
        : null,
    ]);

    const modePill = cc.download_mode === "direct"
      ? pill("海外直连 APT", "info")
      : pill("离线推送 (免代理)", "ok");

    const row = el("tr", {}, [
      el("th", { scope: "row" }, [
        el("div", { text: node.name }),
        node.note ? el("div", { class: "small muted", text: node.note }) : null,
      ]),
      el("td", { class: "mono small", text: `${node.ssh.user}@${node.ssh.host}:${node.ssh.port}` }),
      el("td", { class: "small", text: p ? `${p.arch} · ${p.os_id || p.os_pretty || "linux"}` : "—" }),
      el("td", {}, modePill),
      el("td", {}, verCell),
      el("td", { class: "tabular", text: latest }),
      el("td", {}, statusEl),
      el("td", {}, el("div", { class: "row-actions" }, [
        el("button", { type: "button", class: "btn btn-sm btn-ghost", text: "探测", onclick: () => probeSingle(node.id) }),
        el("button", {
          type: "button",
          class: "btn btn-sm btn-secondary",
          text: "升级",
          onclick: async () => {
            try {
              const job = await api("/api/jobs/upgrade-client", {
                method: "POST",
                body: { node_ids: [node.id] },
              });
              toast(`已启动 ${node.name} 客户端升级`);
              await refreshJobs();
              openJobStream(job.id);
            } catch (err) {
              toast(err.message, true);
            }
          },
        }),
        el("button", { type: "button", class: "btn btn-sm btn-ghost", text: "版本/回滚", onclick: () => openClientVerDialog(node) }),
        el("button", { type: "button", class: "btn btn-sm btn-ghost", text: "编辑", onclick: () => openNodeDialog(node) }),
        el("button", {
          type: "button",
          class: "btn btn-sm btn-danger",
          text: "删除",
          onclick: async () => {
            const ok = await confirmModal({
              title: "删除节点",
              message: `确定从更新台移除节点「${node.name}」（${node.id}）吗？不会影响目标机上的 NetBird。`,
              okLabel: "删除",
              danger: true,
            });
            if (!ok) return;
            try {
              await api(`/api/nodes/${encodeURIComponent(node.id)}`, { method: "DELETE" });
              delete state.probes[node.id];
              toast(`已移除节点 ${node.name}`);
              await loadAll(false);
            } catch (err) {
              toast(err.message, true);
            }
          },
        }),
      ])),
    ]);
    tbody.append(row);
  }
}

function renderJobs() {
  const ul = $("#jobs-list");
  ul.innerHTML = "";
  if (!state.jobs.length) {
    ul.append(el("li", { class: "muted small history-empty", text: "暂无历史任务" }));
    return;
  }
  for (const job of state.jobs) {
    const kindClass =
      job.status === "success" ? "ok" : job.status === "failed" ? "danger" : "info";
    const statusLabel =
      job.status === "success" ? "成功" : job.status === "failed" ? "失败" : "执行中";
    const btn = el(
      "button",
      {
        type: "button",
        class: `job-item${state.activeJobId === job.id ? " active" : ""}`,
        onclick: () => openJobStream(job.id),
      },
      [
        el("div", { class: "job-item-top" }, [
          el("span", { class: "job-item-title", text: job.title }),
          pill(statusLabel, kindClass),
        ]),
        el("span", { class: "muted small mono", text: `${formatTime(job.created_at)} · ${job.id}` }),
      ]
    );
    ul.append(el("li", {}, btn));
  }
}

async function refreshJobs() {
  try {
    const res = await api("/api/jobs?limit=30");
    state.jobs = res.jobs || [];
    renderJobs();
    renderSummary();
  } catch (err) {
    toast(err.message, true);
  }
}

function openJobStream(jobId) {
  if (state.sse) {
    state.sse.close();
    state.sse = null;
  }
  state.activeJobId = jobId;
  const meta = state.jobs.find((j) => j.id === jobId);
  $("#log-job-title").textContent = meta ? meta.title : jobId;
  const pillEl = $("#log-status-pill");
  pillEl.className = "pill pill-info";
  pillEl.textContent = "连接中";

  const out = $("#log-output");
  out.textContent = "";
  renderJobs();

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
      out.textContent += payload.line + "\n";
      if ($("#log-autoscroll").checked) {
        out.scrollTop = out.scrollHeight;
      }
      pillEl.className = "pill pill-info";
      pillEl.textContent = "执行中";
    } else if (payload.type === "done") {
      const m = payload.meta || {};
      const ok = m.status === "success";
      pillEl.className = `pill pill-${ok ? "ok" : "danger"}`;
      pillEl.textContent = ok ? "成功" : "失败";
      sse.close();
      if (state.sse === sse) state.sse = null;
      refreshJobs();
      if (ok) {
        // Re-probe affected nodes quietly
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
      out.textContent += `[error] ${payload.message}\n`;
      pillEl.className = "pill pill-danger";
      pillEl.textContent = "错误";
      sse.close();
      if (state.sse === sse) state.sse = null;
    }
  };

  sse.onerror = () => {
    if (state.sse === sse) {
      sse.close();
      state.sse = null;
    }
  };
}

// ---------- Node Dialog ----------
function populateKeySelect(selected) {
  const sel = $("#n-key");
  sel.innerHTML = "";
  if (!state.keys.length) {
    sel.append(el("option", { value: "", text: "请先在「SSH 密钥」中生成或导入密钥" }));
    return;
  }
  for (const k of state.keys) {
    const opt = el("option", { value: k.name, text: `${k.name}${k.fingerprint ? ` (${k.fingerprint.slice(0, 18)})` : ""}` });
    if (k.name === selected) opt.selected = true;
    sel.append(opt);
  }
}

function syncNodeDialogSections() {
  $("#fs-control").hidden = !$("#n-role-control").checked;
  $("#fs-client").hidden = !$("#n-role-client").checked;
  $("#wrap-registry-proxy").hidden = $("#n-image-mode").value !== "registry_proxy";
}

function openNodeDialog(node = null) {
  state.editingNodeId = node ? node.id : null;
  $("#node-dialog-title").textContent = node ? `编辑节点：${node.name}` : "添加节点";
  $("#node-form-error").hidden = true;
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
  $("#n-compose-dir").value = cc.compose_dir || "/opt/netbird";
  $("#n-stack-name").value = cc.stack_name || "netbird";
  $("#n-data-dir").value = cc.data_dir || "/opt/netbird/management";
  $("#n-backup-dir").value = cc.backup_dir || "/opt/netbird/backups";
  $("#n-backup-keep").value = cc.backup_keep ?? 7;
  $("#n-platform").value = cc.platform || "linux/amd64";
  $("#n-image-mode").value = cc.image_mode || "controller_push";
  $("#n-registry-proxy").value = cc.registry_proxy || "";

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
  root.innerHTML = "";
  if (!state.keys.length) {
    root.append(el("div", { class: "muted small", text: "暂无托管 SSH 密钥，请在下方生成或导入。" }));
    return;
  }
  for (const k of state.keys) {
    const usedText = k.referenced_by?.length ? `引用节点: ${k.referenced_by.join(", ")}` : "未被引用";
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
                  onclick: async () => {
                    try {
                      await navigator.clipboard.writeText(k.public_key);
                      toast("公钥已复制");
                    } catch {
                      toast("复制失败，请手动选中复制", true);
                    }
                  },
                })
              : null,
            el("button", {
              type: "button",
              class: "btn btn-sm btn-danger",
              text: "删除",
              disabled: Boolean(k.referenced_by?.length),
              onclick: async () => {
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
            }),
          ]),
        ]),
        k.fingerprint ? el("div", { class: "muted small mono", text: k.fingerprint }) : null,
        k.public_key ? el("div", { class: "key-pub", text: k.public_key }) : null,
      ])
    );
  }
}

async function openKeysDialog() {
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
function openRollbackDialog(node) {
  const probe = state.probes[node.id]?.control_center;
  const backups = probe?.backups || [];
  if (!backups.length) {
    toast("暂未检测到历史备份标签（请先探测或执行过一次更新）", true);
    return;
  }
  state.rollbackNodeId = node.id;
  $("#rb-desc").textContent = `节点：${node.name}（${node.ssh.host}）`;
  const sel = $("#rb-ts");
  sel.innerHTML = "";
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
  $("#rb-data-warn").hidden = true;
  $("#rollback-dialog").showModal();
}

// ---------- Client Version / Rollback Dialog ----------
function openClientVerDialog(node) {
  state.clientVerNodeId = node.id;
  const arch = state.probes[node.id]?.client?.arch || "amd64";
  const versions = state.upstream?.apt?.[arch]?.versions || [];
  $("#cv-desc").textContent = `节点：${node.name}（当前 ${state.probes[node.id]?.client?.cli_version || "未知"}，架构 ${arch}）`;
  const sel = $("#cv-select");
  sel.innerHTML = "";
  if (versions.length) {
    for (const item of versions) {
      sel.append(el("option", { value: item.version, text: `${item.version} (${formatBytes(item.size)})` }));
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
  $("#login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errBox = $("#login-server-error");
    errBox.hidden = true;
    if (!e.target.checkValidity()) {
      e.target.reportValidity();
      return;
    }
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

  $("#btn-logout").addEventListener("click", async () => {
    try {
      await api("/api/auth/logout", { method: "POST" });
    } finally {
      showLogin();
    }
  });

  $("#btn-refresh").addEventListener("click", async () => {
    toast("正在强制刷新官方源与全部节点状态...");
    await loadAll(true);
    toast("检测完成");
  });

  $("#btn-keys").addEventListener("click", openKeysDialog);
  $("#btn-add-node").addEventListener("click", () => openNodeDialog(null));
  $("#btn-refresh-jobs").addEventListener("click", refreshJobs);

  $("#btn-upgrade-all").addEventListener("click", async () => {
    const ok = await confirmModal({
      title: "一键编排升级",
      message: "将按顺序执行：1) 升级控制中心并通过健康检查 → 2) 顺序升级全部客户端（国内机免代理离线推送）。若控制中心失败，会自动中止客户端升级。",
      okLabel: "立即执行",
    });
    if (!ok) return;
    try {
      const job = await api("/api/jobs/upgrade-all", { method: "POST", body: {} });
      toast("一键编排任务已启动");
      await refreshJobs();
      openJobStream(job.id);
    } catch (err) {
      toast(err.message, true);
    }
  });

  $("#btn-upgrade-all-clients").addEventListener("click", async () => {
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
    try {
      const job = await api("/api/jobs/upgrade-client", { method: "POST", body: { node_ids: ids } });
      toast("批量客户端升级任务已启动");
      await refreshJobs();
      openJobStream(job.id);
    } catch (err) {
      toast(err.message, true);
    }
  });

  $("#btn-copy-log").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText($("#log-output").textContent || "");
      toast("日志已复制");
    } catch {
      toast("复制失败", true);
    }
  });

  $("#btn-clear-log").addEventListener("click", () => {
    $("#log-output").textContent = "";
  });

  $("#n-role-control").addEventListener("change", syncNodeDialogSections);
  $("#n-role-client").addEventListener("change", syncNodeDialogSections);
  $("#n-image-mode").addEventListener("change", syncNodeDialogSections);
  $("#rb-restore-data").addEventListener("change", () => {
    $("#rb-data-warn").hidden = !$("#rb-restore-data").checked;
  });

  $("#node-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errBox = $("#node-form-error");
    errBox.hidden = true;
    if (!e.target.checkValidity()) {
      e.target.reportValidity();
      return;
    }
    const roles = [];
    if ($("#n-role-control").checked) roles.push("control_center");
    if ($("#n-role-client").checked) roles.push("client");
    if (!roles.length) {
      errBox.textContent = "至少选择一个节点角色";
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

  $("#key-gen-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("#keys-error").hidden = true;
    if (!e.target.checkValidity()) {
      e.target.reportValidity();
      return;
    }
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

  $("#key-import-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("#keys-error").hidden = true;
    if (!e.target.checkValidity()) {
      e.target.reportValidity();
      return;
    }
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

  $("#rollback-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const ts = $("#rb-ts").value;
    const restoreData = $("#rb-restore-data").checked;
    if (!ts || !state.rollbackNodeId) return;
    try {
      const job = await api("/api/jobs/rollback-control", {
        method: "POST",
        body: { node_id: state.rollbackNodeId, timestamp: ts, restore_data: restoreData },
      });
      $("#rollback-dialog").close();
      toast(`回滚任务已启动（backup-${ts}）`);
      await refreshJobs();
      openJobStream(job.id);
    } catch (err) {
      toast(err.message, true);
    }
  });

  $("#client-ver-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!e.target.checkValidity()) {
      e.target.reportValidity();
      return;
    }
    const targetVer = $("#cv-custom").value.trim() || $("#cv-select").value;
    if (!targetVer || !state.clientVerNodeId) {
      toast("请选择或输入目标版本号", true);
      return;
    }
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
      toast(`已启动切换至 ${targetVer}`);
      await refreshJobs();
      openJobStream(job.id);
    } catch (err) {
      toast(err.message, true);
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
