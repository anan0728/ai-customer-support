import { chunks, digest, terms } from "./engine.mjs";
// 只允许引用现有原文行。修改分组或标签时，原始 Markdown 保持可审计。
export function regroup(version, name, rows) {
  const original = chunks(version.raw, name, version.v),
    byLine = new Map(
      original.flatMap((p) => p.paragraph_ids.map((line) => [line, p])),
    );
  if (!Array.isArray(rows) || !rows.length) throw Error("需要切片分组");
  const seen = new Set(),
    parts = rows.map((row) => {
      if (!Array.isArray(row.lines) || !row.lines.length)
        throw Error("需要原文行号");
      const group = [...new Set(row.lines.map((n) => byLine.get(n)))],
        first = group[0];
      if (
        !first ||
        group.some(
          (p, i) =>
            !p || p.title !== first.title || (i && p.line <= group[i - 1].line),
        )
      )
        throw Error("不能跨标题合并或改变原文顺序");
      if (
        JSON.stringify(group.flatMap((p) => p.paragraph_ids)) !==
        JSON.stringify(row.lines)
      )
        throw Error("表格必须保留表头和全部条件");
      if (first.product && row.product && row.product !== first.product)
        throw Error("产品标签与原文不一致");
      if (first.channel && row.channel && row.channel !== first.channel)
        throw Error("渠道标签与原文不一致");
      const text = group.map((x) => x.text).join("\n"),
        id = digest(name + "|" + first.title + "|" + text).slice(0, 16),
        overlap = row.lines.filter((n) => seen.has(n)).length;
      row.lines.forEach((n) => seen.add(n));
      return {
        ...first,
        id,
        chunk_id: id,
        text,
        terms: terms(first.title + " " + text),
        paragraph_ids: row.lines,
        overlap,
        product: row.product || first.product,
        channel: row.channel || first.channel,
      };
    });
  if (seen.size !== byLine.size) throw Error("分组遗漏原文段落");
  return parts;
}
