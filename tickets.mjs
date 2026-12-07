// write 必须将工单和消息作为一次原子变更保存。回执丢失时按事件键核对。
export function commitTurn(chat, event, write, read) {
  try {
    write(chat);
    return chat;
  } catch (error) {
    if (event) {
      const saved = read(chat.id);
      if (saved?.msg.some((m) => m.id === event && m.role === "客户"))
        return saved;
    }
    throw error;
  }
}
// 未来的金融系统适配器须在独立鉴权、对象校验和新鲜度验收后接入。
export const financialQueries = Object.freeze({ enabled: false, lookup: null });
