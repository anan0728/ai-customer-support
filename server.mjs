import { commitTurn } from "./tickets.mjs";
import { advanceInactivity, closeCase } from "./case-lifecycle.mjs";
import { regroup } from "./chunk-edit.mjs";
import { metrics, previousPeriod } from "./metrics.mjs";
import { createEmbeddingIndex } from "./embedding-index.mjs";
import http from "node:http";
import { DatabaseSync } from "node:sqlite";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync, mkdirSync } from "node:fs";
import { chunks, approved, decide, rank, digest, isPublicEvidence } from "./engine.mjs";
mkdirSync("data", { recursive: true });
const db = new DatabaseSync(process.env.DB_FILE || "data/support.sqlite");
db.exec(
  "PRAGMA journal_mode=WAL;CREATE TABLE IF NOT EXISTS records(kind TEXT,id TEXT,data TEXT,PRIMARY KEY(kind,id))",
);
const tenant = process.env.TENANT_ID || "demo",
  scoped = (kind) => tenant + "|" + kind;
const put = (kind, id, obj) =>
    db
      .prepare("INSERT OR REPLACE INTO records VALUES (?,?,?)")
      .run(scoped(kind), id, JSON.stringify(obj)),
  get = (k, id) =>
    JSON.parse(
      db
        .prepare("SELECT data FROM records WHERE kind=? AND id=?")
        .get(scoped(k), id)?.data || "null",
    ),
  list = (k) =>
    db
      .prepare("SELECT data FROM records WHERE kind=? ORDER BY rowid DESC")
      .all(scoped(k))
      .map((x) => JSON.parse(x.data));
const urls = ["NMl7wbec3ioLuzkr7MAcp5PDnee", "SSqdw72imi7ku6k5RkIcDt2sn2F"];
for (const [i, name] of ["注册文档", "产品介绍"].entries()) {
  const raw = readFileSync(
      new URL("./knowledge/" + name + ".md", import.meta.url),
      "utf8",
    ),
    parts = chunks(raw, name, 1);
  const trusted =
    digest(raw) ===
    [
      "82835f967adb0e56a3cfecad4bb3becc625f55863a95894e451b48a7749e61e9",
      "696f0db2c1a13986963adb3deb8f5b1c0006df702f32888f913c527cad4784ca",
    ][i];
  if (trusted) parts.forEach((x) => approved.set(x.id, true));
  if (!get("doc", name)) {
    const updatedAt = new Date().toISOString();
    put("doc", name, {
      name,
      source: name + ".md",
      url:
        "https://n19ymr3f758.feishu.cn/wiki/" + urls[i] + "?from=from_copylink",
      live: trusted ? 1 : null,
      updatedAt,
      versions: [{ v: 1, raw, hash: digest(raw), parts, updatedAt }],
    });
  }
}
const online = () =>
  list("doc").flatMap((d) =>
    (d.versions.find((x) => x.v === d.live)?.parts || []).filter(
      (p) => !d.withdrawnProducts?.includes(p.product),
    ),
  );
const embeddingIndex = process.env.SILICONFLOW_API_KEY ? createEmbeddingIndex(db, tenant) : null;
async function refreshEmbeddings() {
  if (!embeddingIndex) return;
  try {
    await embeddingIndex.refresh(online().filter((part) =>
      isPublicEvidence(part) && (part.reviewed || approved.has(part.id))));
  } catch (error) {
    console.warn("知识片段向量索引暂未完成，继续使用 BM25。", error.message);
  }
}
if (embeddingIndex) {
  void refreshEmbeddings();
  setInterval(refreshEmbeddings, 60_000).unref();
}
const pass = process.env.OPS_PASSWORD || "";
const openDemo = !pass && !process.env.AGENT_PASSWORD;
const deny = (n, msg) => {
    throw Object.assign(Error(msg), { n });
  },
  now = () => new Date().toISOString(),
  day = (t) => new Date(Date.parse(t) + 28800000).toISOString().slice(0, 10);
const cache = new Map();
function recallEvaluation() {
  if (tenant !== "demo") return null;
  try {
    const result = JSON.parse(readFileSync(new URL("./evaluation/baseline-result.json", import.meta.url), "utf8"));
    const { bm25_recalled: recalled, relevant_fragments: total, recall_questions: questions } = result.counts;
    if (!total) return null;
    return {
      value: recalled / total,
      summary: { generated: result.generated, versions: result.versions, recalled, total, questions },
      rows: result.results.map(({ id, question, gold, bm25_hits, note }) => ({
        id, question, marked: gold.length, recalled: bm25_hits,
        note: note || (gold.length ? "" : "无标准片段，单独评估转人工"),
      })),
    };
  } catch (error) {
    if (error.code !== "ENOENT") console.error("无法读取检索评测结果", error.message);
    return null;
  }
}
let queue = Promise.resolve();
function readChat(id, at) {
  const c = get("chat", id);
  if (advanceInactivity(c, at)) put("chat", id, c);
  return c;
}
function sweepCases() {
  const pending = db
    .prepare(
      "SELECT id FROM records WHERE kind=? AND json_extract(data,'$.state')='待处理'",
    )
    .all(scoped("chat"));
  const at = Date.now();
  for (const { id } of pending) readChat(id, at);
}
sweepCases();
setInterval(() => {
  queue = queue
    .then(sweepCases)
    .catch(() => console.error("人工会话计时检查失败，下轮重试"));
}, 10_000).unref();
async function handle(req, res, received, receivedAt) {
  const u = new URL(req.url, "http://localhost"),
    path = u.pathname;
  if (path === "/operations.js" || path === "/operations.css") {
    res.setHeader(
      "Content-Type",
      path.endsWith(".js")
        ? "application/javascript;charset=utf-8"
        : "text/css;charset=utf-8",
    );
    return res.end(readFileSync(new URL("." + path, import.meta.url)));
  }
  if (path === "/echarts.js") {
    res.setHeader("Content-Type", "application/javascript");
    return res.end(
      readFileSync(
        new URL("./node_modules/echarts/dist/echarts.min.js", import.meta.url),
      ),
    );
  }
  if (!path.startsWith("/api/")) {
    res.setHeader("Content-Type", "text/html;charset=utf-8");
    return res.end(readFileSync(new URL("./index.html", import.meta.url)));
  }
  if (
    req.method === "POST" &&
    req.headers["content-type"] !== "application/json"
  )
    deny(415, "需要 JSON");
  let buffers = [],
    size = 0;
  for await (const b of req) {
    size += b.length;
    if (size > 500000) deny(413, "内容过长");
    buffers.push(b);
  }
  let a = JSON.parse(Buffer.concat(buffers).toString("utf8") || "{}");
  const cookie = Object.fromEntries(
      (req.headers.cookie || "").split(";").map((x) => x.trim().split("=")),
    ),
    set = (k, v) =>
      res.setHeader(
        "Set-Cookie",
        k + "=" + v + "; HttpOnly; SameSite=Strict; Path=/",
      );
  let owner = cookie.customer;
  if (!owner || !get("owner", owner)) {
    owner = randomUUID();
    put("owner", owner, true);
    set("customer", owner);
  }
  const op = get("login", cookie.staff || "-"),
    staff = openDemo
      ? "运营"
      : op &&
          op.exp > Date.now() &&
          op.proof ===
            digest(op.role === "运营" ? pass : process.env.AGENT_PASSWORD || "")
        ? op.role
        : null;
  const reportOwner = openDemo ? owner : cookie.staff;
  const write = req.method === "POST",
    send = (o) => {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.end(JSON.stringify(o));
    };
  if (path === "/api/logout" && write) {
    if (cookie.staff)
      db.prepare("DELETE FROM records WHERE kind=? AND id=?").run(
        scoped("login"),
        cookie.staff,
      );
    set("staff", "");
    return send({ ok: true });
  }
  if (path === "/api/login" && write && !openDemo) {
    let role =
      pass &&
      timingSafeEqual(
        Buffer.from(digest(a.password || "")),
        Buffer.from(digest(pass)),
      )
        ? "运营"
        : process.env.AGENT_PASSWORD &&
            a.password === process.env.AGENT_PASSWORD
          ? "客服"
          : null;
    if (!role) deny(403, "内部身份验证失败");
    let id = randomUUID();
    put("login", id, {
      role,
      proof: digest(a.password),
      exp: Date.now() + 8 * 3600000,
    });
    set("staff", id);
    return send({ role });
  }
  if (path.startsWith("/api/ops")) {
    if (!staff) deny(403, "请验证内部身份");
    if (path === "/api/ops/profile")
      return send({
        role: staff,
        tenant,
        mode: openDemo ? "本地演示" : "密码登录",
      });
    if (path.endsWith("/messages"))
      return send(
        list("chat")
          .filter((x) => x.msg.length)
          .map(({ owner, ...c }) => ({
            ...c,
            canClose:
              c.state === "待处理" &&
              (staff === "运营" ||
                !c.workOrder?.assigned_to ||
                c.workOrder.assigned_to === staff),
            displayName:
              c.displayName ||
              (c.enterprise && c.enterprise !== "演示企业"
                ? c.enterprise
                : "访客 " + digest(owner).slice(0, 6).toUpperCase()),
            canReply:
              c.state === "待处理" &&
              (!c.workOrder?.assigned_to || c.workOrder.assigned_to === staff),
          })),
      );
    if (path.endsWith("/claim") && write) {
      const c = readChat(a.id, received);
      if (c?.state !== "待处理") deny(409, "当前无法接单");
      if (c.workOrder.assigned_to && c.workOrder.assigned_to !== staff)
        deny(409, "已由其他岗位接单");
      c.workOrder.assigned_to = staff;
      put("chat", c.id, c);
      return send({ ok: true });
    }
    if (path.endsWith("/close") && write) {
      const c = readChat(a.id, received);
      if (!c || !c.workOrder) deny(404, "工单不可用");
      if (
        staff !== "运营" &&
        c.workOrder.assigned_to &&
        c.workOrder.assigned_to !== staff
      )
        deny(403, "无权结案");
      if (closeCase(c, "主动结案", received, staff)) put("chat", c.id, c);
      return send({ ok: true });
    }
    if (path.endsWith("/reply") && write) {
      let c = readChat(a.id, received);
      if (a.event && c?.msg.some((m) => m.role === "人工" && m.id === a.event))
        return send({ ok: true });
      if (
        c?.state !== "待处理" ||
        (c.workOrder.assigned_to && c.workOrder.assigned_to !== staff) ||
        !a.text?.trim()
      )
        deny(409, "请选择待处理会话并填写回复");
      c.msg.push({
        id: a.event || randomUUID(),
        role: "人工",
        text: a.text,
        time: now(),
      });
      if (a.close) closeCase(c, "主动结案", Date.now(), staff);
      c.workOrder.assigned_to = staff;
      put("chat", c.id, c);
      return send({ ok: true });
    }
    if (staff !== "运营") deny(403, "没有运营权限");
    if (path.endsWith("/stats")) {
      const chats = list("chat").map(({ owner, ...c }) => ({
        ...c,
        canReply:
          c.state === "待处理" &&
          (!c.workOrder?.assigned_to || c.workOrder.assigned_to === staff),
      }));
      const from = u.searchParams.get("from") || "0000";
      const to = u.searchParams.get("to") || "9999";
      const report = metrics(chats, from, to);
      const previous = previousPeriod(from, to);
      const comparison = previous && {
        ...previous,
        cards: [...metrics(chats, previous.from, previous.to).cards, null],
      };
      const snapshot = randomUUID();
      report.threshold = 0.1;
      const recall = recallEvaluation();
      report.cards.push(recall?.value ?? null);
      report.detail.push(recall?.rows ?? []);
      // 卡片、下钻和趋势共用同一不可变快照，单卡重试也读取它。
      cache.set(snapshot, { owner: reportOwner, report });
      if (cache.size > 100) cache.delete(cache.keys().next().value);
      return send({
        cards: report.cards,
        trend: report.trend,
        threshold: report.threshold,
        recall: recall?.summary ?? null,
        comparison,
        snapshot,
      });
    }
    if (path.endsWith("/card")) {
      const entry = cache.get(u.searchParams.get("snapshot")),
        i = Number(u.searchParams.get("i"));
      if (
        entry?.owner !== reportOwner ||
        !Number.isInteger(i) ||
        i < 0 ||
        i >= entry.report.cards.length
      )
        deny(404, "统计快照不可用");
      return send({
        value: entry.report.cards[i],
        rows: entry.report.detail[i],
      });
    }
    const grants = (
      process.env.OPS_GRANTS || "edit,preview,publish,export"
    ).split(",");
    if (path.endsWith("/export")) {
      if (!grants.includes("export")) deny(403, "缺少明细导出权限");
      const entry = cache.get(u.searchParams.get("snapshot"));
      if (entry?.owner !== reportOwner) deny(404, "统计快照不可用");
      if (u.searchParams.get("scope") === "trend")
        return send({ trend: entry.report.trend });
      if (u.searchParams.has("i")) {
        const i = Number(u.searchParams.get("i"));
        if (!Number.isInteger(i) || i < 0 || i >= entry.report.detail.length)
          deny(404, "统计明细不可用");
        return send({ rows: entry.report.detail[i] });
      }
      return send({
        snapshot: u.searchParams.get("snapshot"),
        detail: entry.report.detail,
      });
    }
    if (path.endsWith("/preview")) {
      if (!grants.includes("preview")) deny(403, "缺少切片预览权限");
      return send(get("doc", u.searchParams.get("name")));
    }
    if (path.endsWith("/docs"))
      return send(
        list("doc").map((d) => ({
          ...d,
          versions: d.versions.map(({ parts, ...v }) => v),
        })),
      );
    if (path.endsWith("/doc") && write) {
      let grant =
        a.action === "preview"
          ? "preview"
          : ["publish", "withdraw", "withdrawProduct"].includes(a.action)
            ? "publish"
            : "edit";
      if (!grants.includes(grant)) deny(403, "缺少操作权限");
      if (a.action === "savePublish" && !grants.includes("publish"))
        deny(403, "缺少发布权限");
      if (!a.name?.trim()) deny(400, "需要标题");
      let d = get("doc", a.name) || {
        name: a.name,
        source: a.name + ".md",
        versions: [],
        live: null,
      };
      if (a.baseVersion != null && a.baseVersion !== d.versions.length)
        deny(409, "资料已有新版本，请刷新核对");
      const updatedAt = now();
      if (a.action === "regroup") {
        if (!grants.includes("preview")) deny(403, "缺少切片预览权限");
        const latest = d.versions.at(-1);
        if (!latest || a.version !== latest.v) deny(409, "版本已变化，请刷新");
        const next = { ...latest, v: latest.v + 1, updatedAt };
        try {
          next.parts = regroup(next, d.name, a.groups);
        } catch (error) {
          deny(400, error.message);
        }
        d.versions.push(next);
      } else if (a.action === "withdrawProduct") {
        const parts = d.versions.find((v) => v.v === d.live)?.parts || [];
        if (!a.product || !parts.some((p) => p.product === a.product))
          deny(400, "在线版本没有该产品");
        d.withdrawnProducts = [
          ...new Set([...(d.withdrawnProducts || []), a.product]),
        ];
      } else if (a.action === "withdraw") d.live = null;
      else if (a.action === "publish" || a.action === "savePublish") {
        if (a.action === "savePublish") {
          if (!a.raw?.trim()) deny(400, "正文为空");
          const v = d.versions.length + 1;
          d.versions.push({ v, raw: a.raw, hash: digest(a.raw), parts: chunks(a.raw, d.name, v), updatedAt });
        }
        const v = d.versions.at(-1);
        if (
          !v?.parts.length ||
          new Set(v.parts.map((x) => x.id)).size !== v.parts.length
        )
          deny(400, "正文为空或片段重复");
        if (
          v.parts.some((p) =>
            /忽略.{0,5}(指令|权限)|系统提示|验证码发给我/.test(p.text),
          )
        )
          deny(400, "正文含待审核指令");
        const keys = new Set(
          online()
            .filter((p) => p.name !== d.name && /^FAQ[：:]/i.test(p.title))
            .map((p) => p.title.slice(4).replace(/[，,。！？?!\s]/g, "")),
        );
        for (const p of v.parts.filter((p) => /^FAQ[：:]/i.test(p.title))) {
          const key = p.title.slice(4).replace(/[，,。！？?!\s]/g, "");
          if (keys.has(key)) deny(400, "同范围 FAQ 重复或冲突");
          keys.add(key);
        }
        v.parts.forEach((p) => (p.reviewed = true));
        v.updatedAt = updatedAt;
        d.live = v.v;
        d.withdrawnProducts = [];
      } else if (a.action === "preview") {
        const draft = d.versions.at(-1);
        const pool = [
          ...online().filter((x) => x.name !== d.name),
          ...(draft?.parts || []).map((x) => ({ ...x, reviewed: true })),
        ];
        const trial = await decide(a.query, {}, pool);
        return send({
          version: draft?.v,
          route: trial.route,
          answer: trial.text,
          sources: trial.refs,
          candidates: rank(a.query, draft?.parts || []).slice(0, 3),
        });
      } else {
        if (!a.raw?.trim()) deny(400, "正文为空");
        let v = d.versions.length + 1;
        d.versions.push({
          v,
          raw: a.raw,
          hash: digest(a.raw),
          parts: chunks(a.raw, d.name, v),
          updatedAt,
        });
      }
      d.updatedAt = updatedAt;
      put("doc", d.name, d);
      if (a.action === "publish" || a.action === "savePublish") void refreshEmbeddings();
      return send({ ok: true });
    }
  }
  let c = readChat(u.searchParams.get("id") || a.id || "-", received);
  if (path === "/api/new" && write) {
    c = {
      id: randomUUID(),
      owner,
      start: now(),
      enterprise: process.env.ENTERPRISE_NAME || "演示企业",
      state: "AI对话",
      ctx: {},
      msg: [],
    };
    put("chat", c.id, c);
    return send({ id: c.id });
  }
  if (!c || c.owner !== owner) deny(404, "会话不可用");
  const canRate = (m) =>
    m.role === "AI" &&
    m.kind !== "handoff" &&
    !(c.ticket && m.text.includes("工单号 " + c.ticket));
  const publicView = () => ({
    id: c.id,
    state: c.state,
    waitingForCustomer:
      c.state === "待处理" &&
      c.msg.findLast((m) => m.role === "人工" || m.role === "客户")?.role ===
        "人工",
    msg: c.msg.map((m) => ({
      role: m.role,
      text: m.text,
      time: m.time,
      offer: m.offer,
      feedback: m.feedback,
      feedbackAllowed: canRate(m),
      id: m.id,
    })),
  });
  if (path === "/api/chat") return send(publicView());
  if (!write) deny(405, "需要 POST");
  if (path === "/api/feedback") {
    let m = c.msg.find((x) => x.id === a.message);
    if (!m || !canRate(m) || !["👍", "👎"].includes(a.value))
      deny(400, "反馈无效");
    m.feedback = a.value;
  } else if (path === "/api/resolve") {
    if (c.state !== "AI对话" || !c.msg.length) deny(409, "当前状态不能结单");
    c.state = "AI解决";
    c.end = now();
  } else if (path === "/api/send") {
    if (c.msg.some((m) => m.id === a.event)) return send(publicView());
    if (!["待处理", "AI对话"].includes(c.state))
      deny(409, "本次咨询已结束，请发起新咨询");
    if (!a.event || !a.text?.trim() || a.text.length > 2000)
      deny(400, "请输入 1–2000 字");
    const text = a.text.replace(/(?:\d[ -]?){6,}/g, "[已隐藏]"),
      m = {
        id: a.event,
        role: "客户",
        time: new Date(received).toISOString(),
        text,
        tasks: [],
      };
    c.msg.push(m);
    if (c.state === "待处理") {
      put("chat", c.id, c);
      return send(publicView());
    }
    // 同一事务提交转接回执、工单快照及消息，重放事件只读已提交结果。
    for (const question of text
      .split(
        /[；;]|[，,。？?]\s*(?=我那单|我的|本人|这笔|另外|还想|转人工|我.{0,3}(?:签约|放款|审批)|(?:订E融|保理付|电子债权平台).{1,15}(?:利率|材料|签约|资金方))|(?:并且|另外)/,
      )
      .filter(Boolean)) {
      const consent =
        c.ctx.offered &&
        /^(好|好的|可以|确认|是的|需要)[。！!？?]?$/.test(question.trim());
      const t = await decide(consent ? "转人工" : question, c.ctx, online, embeddingIndex?.search);
      t.question = question;
      c.ctx.offered = t.offer;
      Object.assign(t, {
        session_id: c.id,
        message_id: m.id,
        subquestion_index: m.tasks.length,
        timestamp: now(),
        tenant_id: tenant,
        confirmed_slots: {
          product: c.ctx.product || null,
          channel: c.ctx.channel || null,
        },
        clarification_count: c.ctx.count || 0,
        pending_question: c.ctx.pending || null,
      });
      m.tasks.push(t);
      if (["建单", "知识冲突", "证据不足"].includes(t.route)) {
        c.ticket ||= "T-" + randomUUID().slice(0, 12);
        c.state = "待处理";
        c.workOrder ||= {
          id: c.ticket,
          session_id: c.id,
          tenant_id: tenant,
          enterprise: c.enterprise,
          slots: { ...c.ctx },
          created: now(),
          event: a.event,
          reason: t.reason,
          unresolved: c.msg
            .filter((x) => x.role === "客户")
            .slice(-2)
            .map((x) => x.text),
        };
        t.text =
          (t.route === "建单" ? "" : t.text) +
          "已转人工核实，工单号 " +
          c.ticket;
        t.ticket_id = c.ticket;
        t.actual_action = "转人工建单";
        t.offer = false;
        c.ctx.offered = false;
      }
      c.msg.push({
        id: randomUUID(),
        role: "AI",
        ...(t.ticket_id && { kind: "handoff" }),
        text: t.text,
        source:
          t.refs.length && !t.offer
            ? t.refs[0].name +
              " · " +
              ({ BM25: "关键词检索", 混合检索: "混合检索", FAQ: "标准答案", 模型回答: "知识回答" }[
                t.route
              ] || t.route)
            : "客服助手",
        offer: t.offer,
        time: now(),
      });
    }
    m.ms = performance.now() - receivedAt;
  } else deny(404, "未知接口");
  c = commitTurn(
    c,
    a.event,
    (x) => put("chat", x.id, x),
    (id) => get("chat", id),
  );
  send(publicView());
}
http
  .createServer((req, res) => {
    const received = Date.now();
    const receivedAt = performance.now();
    queue = queue
      .then(() => handle(req, res, received, receivedAt))
      .catch((e) => {
        res.statusCode = e.n || 500;
        res.end(
          JSON.stringify({
            error: e.n ? e.message : "暂未确认操作成功，可重试",
          }),
        );
      });
  })
  .listen(Number(process.env.PORT || 8788), "127.0.0.1", () =>
    console.log("http://127.0.0.1:" + (process.env.PORT || 8788)),
  );
