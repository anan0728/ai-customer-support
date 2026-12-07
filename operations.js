const opsPaths = {
  messages: '<path d="M4 5h16v12H9l-5 4z"/><path d="M8 9h8m-8 4h5"/>',
  stats: '<path d="M4 4v16h17M8 15v-4m5 4V6m5 9v-6"/>',
  docs: '<path d="M4 4h6a4 4 0 0 1 2 1 4 4 0 0 1 2-1h6v15h-6a4 4 0 0 0-2 1 4 4 0 0 0-2-1H4zM12 5v15"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m4 7 8 6 8-6"/>',
  user: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20v-1a7 7 0 0 1 14 0v1"/>',
  exit: '<path d="M10 4H4v16h6m-2-8h13m-5-5 5 5-5 5"/>',
  preview:
    '<rect x="6" y="2" width="12" height="20" rx="3"/><path d="M10 18h4"/>',
  prev: '<path d="m14 6-6 6 6 6"/>',
  next: '<path d="m10 6 6 6-6 6"/>',
};
function opsIcon(name) {
  return (
    '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">' +
    opsPaths[name] +
    "</svg>"
  );
}
function opButton(label, icon, action, iconOnly = false) {
  const button = btn(label, action);
  button.innerHTML =
    opsIcon(icon) + (iconOnly ? "" : "<span>" + esc(label) + "</span>");
  button.setAttribute("aria-label", label);
  button.title = label;
  return button;
}
const stateStyles = {
  待处理: ["待人工处理", "waiting"],
  AI解决: ["AI已处理", "auto"],
  人工解决: ["人工已处理", "handled"],
  AI对话: ["AI对话中", "active"],
};
function stateBadge(state) {
  const [label, style] = stateStyles[state] || [state, "active"];
  return '<span class="state-chip ' + style + '">' + esc(label) + "</span>";
}
function closeOpsPanel() {
  const panel = document.querySelector("#ops-popover");
  if (panel) {
    panel.hidden = true;
    panel.replaceChildren();
  }
  document
    .querySelectorAll(".ops-tools [aria-expanded]")
    .forEach((b) => b.setAttribute("aria-expanded", "false"));
}
document.addEventListener("click", (e) => {
  if (!e.target.closest(".ops-tools")) closeOpsPanel();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    const trigger = document.querySelector('.ops-tools [aria-expanded="true"]');
    if (trigger) {
      closeOpsPanel();
      trigger.focus();
    }
  }
});
function goMessages(id) {
  const hash = "#messages" + (id ? "/" + encodeURIComponent(id) : "");
  if (hash === location.hash) return render();
  location.hash = hash;
}
async function openOpsPanel(label, button) {
  const expanded = button.getAttribute("aria-expanded") === "true";
  closeOpsPanel();
  if (expanded) return;
  const panel = $("#ops-popover");
  panel.hidden = false;
  button.setAttribute("aria-expanded", "true");
  panel.innerHTML = "<h3>" + esc(label) + "</h3>";
  const content = document.createElement("div");
  panel.append(content);
  content.textContent = "正在读取…";
  try {
    if (label === "用户") {
      const profile = await api("ops/profile");
      content.innerHTML =
        '<dl class="profile-fields"><dt>当前岗位</dt><dd>' +
        esc(profile.role) +
        "</dd><dt>所属租户</dt><dd>" +
        esc(profile.tenant) +
        "</dd><dt>访问方式</dt><dd>" +
        esc(profile.mode) +
        "</dd></dl>";
      return;
    }
    const tickets = (await api("ops/messages"))
      .filter((c) => c.workOrder)
      .sort((a, b) => b.workOrder.created.localeCompare(a.workOrder.created));
    content.replaceChildren();
    if (!tickets.length) content.textContent = "暂无工单通知";
    for (const c of tickets) {
      const item = btn(
        "",
        () => {
          filter = "全部";
          closeOpsPanel();
          return goMessages(c.id);
        },
        "notice-link",
      );
      item.innerHTML =
        "<strong>" +
        esc(c.displayName) +
        " · 转人工工单</strong><small>" +
        esc(fmt(c.workOrder.created)) +
        " · " +
        esc(stateStyles[c.state]?.[0] || c.state) +
        "</small>";
      content.append(item);
    }
  } catch (error) {
    content.textContent = error.message;
  }
}
function operationsShell(t) {
  root.innerHTML =
    '<header class="ops-bar"><div class="ops-brand"><span class="logo">融</span><b>供应链金融平台</b><div class="ops-location" aria-label="当前位置"><span>客服工作台</span><span aria-hidden="true">/</span><strong aria-current="page">' +
    esc(labels[t]) +
    '</strong></div></div><div class="ops-tools"><section id="ops-popover" hidden></section></div></header><div class="shell ops-shell"><nav aria-label="运营导航"></nav><main><section id="panel" aria-label="' +
    esc(labels[t]) +
    '"></section></main></div>';
  for (const key of Object.keys(labels)) {
    const item = opButton(labels[key], key, () => (location.hash = key));
    if (t === key) item.setAttribute("aria-current", "page");
    $("nav").append(item);
  }
  const tools = $(".ops-tools");
  for (const [label, icon] of [
    ["预览客户端", "preview"],
    ["站内信", "mail"],
    ["消息", "messages"],
    ["用户", "user"],
    ["退出系统", "exit"],
  ]) {
    const item = opButton(label, icon, async () => {
      if (label === "站内信" || label === "用户")
        return openOpsPanel(label, item);
      closeOpsPanel();
      if (label === "消息") {
        filter = "全部";
        page = 0;
        return goMessages();
      }
      if (label === "退出系统") {
        await api("logout", {});
        messages = [];
        docs = [];
        filter = "全部";
        page = 0;
        chosen = "";
      }
      location.hash = "";
    });
    if (label === "站内信" || label === "用户") {
      item.setAttribute("aria-expanded", "false");
      item.setAttribute("aria-controls", "ops-popover");
    }
    tools.insertBefore(item, $("#ops-popover"));
  }
}
const intentNames = {
  FLOW: "办理流程",
  MATERIAL: "材料咨询",
  RULE: "业务规则咨询",
  GUIDE: "操作指引",
  ERROR: "操作报错",
  STATUS: "个人业务进度",
  RISK: "风险事项",
  HANDOFF: "人工协助",
  UNKNOWN: "意图待确认",
};
function opsMessage(m) {
  if (m.role === "系统")
    return (
      '<div class="case-notice">' +
      esc(m.text) +
      " · " +
      esc(fmt(m.time)) +
      "</div>"
    );
  const customer = m.role === "客户",
    name = m.role === "AI" ? "AI客服" : "人工客服";
  const source = m.source && m.source !== "客服助手" ? m.source : "";
  const diagnostics = (m.tasks || [])
    .map(
      (t) =>
        '<details class="intent-trace"><summary>识别依据 · ' +
        "意图 ID（" +
        esc(t.intent) +
        "）" +
        " → " +
        esc(t.actual_action ? t.route + " → " + t.actual_action : t.route) +
        "</summary><div><strong>" +
        esc(t.question) +
        "</strong><p>" +
        "意图 ID（" +
        esc(t.intent) +
        "） · 意图分类名称：" +
        esc(intentNames[t.intent] || "未分类") +
        "</p><p>意图识别方式 · " +
        esc(t.decision_source === "规则" ? "关键词规则" : t.decision_source) +
        (t.decision_source === "规则"
          ? "</p><p>意图识别依据 · " +
            esc(t.rule_match
              ? "识别文本中命中“" + t.rule_match + "”"
              : t.intent === "UNKNOWN"
                ? "未命中已配置的意图识别规则"
                : "该历史记录未保存具体命中内容")
          : "") +
        "</p><p>" +
        esc(score(t)) +
        (t.model_intent
          ? "</p><p>模型候选 · " + esc(t.model_intent + "（" + (intentNames[t.model_intent] || "未分类") + "）")
          : "") +
        (t.retrieval
          ? "</p><p>知识检索 · " + esc(t.retrieval.method + " · " + t.retrieval.vector_status)
          : "") +
        "</p><p>处理动作 · " +
        esc(t.route === "BM25" ? "知识回答（BM25 关键词检索）" : t.route) +
        (t.actual_action ? " → " + esc(t.actual_action) : "") +
        "</p><p>处理依据 · " +
        esc(t.reason) +
        "</p><details><summary>查看当轮记录与引用</summary><pre>" +
        esc(JSON.stringify(t, null, 2)) +
        "</pre></details></div></details>",
    )
    .join("");
  return (
    '<article class="ops-message ' +
    (customer ? "incoming" : "outgoing") +
    '">' +
    avatar(m.role) +
    '<div class="ops-message-body"><div class="meta">' +
    (customer ? "" : name + " · ") +
    esc(fmt(m.time)) +
    '</div><div class="ops-text">' +
    esc(m.text) +
    "</div>" +
    (source ? '<div class="meta ops-source">' + esc(source) + "</div>" : "") +
    diagnostics +
    "</div></article>"
  );
}
function inbox(requestedId) {
  const latest = (c) => c.msg.at(-1),
    pageSize = 8;
  const sorted = messages.toSorted((a, b) =>
    latest(b).time.localeCompare(latest(a).time),
  );
  const requested = sorted.find((c) => c.id === requestedId);
  if (requested && filter !== "全部" && requested.state !== filter)
    filter = "全部";
  const filtered = sorted.filter(
    (c) => filter === "全部" || c.state === filter,
  );
  const pages = Math.ceil(filtered.length / pageSize);
  if (requested) page = Math.floor(filtered.indexOf(requested) / pageSize);
  page = Math.max(0, Math.min(page, pages - 1));
  const visible = filtered.slice(page * pageSize, (page + 1) * pageSize);
  const current = requestedId ? requested : visible[0];
  if (!requestedId)
    history.replaceState(
      null,
      "",
      current ? "#messages/" + current.id : "#messages",
    );
  $("#panel").innerHTML =
    '<div class="inbox-layout"><section class="conversation-list"><div class="list-head"><h2>会话消息</h2><div class="inbox-filters" aria-label="会话分类"></div></div><div id="rows"></div><div class="pager"></div></section><section id="detail" class="conversation-detail"></section></div>';
  for (const state of ["全部", "待处理", "AI解决", "人工解决"]) {
    const count =
      state === "全部"
        ? sorted.length
        : sorted.filter((c) => c.state === state).length;
    const label = stateStyles[state]?.[0] || state;
    const button = btn("", () => {
      filter = state;
      page = 0;
      inbox();
    });
    button.innerHTML = esc(label) + " <span>" + count + "</span>";
    button.setAttribute("aria-pressed", String(filter === state));
    $(".inbox-filters").append(button);
  }
  for (const c of visible) {
    const m = latest(c),
      date = fmt(m.time),
      row = btn("", () => goMessages(c.id), "row conversation-row");
    if (c.id === current?.id) row.setAttribute("aria-current", "true");
    row.innerHTML =
      '<span class="row-title"><strong>' +
      esc(c.displayName) +
      '</strong><time title="' +
      esc(date) +
      '" datetime="' +
      esc(m.time) +
      '">' +
      esc(date) +
      '</time></span><span class="excerpt">' +
      esc(m.text) +
      "</span>" +
      stateBadge(c.state);
    $("#rows").append(row);
  }
  if (!visible.length)
    $("#rows").innerHTML = '<p class="empty-note">该分类下暂无会话</p>';
  const prev = opButton(
      "上一页",
      "prev",
      () => {
        page--;
        inbox();
      },
      true,
    ),
    next = opButton(
      "下一页",
      "next",
      () => {
        page++;
        inbox();
      },
      true,
    );
  prev.disabled = page === 0;
  next.disabled = page + 1 >= pages;
  const count = document.createElement("span");
  count.textContent = "第 " + (pages ? page + 1 : 0) + " / " + pages + " 页";
  count.setAttribute("aria-live", "polite");
  $(".pager").append(prev, count, next);
  if (!current) {
    $("#detail").innerHTML =
      '<p class="empty-note">' +
      (requestedId ? "此会话不可用" : "暂无会话消息") +
      "</p>";
    return;
  }
  const c = current;
  $("#detail").innerHTML =
    '<div class="detail-heading"><div><h2>' +
    esc(c.displayName) +
    "</h2><small>" +
    esc(c.enterprise) +
    " · " +
    esc(fmt(c.start)) +
    " 至 " +
    esc(c.end ? fmt(c.end) : "进行中") +
    "</small></div>" +
    stateBadge(c.state) +
    '</div><div class="conversation-history" aria-label="会话记录">' +
    c.msg.map(opsMessage).join("") +
    "</div>";
  if (c.workOrder?.close_reason)
    $("#detail .detail-heading small").append(" · " + c.workOrder.close_reason);
  const historyArea = $(".conversation-history");
  historyArea.scrollTop = historyArea.scrollHeight;
  if (c.canReply) {
    $("#detail").insertAdjacentHTML(
      "beforeend",
      '<div class="agent-compose"><input id="reply" aria-label="客服回复" placeholder="输入客服回复"><div class="agent-actions"></div></div>',
    );
    if (!c.workOrder?.assigned_to)
      add(".agent-actions", "接单", async () => {
        await api("ops/claim", { id: c.id });
        await render();
      });
    const event = crypto.randomUUID();
    for (const close of [false, true])
      add(
        ".agent-actions",
        close ? "回复并结单" : "回复",
        async () => {
          await api("ops/reply", {
            id: c.id,
            text: $("#reply").value,
            close,
            event,
          });
          await render();
        },
        close ? "" : "primary",
      );
  }
  if (c.canClose) {
    if (!$(".agent-actions"))
      $("#detail").insertAdjacentHTML(
        "beforeend",
        '<div class="agent-compose"><div class="agent-actions"></div></div>',
      );
    add(".agent-actions", "直接结案", async () => {
      await api("ops/close", { id: c.id });
      await render();
    });
  }
}
let inboxSyncPending = false;
async function syncOpenInbox() {
  const detail = $("#detail"),
    hash = location.hash;
  if (!detail || inboxSyncPending) return;
  inboxSyncPending = true;
  try {
    const records = await api("ops/messages");
    if (
      !detail.isConnected ||
      location.hash !== hash ||
      JSON.stringify(records) === JSON.stringify(messages)
    )
      return;
    const draft = $("#reply")?.value,
      focused = document.activeElement === $("#reply");
    messages = records;
    inbox(hash.slice(1).split("/")[1]);
    if ($("#reply") && draft !== undefined) {
      $("#reply").value = draft;
      if (focused) $("#reply").focus();
    }
  } finally {
    inboxSyncPending = false;
  }
}
