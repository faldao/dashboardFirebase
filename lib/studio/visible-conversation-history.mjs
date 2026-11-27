const messages = value => Array.isArray(value) ? value.filter(item => item && ['user', 'assistant'].includes(item.role) && typeof item.content === 'string' && item.content.trim())
  .map(({ role, content }) => ({ role, content })) : [];
const same = (left, right) => left?.role === right?.role && left?.content === right?.content;

/** Inspector projection only. Runtime-owned visible messages replace an API's unseen ending. */
export function visibleConversationHistory(serverHistory, runtimeHistory) {
  const server = messages(serverHistory), visible = messages(runtimeHistory);
  if (!visible.length) return [];
  let best = null;
  for (let start = 0; start < server.length; start++) {
    let count = 0;
    while (count < visible.length && same(server[start + count], visible[count])) count++;
    if (count && (!best || count >= best.count)) best = { start, count };
  }
  return best ? [...server.slice(0, best.start), ...visible] : visible;
}
