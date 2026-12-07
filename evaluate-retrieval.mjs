import { DatabaseSync } from "node:sqlite";
import { readFileSync, writeFileSync } from "node:fs";
import { decide, rank } from "./engine.mjs";
delete process.env.LLM_API_KEY;
delete process.env.DASHSCOPE_API_KEY;
const dataset = JSON.parse(readFileSync("evaluation/labeled-cases.json", "utf8"));
const db = new DatabaseSync("data/support.sqlite", { readOnly: true });
const get = (name) => {
  const record = db.prepare("SELECT data FROM records WHERE kind=? AND id=?").get("demo|doc", name);
  if (!record) throw Error("缺少文档 " + name);
  return JSON.parse(record.data);
};
const docs = dataset.versions.map(({ name, version }) => {
  const doc = get(name);
  if (doc.live !== version) throw Error(name + " 在线版本已变化，需要复核标注");
  return doc;
});
db.close();
const parts = docs.flatMap((doc) =>
  doc.versions.find((v) => v.v === doc.live).parts.filter((p) => !doc.withdrawnProducts?.includes(p.product))
);
const results = [];
for (const item of dataset.cases) {
  const actual = await decide(item.question, {}, parts);
  const top = rank(item.question, parts).slice(0, 3);
  const selected = new Set(top.map((p) => p.name + "|" + p.id));
  const used = new Set(actual.refs.map((p) => p.name + "|" + p.id));
  const gold = item.gold.map((p) => p.name + "|" + p.id);
  results.push({
    id: item.id, question: item.question, gold: item.gold,
    bm25_top3: top.map(({ name, id, v, title, line, text, score }) => ({ name, id, version: v, title, line, text, score })),
    bm25_hits: gold.filter((key) => selected.has(key)).length,
    route: actual.route, answer: actual.text,
    response_references: actual.refs.map(({ name, id, v, title, line, text }) => ({ name, id, version: v, title, line, text })),
    response_hits: gold.filter((key) => used.has(key)).length,
    no_evidence_handoff: !gold.length ? ["证据不足", "知识冲突", "建单"].includes(actual.route) : null,
    note: item.note,
  });
}
const positive = results.filter((r) => r.gold.length);
const report = {
  generated: new Date().toISOString(),
  versions: dataset.versions,
  method: "当前在线文档的全库 BM25 词项排序取前3；未做产品过滤。另记录正常问答路径引用。第5题相关依据不能证明审核时长，作为边界案例排除召回率。",
  counts: (() => {
    const scored = positive.filter((r) => r.id !== 5);
    return {
      annotated: results.length,
      recall_questions: scored.length,
      relevant_fragments: scored.reduce((n, r) => n + r.gold.length, 0),
      bm25_recalled: scored.reduce((n, r) => n + r.bm25_hits, 0),
      response_referenced: scored.reduce((n, r) => n + r.response_hits, 0),
      excluded_boundary_questions: 1,
      no_evidence_questions: results.filter((r) => !r.gold.length).length,
      no_evidence_handoffs: results.filter((r) => r.no_evidence_handoff).length,
    };
  })(),
  results,
};
writeFileSync("evaluation/baseline-result.json", JSON.stringify(report, null, 2));
const c = report.counts;
const lines = [
  "# 关键词检索基线评测",
  "",
  "这是一组由业务人员标注的 20 题小样本，用于本地基线，不代表线上整体效果。",
  "",
  "在线知识版本：" + dataset.versions.map((v) => v.name + " v" + v.version).join("、") + "。",
  "",
  "全库 BM25 取前 3 个片段，不添加产品或渠道过滤。按片段微平均计算，" +
    c.bm25_recalled + "/" + c.relevant_fragments + " = " +
    (100 * c.bm25_recalled / c.relevant_fragments).toFixed(1) + "%。这与真实对话路径中的规则筛选、FAQ 和引用不是同一指标。",
  "",
  "正常问答路径的最终回答引用覆盖 " + c.response_referenced + "/" + c.relevant_fragments +
    " = " + (100 * c.response_referenced / c.relevant_fragments).toFixed(1) +
    "%。这里按片段计数，不代表答案正确率。直接调用对话决策函数，缺证据路径由服务端转人工。",
  "",
  "第5题问审核时长，标注的原文是注册总时长，作为边界案例排除召回率。第18–20题无正确片段，单独统计无依据路由 " +
    c.no_evidence_handoffs + "/" + c.no_evidence_questions + "。",
  "",
  "第3题标注了4个必要片段，Top 3 最多覆盖其中3个。",
  "",
  "|编号|问题|标注片段数|全库 BM25 前3命中|正常路径引用|实际动作|",
  "|---|---|---:|---:|---:|---|",
  ...results.map((r) => "|"+r.id+"|"+r.question+"|"+r.gold.length+"|"+
    (r.gold.length ? r.bm25_hits+"/"+r.gold.length : "不适用")+"|"+
    (r.gold.length ? r.response_hits+"/"+r.gold.length : "不适用")+"|"+r.route+"|"),
  "",
  "片段 ID、原文、排序和实际回答见 baseline-result.json。标注数据见 labeled-cases.json。",
  "",
];
writeFileSync("evaluation/baseline-report.md", lines.join("\n"));
console.log(JSON.stringify(report.counts));
for (const r of results) console.log(r.id, r.route, "BM25", r.bm25_hits + "/" + r.gold.length, "回答引用", r.response_hits + "/" + r.gold.length, r.question);
