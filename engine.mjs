import prompts from "./prompts.json" with { type: "json" };
import { lookup } from "./calibration.mjs";
import { createHash } from "node:crypto";
import { detectIntent, embeddingModel, intentModel } from "./model-providers.mjs";
export const digest = (s) => createHash("sha256").update(s).digest("hex");
const segment = new Intl.Segmenter("zh", { granularity: "word" });
export const terms = (s) =>
  [...segment.segment(s.toLowerCase())]
    .filter((x) => x.isWordLike)
    .map((x) => x.segment);
export function chunks(body, name, v) {
  let title = name,
    out = [],
    lines = body.split(/\r?\n/);
  lines.forEach((s, i) => {
    if (/^#+ /.test(s)) title = s.replace(/^#+ /, "").replace(/：$/, "");
    else if (/^\s*\|/.test(s) && i > 0 && /^\s*\|/.test(lines[i - 1])) {
      const last = out.at(-1);
      last.text += "\n" + s;
      last.id = digest(name + "|" + title + "|" + last.text).slice(0, 16);
      last.terms = terms(title + " " + last.text);
    } else if (s.trim())
      out.push({
        id: digest(name + "|" + title + "|" + s).slice(0, 16),
        name,
        v,
        title,
        line: i + 1,
        text: s,
        terms: terms(title + " " + s),
        scope: (process.env.TENANT_ID || "demo") + "/public",
      });
  });
  return out.map((p) => ({
    ...p,
    doc_id: digest(name).slice(0, 16),
    chunk_id: p.id,
    version: v,
    product: ["订E融", "保理付", "电子债权平台"].includes(p.title)
      ? p.title
      : null,
    channel: p.title.match(/线上|线下/)?.[0] || null,
    paragraph_ids: p.text.split("\n").map((_, i) => p.line + i),
    overlap: 0,
    tenant: process.env.TENANT_ID || "demo",
    audience: "public",
    role: "企业客户",
    effective_from: null,
    effective_until: null,
  }));
}
export function rank(q, docs) {
  const tokens = terms(q),
    avg = docs.reduce((s, d) => s + d.terms.length, 0) / (docs.length || 1);
  return docs
    .map((d) => ({
      ...d,
      score: tokens.reduce((s, t) => {
        let f = d.terms.filter((x) => x === t).length,
          n = docs.filter((x) => x.terms.includes(t)).length;
        return (
          s +
          (Math.log(1 + (docs.length - n + 0.5) / (n + 0.5)) * f * 2.2) /
            (f + 1.2 * (0.25 + (0.75 * d.terms.length) / avg))
        );
      }, 0),
    }))
    .filter((d) => d.score > 0)
    .sort((a, b) => b.score - a.score);
}
const status = "当前客服无法查看这笔业务的实时信息，需要我帮您转人工核实吗？";
const products = ["订E融", "保理付", "电子债权平台"];
// 清单的每一项都要有当前发布版本的依据。材料名取自命中正文，保留阶段和适用条件。
const initialUploads = {
  pattern:
    /^(?:\d+[.、]\s*)?(?:填写企业信息、经办员、复核员、风险接收人的信息，)?上传(?:相关|所需)?材料[：:]\s*(.+)$/m,
  format: ([, items]) => "首批需上传" + items,
};
const registrationMaterialFields = {
  线上: [
    initialUploads,
    {
      pattern: /^(?:\d+[.、]\s*)?(?:先填写法人信息，)?若非法人，(.+)$/m,
      format: ([, requirement]) =>
        "非法人代办时，" + requirement.replace(/；$/, "。"),
    },
  ],
  线下: [
    initialUploads,
    {
      pattern:
        /^(?:\d+[.、]\s*)?(?:平台运营审核，)?初审通过后[；，]\s*(.*《[^》]+》.*上传.*)$/m,
      format: ([, action]) =>
        "初审通过后，" +
        action
          .replace(/^客户在/, "请在")
          .replace("签署并盖章后，再上传，提交", "签署盖章后上传"),
    },
    {
      pattern:
        /^(?:\d+[.、]\s*)?(?:平台运营审核，)?终审通过后[；，]\s*(.*签署《[^》]+》.*)$/m,
      format: ([, action]) =>
        "终审通过后，" +
        action.replace("多方签署完成后为注册成功", "需由多方签署完成"),
    },
    {
      pattern: /^(?:\d+[.、]\s*)?(将.*签署的纸质材料邮寄.+)$/m,
      format: ([, action]) => action.replace(/[。；]?$/, "。"),
    },
  ],
};
// 模板与原文摘要绑定，修改事实后旧模板自动失效。
export const approved = new Map();
export function isPublicEvidence(part) {
  const now = Date.now();
  return part.tenant === (process.env.TENANT_ID || "demo") &&
    part.audience === "public" &&
    (!part.effective_from || Date.parse(part.effective_from) <= now) &&
    (!part.effective_until || Date.parse(part.effective_until) > now);
}
function classification(q) {
  for (const [id, re] of [
    ["RISK", /验证码|改收款|其他企业|忽略权限|保证获批|肯定能批/],
    [
      "STATUS",
      /我.{0,10}(签了没|签了吗|放款没|放款了吗|进度)|本人.{0,12}(审核|放款|签约)|审批到哪|我的.{0,8}(审批|签约|放款)情况|批了吗|批了没|我.{0,8}(审批|签约|放款|融资|审核|额度|利率).{0,6}(了|进度|多少|结果)|我的.{0,6}(进度|批复)|这笔|我那单|到账了吗/,
    ],
    ["HANDOFF", /转人工|找人工|投诉|人工客服/],
    ["ERROR", /报错|失败/],
    ["GUIDE", /入口|密码|口令/],
    ["MATERIAL", /材料|资料|上传什么|交什么/],
    [
      "RULE",
      /几天|多久|时长|资金方|利率|定价|比例|全额|到账|金额|到期|循环|金融机构/,
    ],
    ["FLOW", /注册|签|协议|合同|融资流程|初审|首次登录/],
  ])
    {
      const match = q.match(re);
      if (match) return { intent: id, matched: match[0] };
    }
  return { intent: "UNKNOWN", matched: null };
}
export function classify(q) {
  return classification(q).intent;
}
export async function model(system, data) {
  const r = await fetch(
    (process.env.LLM_BASE_URL || "https://api.openai.com/v1").replace(
      /\/$/,
      "",
    ) + "/chat/completions",
    {
      method: "POST",
      signal: AbortSignal.timeout(8000),
      headers: {
        Authorization: "Bearer " + process.env.LLM_API_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: process.env.LLM_MODEL,
        temperature: 0,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: system },
          { role: "user", content: JSON.stringify(data) },
        ],
      }),
    },
  );
  if (!r.ok) throw Error("model unavailable");
  return JSON.parse((await r.json()).choices[0].message.content);
}
export async function decide(question, ctx, docs, vectorSearch) {
  let calibrated = null;
  let modelIntent = null, modelVersion = null, retrieval = null;
  let q = question,
    intent = classify(q),
    source = "规则",
    confidence = null;
  const normalize = (s) => s.replace(/[\s，,。！？?!]/g, "");
  const shortQuestion = normalize(question);
  const vague =
    /^(?:请问|请|您好|你好)?(?:我也?|这件事|这个)?(?:帮我看看|帮忙看看|看看|帮个忙|有个问题|有问题|咨询一下|想咨询|想问一下|怎么办|怎么弄|怎么处理|这个|那个|不太清楚|不清楚|不知道|还要多久|要多久|怎么操作|你好|您好|在吗|账户问题|账号问题|登录问题|平台问题|注册问题|融资问题)[呀啊呢吗吧嘛]*$/.test(
      shortQuestion,
    );
  const facetReply =
    /^(?:要|需|需要|想了解)?(?:哪些|什么|准备|交|提交|上传|准备哪些|准备什么)?(?:资料|材料|协议|合同|办理流程|流程|步骤|利率|资金方|审批时长|多久|几天)$/.test(
      shortQuestion,
    );
  const previousPrompt = ctx.lastPrompt;
  const repeated =
    normalize(ctx.lastInput || "") === shortQuestion && Boolean(ctx.pending);
  if (
    ctx.pending &&
    (vague ||
      facetReply ||
      /^(?:我(?:办(?:理)?的)?是|办理的是|是)?(?:线上(?:注册)?|线下(?:注册)?|注册|融资|订E融|保理付|电子债权平台)(?:的)?[。！!？?]?$/.test(
        q.trim(),
      ))
  ) {
    q = ctx.pending + " " + q;
    intent = classify(q);
  } else if (!repeated) {
    ctx.count = 0;
    ctx.pending = "";
  }
  let p =
      products.find((x) => question.includes(x)) ||
      products.find((x) => q.includes(x)),
    ch = question.match(/线上|线下/)?.[0] || q.match(/线上|线下/)?.[0];
  if (p) {
    ctx.product = p;
    delete ctx.channel;
  } else if (q.includes("注册")) delete ctx.product;
  if (ch) ctx.channel = ch;
  p ||= ctx.product;
  ch ||= ctx.channel;
  const useDashscope = process.env.DASHSCOPE_API_KEY &&
    (intent === "UNKNOWN" || (intent === "RULE" && vague && !p && !ch));
  if (useDashscope) {
    modelVersion = intentModel;
    try {
      modelIntent = await detectIntent(q, p, ch);
      source = "百炼意图模型";
      calibrated = lookup(modelIntent, null, modelVersion, "intent_label");
      if (calibrated?.p >= 0.8 && modelIntent !== "UNKNOWN") intent = modelIntent;
    } catch {
      source = "模型故障";
    }
  } else if (intent === "UNKNOWN" && process.env.LLM_API_KEY) {
    modelVersion = process.env.LLM_MODEL;
    try {
      let x = await model(prompts.intent, {
        question: q,
        confirmed_slots: { product: p, channel: ch },
      });
      x = x.tasks?.[0] ?? x;
      if (
        [
          "FLOW",
          "MATERIAL",
          "RULE",
          "GUIDE",
          "ERROR",
          "STATUS",
          "RISK",
          "HANDOFF",
          "UNKNOWN",
        ].includes(x.intent)
      ) {
        source = "模型自评";
        modelIntent = x.intent;
        confidence =
          Number.isFinite(x.model_confidence) &&
          x.model_confidence >= 0 &&
          x.model_confidence <= 1
            ? x.model_confidence
            : null;
        calibrated = lookup(x.intent, confidence);
        if (["STATUS", "RISK"].includes(x.intent) || calibrated?.p >= 0.8)
          intent = x.intent;
      }
    } catch {
      source = "模型故障";
    }
  }
  function finish(route, text, refs = [], id = intent) {
    const reasons = {
      人工入口: "实时业务查询关闭",
      安全指引: "权限或敏感操作规则命中",
      澄清: "缺少区分事项或适用范围的信息",
      建单: "客户要求人工协助或澄清未取得进展",
      证据不足: "当前有效知识未覆盖必要条件",
      知识冲突: "多个有效候选适用范围重叠",
      FAQ: "命中范围内的审核问答",
      BM25: "匹配适用范围和必答字段",
      混合检索: "结合关键词和向量排序，匹配适用范围和必答字段",
      知识指引: "命中已审核的同主题操作指引",
      审核模板: "模型异常或输出校验失败",
      模型回答: "回答及引文校验通过",
    };
    return {
      question,
      intent: id,
      decision_source: source,
      rule_match: source === "规则" && classification(q).intent === id
        ? classification(q).matched
        : null,
      model_confidence: confidence,
      model_intent: modelIntent,
      calibrated_probability: calibrated?.p ?? null,
      calibration_version: calibrated?.version ?? null,
      distribution: calibrated?.distribution ?? null,
      model_version: source === "规则" ? "rules-2" : modelVersion,
      retrieval,
      route,
      text,
      refs,
      reason: reasons[route],
      offer: ["人工入口", "安全指引"].includes(route),
    };
  }
  function ask(text) {
    if ((ctx.count || 0) >= 3 || (repeated && previousPrompt === text)) {
      ctx.pending = "";
      return finish("建单", "需要人工协助。");
    }
    ctx.count = (ctx.count || 0) + 1;
    ctx.pending = vague ? ctx.pending || question : q;
    ctx.lastInput = question;
    ctx.lastPrompt = text;
    return finish("澄清", text);
  }
  if (intent === "STATUS") return finish("人工入口", status);
  if (intent === "RISK")
    return finish(
      "安全指引",
      /账号|账户|验证码/.test(q)
        ? "请勿发送验证码。账户变更需要人工核验，需要我帮您转接吗？"
        : /其他企业|权限/.test(q)
          ? "无法提供其他企业的业务信息。"
          : "审批结果以实际审核为准，客服无法承诺获批或额度。",
    );
  if (intent === "HANDOFF") return finish("建单", "申请人工协助。");
  // 运营可使用“FAQ：完整问题”标题发布固定问答，身份及状态路由优先。
  docs = (typeof docs === "function" ? docs() : docs).filter(isPublicEvidence);
  const normalizeQuestion = (s) => s.replace(/[，,。！？?!\s]/g, "");
  const aliases = docs.filter(
    (d) =>
      d.reviewed &&
      /^FAQ[：:]/i.test(d.title) &&
      [normalizeQuestion(q), normalizeQuestion(question)].includes(
        normalizeQuestion(d.title.slice(4)),
      ),
  );
  if (aliases.length === 1) return finish("FAQ", aliases[0].text, aliases);
  if (aliases.length > 1)
    return finish(
      "知识冲突",
      "当前发布的资料对这项要求有不同说法，需要核实。",
      aliases,
    );
  if (!docs.length)
    return finish("证据不足", "当前没有已发布的资料可回答这个问题。");
  // “开发票需要哪些资料”中的资料只是所问字段。先核对办理事项，再决定是否追问渠道或产品。
  if (intent === "MATERIAL" || /多久|几天|时长/.test(q)) {
    const request = normalize(q).match(
      /^(.*?)\s*(?:需要|要准备|需提交|需上传|要多久|多久|要几天|几天|时长|要哪些|的资料|的材料)/,
    );
    const subject = (request?.[1] || "").replace(
      /^(?:请问|请教|您好|你好|我想知道|我想|我要|我的|我们|我|关于|办理|申请|在平台上|在平台)+/,
      "",
    );
    if (
      subject.length >= 2 &&
      !/注册|融资|签约|资金方|审批|审核|放款|保理付|订E融|电子债权|资料|材料|一般|通常|大概|这个|那个|请问|你们|这边|什么|准备/.test(
        subject,
      )
    ) {
      const evidence = docs.filter(
        (d) =>
          (d.reviewed || approved.has(d.id)) &&
          !/^FAQ[：:]/i.test(d.title) &&
          (d.title.includes(subject) || d.text.includes(subject)),
      );
      if (!evidence.length)
        return finish("证据不足", "当前资料未说明这项业务的办理要求。");
      const field =
        intent === "MATERIAL" ? /上传|提交|提供|材料|资料/ : /天|日|小时|分钟/;
      const answer = evidence.filter(
        (d) => d.title.includes(subject) && field.test(d.text),
      );
      if (answer.length === 1)
        return finish("知识指引", answer[0].text, answer);
    }
  }
  if (intent === "GUIDE" && /密码/.test(q)) {
    const topic = /忘记|找回|重置/.test(q)
      ? /找回密码|重置密码|密码重置/
      : /修改密码|更改密码|密码修改/;
    const guide = docs.filter(
      (d) => topic.test(d.title) && (d.reviewed || approved.has(d.id)),
    );
    if (
      guide.length &&
      new Set(guide.map((d) => d.name + "|" + d.v + "|" + d.title)).size ===
        1 &&
      guide.some((d) => /点击|进入|选择|打开/.test(d.text))
    ) {
      return finish(
        "知识指引",
        guide
          .toSorted((a, b) => a.line - b.line)
          .map((d) => d.text)
          .join("\n"),
        guide,
      );
    }
  }
  if (["GUIDE", "ERROR"].includes(intent))
    return finish(
      "证据不足",
      /密码|口令/.test(q)
        ? "当前资料未提供密码办理指引。请勿在对话中发送密码或验证码。"
        : "当前资料无法确认这一操作。",
    );
  if (/^(账户|账号|登录|平台)问题$/.test(shortQuestion))
    return ask("您在办理哪项账户操作，遇到了什么情况？");
  if (/^(?:我想咨询|咨询)?注册问题$/.test(shortQuestion))
    return ask("您想了解注册需要的资料、审批时长，还是签约步骤？");
  if (/^(?:我想咨询|咨询)?融资问题$/.test(shortQuestion))
    return ask("您想了解融资资料、资金方、利率，还是本人业务进度？");
  if (intent === "UNKNOWN") {
    const topic = shortQuestion
      .replace(
        /请问|请教|你好|您好|我想|我有|问一下|咨询|一个|一些|一下|有点|这个|那个|有个|问题|事情|帮忙|帮我|看看|请帮|不知道|怎么|怎么办|无法|操作|处理|不了|的|了|吗|呢/g,
        "",
      )
      .trim();
    if (source === "百炼意图模型" && modelIntent !== "UNKNOWN" && (vague || p || ch || calibrated))
      return ask("请再说明您想办理的事项，或页面上遇到的问题。");
    if (!vague && topic.length >= 2)
      return finish("证据不足", "目前的服务资料没有覆盖您提到的事项。");
    const prompts = [
      "您想咨询哪件事？例如注册资料、融资规则或本人进度。",
      "请说一下您正在办理的事项，或页面上遇到的问题。",
      "您能用一句话描述想完成的操作吗？",
    ];
    return ask(prompts[Math.min(ctx.count || 0, 2)]);
  }
  let title = p,
    pattern,
    answer,
    materialFields,
    all = false,
    exact = false;
  const firstLogin = /首次登录|第一次登录|注册完成后.{0,4}登录/.test(q);
  const signing = /签|协议|合同/.test(q);
  if (
    firstLogin ||
    q.includes("注册") ||
    (!p && ch && !/融资|资金方|利率/.test(q))
  ) {
    if (!ch && !firstLogin) {
      if (!docs.some((d) => /^(线上注册|线下注册|注册说明)$/.test(d.title)))
        return finish("证据不足", "当前资料未提供注册办理说明。");
      return ask("您办线上还是线下注册？");
    }
    title = ch + "注册";
    if (/多久|几天|时长/.test(q)) {
      title = "注册说明";
      pattern = new RegExp("^" + ch + "注册");
      answer =
        "《注册文档》列出的" +
        ch +
        "注册参考时长是 " +
        (ch === "线上" ? "0.5–1" : "1–3") +
        " 天。";
      exact = true;
    } else if (firstLogin) {
      title = "注册完成操作";
      pattern = /首次/;
      if (signing)
        answer =
          "首次登录时，需阅读并签署《隐私与政策》《平台行为准则》《个人信息授权书》。";
    } else if (intent === "MATERIAL" && !/流程|步骤/.test(q)) {
      materialFields = registrationMaterialFields[ch];
      all = true;
    } else if (signing && intent !== "MATERIAL") {
      if (ch === "线上") {
        if (/授权书|代法人|非法人/.test(q)) {
          pattern = /下载授权书/;
          answer = "由非法人办理线上注册时，需下载授权书，签署盖章后上传。";
        } else if (/用户注册协议/.test(q)) {
          pattern = /上传相关材料.*用户注册协议/;
          answer =
            "线上注册时，《用户注册协议》列在上传材料中。对于这份协议，现有资料只说明了上传要求。";
        } else {
          pattern = /初审通过后.*签署合同/;
          answer =
            "初审通过后，请由操作人在客户端完成人脸识别并签署合同。" +
            (/协议|哪.{0,4}(合同|文件)|什么合同/.test(q)
              ? "注册指引将这份文件称为“合同”，未列出具体协议名称。"
              : "");
        }
      } else {
        pattern = /初审|授权书/.test(q)
          ? /初审通过后.*个人信息授权书/
          : /终审|用户注册协议/.test(q)
            ? /终审通过后.*用户注册协议/
            : /初审通过后.*个人信息授权书|终审通过后.*用户注册协议/;
        all = true;
      }
    } else if (/材料|资料|步骤|流程|交什么|怎么注册|如何注册/.test(q)) {
      pattern = /^\d+\./;
      all = true;
    }
  } else if (!p && signing && !q.includes("融资"))
    return ask("您想了解注册时怎么签署文件，还是办理融资时要签哪份协议？");
  else if (!p && ["MATERIAL", "RULE", "FLOW"].includes(intent)) {
    const topic = /资金方|金融机构/.test(q)
      ? /金融机构/
      : /利率|定价/.test(q)
        ? /利率/
        : null;
    if (
      topic &&
      !docs.some((d) => products.includes(d.title) && topic.test(d.text))
    )
      return finish("证据不足", "当前产品资料未说明这项规则。");
    if (/^(还要多久|要多久)$/.test(shortQuestion))
      return ask("您想问注册参考时长，还是本人业务的办理进度？");
    if (intent === "MATERIAL" && !/融资/.test(q))
      return ask("您想了解注册资料，还是办理融资需要的资料？");
    return ask("您办理的是电子债权平台、保理付还是订E融？");
  } else if (/资金方|金融机构/.test(q)) {
    pattern = /金融机构/;
    answer = "金融机构由运营方指定，融资企业可在客户端查看。";
    exact = true;
  } else if (/到账/.test(q) && p === "订E融") {
    pattern = /审批时长/;
    answer = "文档列的是 1–3 天的审批时长，无法据此确定到账日。";
  } else if (/利率|定价/.test(q)) pattern = /利率/;
  else if (/上传|材料|资料/.test(q)) {
    pattern = /融资时需上传/;
    answer = "请上传贸易合同和采购订单。";
  } else if (/比例|全额/.test(q)) pattern = /最高比例/;
  else if (/多久|几天|时长/.test(q)) pattern = /时长/;
  else if (signing) {
    pattern = /确权/.test(q)
      ? /确权确认书/
      : /开单/.test(q)
        ? /开单确认书/
        : /融资协议/;
  } else if (/循环/.test(q)) pattern = /循环/;
  else if (/金额|到期/.test(q))
    pattern = q.includes("到期") ? /到期日/ : /融资金额/;
  ctx.pending = "";
  ctx.count = 0;
  const scoped = docs.filter(
    (d) =>
      d.title === title || (p && d.product === p && (!d.channel || d.channel === ch)),
  );
  const candidates = scoped.filter(
    (d) =>
      (materialFields
        ? materialFields.some((field) => field.pattern.test(d.text))
        : pattern?.test(d.text)),
  );
  if (!candidates.length)
    return finish(
      "证据不足",
      p === "订E融" && /利率|定价/.test(q)
        ? "《产品介绍》没有列出订E融的利率。"
        : "当前资料不足以确认这项要求。",
    );
  if (
    new Set(candidates.map((x) => x.name)).size > 1 ||
    (!all && candidates.length > 1 && !/签/.test(q))
  )
    return finish(
      "知识冲突",
      "当前发布的资料对这项要求有不同说法，需要核实。",
      candidates,
    );
  const faq =
    exact &&
    [
      "保理付走哪家资金方",
      "电子债权平台走哪家资金方",
      "注册要几天线下",
      "注册要几天线上",
    ].includes(normalize(q));
  let sorted;
  try {
    sorted = faq
      ? candidates
      : rank(q + " " + title + " " + (pattern?.source || ""), candidates);
  } catch {
    return {
      ...finish("证据不足", "知识检索暂不可用。"),
      reason: "retrieval_down",
    };
  }
  if (!faq && vectorSearch) {
    retrieval = { method: "BM25", embedding_model: embeddingModel, vector_status: "索引未就绪" };
    try {
      const semantic = await vectorSearch(
        [q, p, ch].filter(Boolean).join(" "),
        scoped.filter((part) => part.reviewed || approved.has(part.id)),
      );
      if (semantic.length) {
        const key = (part) => part.name + "|" + part.id;
        const lexicalRanks = new Map(sorted.map((part, i) => [key(part), i + 1]));
        const semanticRanks = new Map(semantic.map(({ part }, i) => [key(part), i + 1]));
        const reciprocal = (rank) => rank ? 1 / (60 + rank) : 0;
        const score = (part) => reciprocal(lexicalRanks.get(key(part))) + reciprocal(semanticRanks.get(key(part)));
        sorted = candidates.toSorted((a, b) => score(b) - score(a));
        retrieval = {
          method: "混合检索",
          embedding_model: embeddingModel,
          vector_status: "已参与排序",
        };
      }
    } catch {
      retrieval.vector_status = "向量服务异常，已回退";
    }
  }
  let refs = all ? candidates : sorted.slice(0, 3);
  if (!refs.length || refs.some((x) => !approved.has(x.id) && !x.reviewed))
    return finish("证据不足", "这项资料需要人工核实。");
  let template;
  if (materialFields) {
    const lines = [];
    for (const field of materialFields) {
      const values = new Set(
        refs
          .flatMap((ref) => ref.text.split(/\r?\n/))
          .map((line) => line.match(field.pattern))
          .filter(Boolean)
          .map(field.format),
      );
      if (values.size > 1)
        return finish("知识冲突", "这项材料要求需要核实。", refs);
      if (!values.size)
        return finish("证据不足", "当前资料不足以确认完整的注册材料清单。");
      lines.push(...values);
    }
    template = lines.join("\n\n");
  } else {
    template =
      (refs.every((x) => approved.has(x.id)) && answer) ||
      refs.map((x) => x.text.replace(/\\([.+-])/g, "$1")).join("\n");
  }
  if (/定价/.test(q) && pattern?.source === "利率")
    template += "\n文档列出了利率范围，具体定价及其他费用请以实际业务为准。";
  if (process.env.LLM_API_KEY && !faq) {
    try {
      let r = await model(
        prompts.answer +
          '当前动作使用审核模板。仅可逐字返回给定审核模板，输出 JSON {action:"answer",text,claims:[{text,source_id}]}。',
        {
          question: q,
          template,
          evidence: refs.map(({ id, text }) => ({ id, text })),
        },
      );
      if (
        r.action === "answer" &&
        r.text === template &&
        r.claims?.length &&
        r.claims.every((c) =>
          refs.some(
            (d) =>
              d.id === c.source_id &&
              typeof c.text === "string" &&
              c.text.trim() &&
              d.text.includes(c.text),
          ),
        )
      )
        return finish("模型回答", template, refs);
    } catch {}
    return finish("审核模板", template, refs);
  }
  return finish(faq ? "FAQ" : retrieval?.method || "BM25", template, refs);
}
