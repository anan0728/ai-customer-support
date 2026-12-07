const day = (t) =>
  new Date(Date.parse(t) + 28800000).toISOString().slice(0, 10);
export function previousPeriod(from, to) {
  const datePattern = /^\d{4}-\d{2}-\d{2}$/;
  if (!datePattern.test(from) || !datePattern.test(to)) return null;
  const start = Date.parse(from);
  const end = Date.parse(to);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  const oneDay = 86400000;
  const calendarDate = (time) => new Date(time).toISOString().slice(0, 10);
  return {
    from: calendarDate(start - (end - start + oneDay)),
    to: calendarDate(start - oneDay),
  };
}
export function metrics(rows, from, to) {
  let within = (t) => day(t) >= from && day(t) <= to,
    s = rows.filter((x) => x.msg.length && within(x.start)),
    requests = rows.flatMap((x) =>
      x.msg.filter(
        (m) => m.role === "客户" && Number.isFinite(m.ms) && within(m.time),
      ),
    ),
    kb = s
      .flatMap((x) => x.msg.flatMap((m) => m.tasks || []))
      .filter((t) =>
        [
          "FAQ",
          "BM25",
          "混合检索",
          "知识指引",
          "知识冲突",
          "证据不足",
          "审核模板",
          "模型回答",
        ].includes(t.route),
      ),
    ratio = (a, b) => (b ? a / b : null);
  return {
    cards: [
      s.length,
      ratio(s.filter((x) => x.state === "AI解决").length, s.length),
      ratio(s.filter((x) => x.ticket).length, s.length),
      ratio(
        kb.filter((t) =>
          ["FAQ", "BM25", "混合检索", "知识指引", "审核模板", "模型回答"].includes(t.route),
        ).length,
        kb.length,
      ),
      ratio(requests.reduce((n, m) => n + m.ms, 0) / 1000, requests.length),
    ],
    detail: [
      s,
      s.filter((x) => x.state === "AI解决"),
      s.filter((x) => x.ticket),
      kb,
      requests.toSorted((a, b) => b.ms - a.ms),
    ],
    trend: Object.entries(Object.groupBy(s, (x) => day(x.start)))
      .sort()
      .map(([date, r]) => ({
        date,
        count: r.length,
        rate: r.filter((x) => x.state === "AI解决").length / r.length,
      })),
  };
}
