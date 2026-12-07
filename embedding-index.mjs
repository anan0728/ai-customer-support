import { createHash } from "node:crypto";
import {
  embeddingBase,
  embeddingModel,
  embedTexts,
} from "./model-providers.mjs";

export function createEmbeddingIndex(db, tenant) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS embeddings (tenant TEXT, id TEXT, vector TEXT, PRIMARY KEY (tenant,id))",
  );
  const select = db.prepare(
    "SELECT vector FROM embeddings WHERE tenant=? AND id=?",
  );
  const insert = db.prepare("INSERT OR REPLACE INTO embeddings VALUES (?,?,?)");
  const enabled = () => Boolean(process.env.SILICONFLOW_API_KEY);
  const input = (part) => part.title + "\n" + part.text;
  const key = (part) =>
    createHash("sha256")
      .update(JSON.stringify([embeddingBase(), embeddingModel, input(part)]))
      .digest("hex");
  let indexing;

  function refresh(parts) {
    if (!enabled()) return;
    if (indexing) return indexing;
    const pending = new Map(parts.map((part) => [key(part), input(part)]));
    for (const id of pending.keys())
      if (select.get(tenant, id)) pending.delete(id);
    if (!pending.size) return;
    indexing = (async () => {
      const entries = [...pending];
      for (let i = 0; i < entries.length; i += 16) {
        const batch = entries.slice(i, i + 16);
        const vectors = await embedTexts(batch.map(([, text]) => text));
        for (const [j, [id]] of batch.entries())
          insert.run(tenant, id, JSON.stringify(vectors[j]));
      }
    })().finally(() => {
      indexing = null;
    });
    return indexing;
  }

  async function search(question, parts) {
    if (!enabled() || !parts.length) return [];
    const indexed = parts.map((part) => ({
      part,
      stored: select.get(tenant, key(part)),
    }));
    // 构建期间继续使用 BM25，避免因索引只覆盖部分片段而改变检索范围。
    if (indexed.some(({ stored }) => !stored)) return [];
    const [query] = await embedTexts([question]);
    return indexed
      .map(({ part, stored }) => {
        const vector = JSON.parse(stored.vector);
        if (vector.length !== query.length || !vector.every(Number.isFinite))
          throw Error("本地向量格式不符");
        const similarity = vector.reduce(
          (sum, component, i) => sum + component * query[i],
          0,
        );
        return { part, similarity };
      })
      .sort((a, b) => b.similarity - a.similarity);
  }
  return { refresh, search };
}
