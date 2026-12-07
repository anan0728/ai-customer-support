import { randomUUID } from "node:crypto";
const minute = 60_000;
function notify(chat, text, at, kind) {
  chat.msg.push({
    id: randomUUID(),
    role: "系统",
    kind,
    text,
    time: new Date(at).toISOString(),
  });
}
export function closeCase(chat, reason, at, actor) {
  if (chat.state !== "待处理") return false;
  chat.state = "人工解决";
  chat.end = new Date(at).toISOString();
  Object.assign(chat.workOrder, {
    closed_at: chat.end,
    closed_by: actor,
    close_reason: reason,
  });
  notify(
    chat,
    reason === "客户超时"
      ? "因未收到您的回复，本次咨询已自动办结。如需继续咨询，可发起新对话。"
      : "本次咨询已由客服办结，如有其他问题，可发起新咨询。",
    at,
    "closed",
  );
  return true;
}
// 从最后一次真人发言判定轮到谁回复。接单、投票、轮询都不刷新计时。
export function advanceInactivity(chat, at) {
  if (chat?.state !== "待处理") return false;
  const last = chat.msg.findLast((m) => m.role === "客户" || m.role === "人工");
  if (last?.role !== "人工") return false;
  const start = Date.parse(last.time),
    deadline = start + 30 * minute;
  if (at < start + 25 * minute) return false;
  const lastEvent = chat.msg.at(-1);
  if (lastEvent.kind !== "idle-warning") {
    // 离线重启错过整段提醒窗口时，仍给客户五分钟回复。
    const expires = at >= deadline ? at + 5 * minute : deadline;
    const clock = new Intl.DateTimeFormat("zh-CN", {
      timeZone: "Asia/Shanghai",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(expires);
    notify(
      chat,
      "还需要帮助吗？如在 " +
        clock +
        " 前未收到您的回复，本次咨询将自动办结。回复一条消息即可继续。",
      at,
      "idle-warning",
    );
    chat.msg.at(-1).deadline = expires;
    return true;
  }
  if (at >= lastEvent.deadline) return closeCase(chat, "客户超时", at, "系统");
  return false;
}
