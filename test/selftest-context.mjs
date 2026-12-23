// 尾部窗口上下文自测：校验 buildContextPrompt（纯函数）、会话抽取（chat-context.js）
// 与 client 采集契约。
// 用法：node selftest-context.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';

const { buildContextPrompt, MAX_CONTEXT_CHARS, DRAFT_AUTO_CONTEXT_MIN } =
  await import('../index.js');
const CTX = await import('../chat-context.js');

// ---- buildContextPrompt ----
// 1) 无上下文：原样返回
assert.equal(buildContextPrompt('帮我写个函数', ''), '帮我写个函数');
assert.equal(buildContextPrompt('帮我写个函数', '   \n  '), '帮我写个函数');
assert.equal(buildContextPrompt('帮我写个函数', undefined), '帮我写个函数');

// 2) 有上下文：包含上下文、指令、豁免/忽略提示
const withCtx = buildContextPrompt('继续优化这个', '上一条：分析日志\n上一条：修了个 bug');
assert.ok(withCtx.includes('上一条：分析日志'), '应包含上下文内容');
assert.ok(withCtx.includes('待优化指令：\n继续优化这个'), '应包含待优化指令段');
assert.ok(withCtx.includes('推断'), '应说明用途是场景推断');
assert.ok(withCtx.indexOf('忽略') > -1, '应允许模型忽略无关上下文');

// 3) 非字符串兜底：text=null 时仍应安全拼接，上下文优先
const outNull = buildContextPrompt(null, 'x');
assert.ok(outNull.includes('x'), '上下文仍应拼入');
assert.ok(outNull.includes('待优化指令'), '应保留指令段标题');

// ---- 常量契约 ----
assert.equal(typeof MAX_CONTEXT_CHARS, 'number', 'MAX_CONTEXT_CHARS 应为数字');
assert.ok(MAX_CONTEXT_CHARS >= 3000, 'host 上限应 ≥ client 窗口 3000');
assert.equal(typeof DRAFT_AUTO_CONTEXT_MIN, 'number', 'DRAFT_AUTO_CONTEXT_MIN 应为数字');

// ---- 设置侧契约：上下文条数可调（0..10，默认 4） ----
const settings = await import('../settings-core.js');
assert.equal(settings.MIN_CTX_MESSAGES, 0, '上下文条数下限应为 0（不采集）');
assert.equal(settings.MAX_CTX_MESSAGES, 10, '上下文条数上限应为 10');
assert.equal(settings.DEFAULT_CTX_MESSAGES, 4, '上下文条数默认值应为 4');

// ================================================================
// chat-context.js：宿主 Chat 契约取文本
// ================================================================

// 1) 用户消息：只取 type==='text' 的块，图片/工具块忽略
assert.equal(
  CTX.extractUserText({ content: [{ type: 'text', text: '你好' }, { type: 'image', attachment: {} }] }),
  '你好',
  '用户消息应只取 text 块',
);
assert.equal(CTX.extractUserText({ content: [{ type: 'image', attachment: {} }] }), '', '无文本块应返回空串');
assert.equal(CTX.extractUserText(null), '', 'data 为空应返回空串');
assert.equal(CTX.extractUserText({}), '', '缺 content 字段应返回空串');

// 2) 助手消息：只取 kind==='text' 的块，reasoning / tool-call 不进上下文
assert.equal(
  CTX.extractAssistantText({
    blocks: [
      { kind: 'text', text: '结论如下' },
      { kind: 'reasoning', text: '内部思考' },
      { kind: 'tool-call', callId: 'c1', name: 'read', argsRaw: '{}' },
    ],
  }),
  '结论如下',
  '助手消息应只取 text 块',
);
assert.equal(CTX.extractAssistantText({ blocks: [{ kind: 'reasoning', text: '内部思考' }] }), '', '无 text 块应返回空串');
assert.equal(CTX.extractAssistantText(null), '', 'data 为空应返回空串');

// 3) 节点 → 条目：过滤隐藏节点、非对话 kind、空文本；按 anchorSeq 排序
const nodes = [
  { key: 'n3', kind: 'assistant-step', anchorSeq: 30, visibility: 'visible', data: { blocks: [{ kind: 'text', text: '答二' }] } },
  { key: 'n1', kind: 'user', anchorSeq: 10, visibility: 'visible', data: { content: [{ type: 'text', text: '问一' }] } },
  { key: 'n4', kind: 'tool', anchorSeq: 40, visibility: 'visible', data: {} },
  { key: 'n5', kind: 'user', anchorSeq: 50, visibility: 'hidden', data: { content: [{ type: 'text', text: '隐藏问' }] } },
  { key: 'n6', kind: 'user', anchorSeq: 60, visibility: 'visible', data: { content: [] } },
  { key: 'n2', kind: 'steering', anchorSeq: 20, visibility: 'visible', data: { content: [{ type: 'text', text: '插话' }] } },
];
const entries = CTX.collectChatEntries(nodes);
assert.deepEqual(
  entries.map((e) => e.role),
  ['user', 'user', 'assistant'],
  '应按 anchorSeq 排序，隐藏/工具/空文本节点被过滤，steering 视作用户',
);
assert.deepEqual(entries.map((e) => e.text), ['问一', '插话', '答二'], '应按时间顺序取文本');
assert.deepEqual(CTX.collectChatEntries(null), [], 'nodes 非数组应返回空数组');
assert.deepEqual(CTX.collectChatEntries([]), [], '空数组应返回空数组');

// 4) 尾部窗口组装：条数上限、单条截断、总长预算、角色标记
const win = CTX.buildTailWindow(entries, { maxMessages: 2, maxChars: 3000, msgChars: 800 });
assert.equal(win.kept, 2, '应只保留最近 2 条');
assert.ok(win.text.startsWith('用户：插话'), '应带角色标记且按时间顺序');
assert.ok(win.text.includes('\n---\n'), '条目之间用分隔线连接');
assert.ok(win.text.includes('助手：答二'), '应保留助手消息');

const long = CTX.buildTailWindow([{ role: 'user', text: 'x'.repeat(5000) }], { maxMessages: 4, maxChars: 3000, msgChars: 100 });
assert.ok(long.text.length <= 100 + 3, '单条应按 msgChars 截断');
assert.equal(long.kept, 1, '截断后仍算一条');

const budget = CTX.buildTailWindow(
  [
    { role: 'user', text: 'a'.repeat(100) },
    { role: 'assistant', text: 'b'.repeat(100) },
  ],
  { maxMessages: 4, maxChars: 150, msgChars: 800 },
);
assert.equal(budget.kept, 1, '总长预算应截断更早的条目');
assert.ok(budget.total <= 150, '总长不应超预算');

assert.equal(CTX.buildTailWindow([], { maxMessages: 4 }).text, '', '空条目应返回空串');
assert.equal(CTX.buildTailWindow(entries, { maxMessages: 0 }).text, '', '条数为 0 时不采集');
assert.equal(CTX.buildTailWindow(null).text, '', 'entries 非数组应返回空串');

// ---- client.js 契约：尾部窗口采集与豁免 ----
const clientSrc = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
assert.ok(clientSrc.includes('collectRecentContext'), 'client.js 应含 collectRecentContext');
assert.ok(clientSrc.includes('CTX_DRAFT_MIN'), 'client.js 应含草稿豁免线 CTX_DRAFT_MIN');
assert.ok(/CTX_MAX_MESSAGES\s*=\s*PO_SETTINGS\.MAX_CTX_MESSAGES/.test(clientSrc), '尾部窗口上限应由设置常量决定');
assert.ok(/CTX_MAX_CHARS\s*=\s*3000/.test(clientSrc), 'client 窗口总长应为 3000 字');
assert.ok(/text,\s*context:\s*context \|\| undefined/.test(clientSrc), '请求体应携带 context 字段');
assert.ok(/length < CTX_DRAFT_MIN \? collectRecentContext/.test(clientSrc), '短草稿才采集上下文');
assert.ok(/collectRecentContext\(nodeStore, settings\.ctxMessages\)/.test(clientSrc), '上下文条数应按用户设置生效');

// ---- client.js 契约：数据来源是宿主 Chat 契约，不是宿主 DOM ----
assert.ok(/props\.useChat\(\(s\) => s\.nodes\)/.test(clientSrc), '应通过槽位标准 props 的 useChat 取节点仓库');
assert.ok(/\(props\) => h\(EnhanceButton, props\)/.test(clientSrc), '槽位工厂应把标准 props 透传给组件');
assert.ok(clientSrc.includes('PO_CHATCTX.collectChatEntries'), '应通过共享模块抽取对话条目');
assert.ok(!clientSrc.includes('_bubble_'), '不应再依赖宿主聊天气泡 class');
assert.ok(!clientSrc.includes('querySelectorAll'), '不应再遍历宿主 DOM 取会话内容');

console.log('尾部窗口上下文自测全部通过 ✅');
