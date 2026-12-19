// 尾部窗口上下文的会话数据抽取（纯函数，零 DOM、零宿主依赖）。
//
// 为什么不再扫 DOM：宿主聊天 DOM 属于宿主实现（class 名带哈希、会随版本变），
// 插件去遍历它既脆又越界。宿主通过 slot 标准 props 把会话数据递出来，
// 这里只消费那份契约：
//
//   节点（ChatConversationViewNode）
//     { key, kind, id, target, data, anchorSeq, location, visibility }
//
//   文本字段（按 Chat 契约取，字段名以宿主为准）
//     kind 'user' / 'steering'   → data.content: ContentBlock[]  → type==='text' 的 text
//     kind 'assistant-step'       → data.blocks:  AssistantBlock[] → kind==='text' 的 text
//     其它 kind（context / turn-trigger / tool / command …）不是对话正文，跳过
//
// 宿主自带的导航预览只留 50（问）/120（答）字，够画侧栏、不够做场景推断，
// 所以这里取全文，再按尾部窗口预算截断。

/** 上下文条数硬上限（与设置面板 0..10 对齐）。 */
export const CHAT_CTX_MAX_MESSAGES = 10;
/** 上下文总长上限（字）。 */
export const CHAT_CTX_MAX_CHARS = 3000;
/** 单条消息上限（字）。 */
export const CHAT_CTX_MSG_CHARS = 800;

/** 条目的角色标记（写进上下文，让模型知道谁说的）。 */
const ROLE_LABEL = { user: '用户：', assistant: '助手：' };

/**
 * 取一条用户消息的纯文本。
 * @param {any} data 节点 data（UserMessageNode / SteeringMessageNode 形状）
 * @returns {string} 拼接后的文本；无文本返回 ''
 */
export function extractUserText(data) {
  const content = data && Array.isArray(data.content) ? data.content : [];
  return content
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n')
    .trim();
}

/**
 * 取一条助手回复的纯文本（只取 text 块，reasoning / tool-call 不进上下文）。
 * @param {any} data 节点 data（AssistantChatData 形状）
 * @returns {string} 拼接后的文本；无文本返回 ''
 */
export function extractAssistantText(data) {
  const blocks = data && Array.isArray(data.blocks) ? data.blocks : [];
  return blocks
    .filter((b) => b && b.kind === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n')
    .trim();
}

/**
 * 把宿主节点数组转成按时间排序的对话条目。
 * 隐藏节点（visibility==='hidden'）与空文本节点都会被丢掉。
 * @param {readonly any[]} nodes 宿主会话节点数组
 * @returns {{role: 'user'|'assistant', text: string}[]}
 */
export function collectChatEntries(nodes) {
  if (!Array.isArray(nodes)) return [];
  const picked = [];
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    if (node.visibility === 'hidden') continue;
    let role = '';
    let text = '';
    if (node.kind === 'user' || node.kind === 'steering') {
      role = 'user';
      text = extractUserText(node.data);
    } else if (node.kind === 'assistant-step') {
      role = 'assistant';
      text = extractAssistantText(node.data);
    } else {
      continue;
    }
    text = text.trim();
    if (!text) continue;
    const seq = Number.isFinite(node.anchorSeq)
      ? node.anchorSeq
      : (node.data && Number.isFinite(node.data.seq) ? node.data.seq : picked.length);
    picked.push({ role, text, seq });
  }
  picked.sort((a, b) => a.seq - b.seq);
  return picked.map((e) => ({ role: e.role, text: e.text }));
}

/**
 * 组装尾部窗口文本：从最近一条往回装，直到条数或总长预算用尽。
 * @param {readonly {role: string, text: string}[]} entries 对话条目
 * @param {{maxMessages?: number, maxChars?: number, msgChars?: number}} [options]
 * @returns {{text: string, kept: number, total: number, partsLens: number[]}}
 */
export function buildTailWindow(entries, options) {
  const opts = options || {};
  const maxMessages = Number.isFinite(opts.maxMessages)
    ? Math.max(0, Math.min(CHAT_CTX_MAX_MESSAGES, Math.trunc(opts.maxMessages)))
    : CHAT_CTX_MAX_MESSAGES;
  const maxChars = Number.isFinite(opts.maxChars) && opts.maxChars > 0 ? opts.maxChars : CHAT_CTX_MAX_CHARS;
  const msgChars = Number.isFinite(opts.msgChars) && opts.msgChars > 0 ? opts.msgChars : CHAT_CTX_MSG_CHARS;
  const empty = { text: '', kept: 0, total: 0, partsLens: [] };
  if (!Array.isArray(entries) || !entries.length || maxMessages <= 0) return empty;
  const recent = entries.slice(-maxMessages);
  const parts = [];
  const partsLens = [];
  let total = 0;
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    const entry = recent[i];
    const label = ROLE_LABEL[entry.role] || '';
    // 单条上限含角色标记：正文可用长度 = 上限 - 标记长度
    const bodyBudget = Math.max(0, msgChars - label.length);
    const body = entry.text.length > bodyBudget ? entry.text.slice(0, bodyBudget) : entry.text;
    const line = label + body;
    if (total + line.length > maxChars) break;
    parts.unshift(line);
    partsLens.unshift(line.length);
    total += line.length;
  }
  return { text: parts.join('\n---\n'), kept: parts.length, total, partsLens };
}
