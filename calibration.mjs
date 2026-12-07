import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
const intents = new Set(
  "FLOW MATERIAL RULE GUIDE ERROR STATUS RISK HANDOFF UNKNOWN".split(" "),
);
const bucket = (intent, score, scoreSource) =>
  intent + "-" + (scoreSource === "intent_label" ? "label" : Math.min(4, Math.floor(score * 5)));
// 两组真实样本按会话隔离。仅启用在独立验证组有足够样本且通过可靠性检查的分箱。
export function fit(data) {
  const scoreSource = data.scoreSource || "model_self_score";
  if (
    data.origin !== "real_labeled" ||
    !data.reviewedBy?.trim() ||
    !data.model ||
    !data.version ||
    !["model_self_score", "intent_label"].includes(scoreSource)
  )
    throw Error("校准集缺少来源、模型、版本或复核人");
  const samples = new Set(),
    splits = new Map(),
    groups = new Map();
  for (const row of data.rows) {
    const { id, session, split, predicted, actual, score } = row;
    if (
      !id ||
      samples.has(id) ||
      !session ||
      !["fit", "validate"].includes(split) ||
      !intents.has(predicted) ||
      !intents.has(actual) ||
      (scoreSource === "intent_label"
        ? score != null
        : !Number.isFinite(score) || score < 0 || score > 1)
    )
      throw Error("校准样本无效");
    if (splits.has(session) && splits.get(session) !== split)
      throw Error("拟合与验证会话重叠");
    samples.add(id);
    splits.set(session, split);
    const k = bucket(predicted, score, scoreSource),
      g = groups.get(k) || { fit: [], validate: [] };
    g[split].push(actual);
    groups.set(k, g);
  }
  const bins = {};
  for (const [k, g] of groups) {
    if (g.fit.length < 30 || g.validate.length < 30) continue;
    const counts = Object.fromEntries(
      [...intents].map((i) => [
        i,
        g.fit.filter((x) => x === i).length / g.fit.length,
      ]),
    );
    const predicted = k.split("-")[0],
      rate =
        g.validate.filter((x) => x === predicted).length / g.validate.length;
    if (
      Math.abs(counts[predicted] - rate) <= 0.1 &&
      counts[predicted] === Math.max(...Object.values(counts))
    )
      bins[k] = {
        distribution: counts,
        fit: g.fit.length,
        validate: g.validate.length,
        observed: rate,
      };
  }
  return {
    model: data.model,
    scoreSource,
    version:
      data.version +
      "-" +
      createHash("sha256")
        .update(JSON.stringify(data))
        .digest("hex")
        .slice(0, 12),
    bins,
  };
}
const config = process.env.CALIBRATION_FILE
  ? fit(JSON.parse(readFileSync(process.env.CALIBRATION_FILE, "utf8")))
  : null;
export function lookup(intent, score, model = process.env.LLM_MODEL, scoreSource = "model_self_score") {
  if (!config || config.model !== model || config.scoreSource !== scoreSource ||
      (scoreSource === "model_self_score" && score === null))
    return null;
  const bin = config.bins[bucket(intent, score, scoreSource)];
  return bin
    ? {
        distribution: bin.distribution,
        p: bin.distribution[intent],
        version: config.version,
      }
    : null;
}
