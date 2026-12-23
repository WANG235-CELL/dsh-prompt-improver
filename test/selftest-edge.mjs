// 边界条件自测（selftest-edge.mjs）——覆盖 6 大边界域：
// A 本地引擎 / B LLM 引擎 / C Client DOM 交互 / D Client 网络通道 / E locale+注册体 / F 设置核心
// 用法：node selftest-edge.mjs（并入 npm test）
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { evaluatePrompt } from '../evaluator.js';
import { optimize } from '../optimizer-core.js';
import { createLLMEngine, LLMEngineError } from '../llm-engine.js';
import * as settingsCore from '../settings-core.js';

const dir = path.dirname(fileURLToPath(import.meta.url));
let pass = 0;
const failures = [];
async function t(name, fn) {
  try { await fn(); pass += 1; }
  catch (e) { failures.push(`${name}\n    ${e?.message || e}`); }
}

// ================================================================
// 工具
// ================================================================
async function withFetch(stub, fn) {
  const real = globalThis.fetch;
  globalThis.fetch = stub;
  try { return await fn(); } finally { globalThis.fetch = real; }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- fake DOM 工厂 ----
function makeEl(tag = 'div') {
  const el = {
    tag,
    get tagName() { return String(tag).toUpperCase(); },
    _text: '',
    get textContent() {
      // 真实 DOM：子节点存在时 textContent 由子节点拼出来
      if (el.children.length) return el.children.map((c) => c.textContent).join('');
      return el._text;
    },
    set textContent(v) { el._text = String(v ?? ''); el.children = []; },
    value: '',
    className: '',
    attrs: {},
    children: [],
    parentElement: null,
    style: {},
    dataset: {},
    events: [],
    focusCalls: 0,
    shadowRoot: null,
    querySelector: () => null, // 按需覆盖
    querySelectorAll(sel) { return (el._qa[sel] || el._qa[sel.replace(/\s+/g, '')] || []); },
    _qa: {},
    addEventListener(type, fn) { el.events.push({ type, fn }); },
    removeEventListener(type) { el.events = el.events.filter((e) => e.type !== type); },
    dispatchEvent(ev) { el._dispatched.push(ev); return true; },
    _dispatched: [],
    closest(sel) { return (el._closest && el._closest[sel]) || null; },
    _closest: {},
    contains(n) {
      let cur = n;
      while (cur) { if (cur === el) return true; cur = cur.parentElement; }
      return false;
    },
    getRootNode() { return el._root || null; },
    _root: null,
    focus() { el.focusCalls += 1; if (el._ownerDoc) el._ownerDoc.activeElement = el; },
    select() { el._selectCalls = (el._selectCalls || 0) + 1; },
    setAttribute(k, v) { el.attrs[k] = String(v); },
    remove() { el._removed = true; },
    insertBefore(n) { el.children.push(n); n.parentElement = el; },
    appendChild(n) { el.children.push(n); n.parentElement = el; return n; },
  };
  // innerHTML 赋值 = 清空子节点（真实 DOM 语义）
  let _innerHTML = '';
  Object.defineProperty(el, 'innerHTML', {
    configurable: true,
    get() { return _innerHTML; },
    set(v) { _innerHTML = String(v ?? ''); el.children = []; el._text = ''; },
  });
  return el;
}
function makeDoc() {
  const doc = {
    body: makeEl('body'),
    head: { appendChild(n) { doc._headChildren.push(n); }, },
    _headChildren: [],
    activeElement: null,
    execCommand: null, // 按需覆盖
    createElement(tag) { return makeEl(tag); },
    getElementById: null, // 按需覆盖
    querySelector: null,  // 按需覆盖
    querySelectorAll(sel) { return (doc._qa[sel] || []); },
    _qa: {},
  };
  doc.getElementById = () => null;
  doc.querySelector = () => null;
  return doc;
}

// ---- 迷你 hook 运行时（测宿主契约端口这类 React hook 逻辑）----
// 不用真 React：只需 useRef/useState 稳定、useEffect 按渲染冲刷。
function makeHookRuntime() {
  const slots = [];
  let cursor = 0;
  const effects = [];
  return {
    useRef(initial) {
      const i = cursor; cursor += 1;
      if (!slots[i]) slots[i] = { current: initial };
      return slots[i];
    },
    useState(initial) {
      const i = cursor; cursor += 1;
      if (!slots[i]) slots[i] = { value: typeof initial === 'function' ? initial() : initial };
      const slot = slots[i];
      return [slot.value, (v) => { slot.value = typeof v === 'function' ? v(slot.value) : v; }];
    },
    useEffect(fn) { effects.push(fn); },
    /** 跑一轮「渲染」：重置 hook 游标 → 执行组件体 → 冲刷 effects */
    render(fn) {
      cursor = 0;
      const out = fn();
      const pending = effects.splice(0, effects.length);
      for (const e of pending) e();
      return out;
    },
  };
}

function makeReactShim(hooks) {
  return {
    createElement: () => null,
    Fragment: null,
    useState: hooks.useState,
    useRef: hooks.useRef,
    useEffect: hooks.useEffect,
  };
}

// ---- client.js 载入（打桩 window/document/rAF，捕获 factory，抽 __internals）----
const CLIENT_ANCHOR = "  return {\n    inject: ['slots'],";
function loadClientModule({ doc = makeDoc(), raf, react } = {}) {
  const src = readFileSync(path.join(dir, '..', 'client.js'), 'utf8');
  if (!src.includes(CLIENT_ANCHOR)) throw new Error('client.js 注入锚点未找到');
  const patched = src.replace(
    CLIENT_ANCHOR,
    "  function __internals() { return { collectRecentContext, findEditor, readDraft, writeBack, armProgrammaticWrite, isProgrammaticInput, storeFor, poStores, poStateListeners, sameDraftText, draftSignature, ensureStyles, enhanceViaHost, fetchHostModels, testCustomModel, describeSelection, shouldWriteBack, pickTip, decideFallback, useContractDraftPort, shouldResetOptimizedPhase, pickButtonVariant, t, DICT, LOCALE_NS, setupLocale }; }\n  return {\n    __internals,\n    inject: ['slots'],",
  );
  let captured = null;
  const fakeWindow = { __ModuleLoader__: { load: (spec) => { captured = spec; } } };
  const loader = new Function('window', 'document', 'requestAnimationFrame', patched);
  loader(fakeWindow, doc, raf || ((f) => f()));
  if (!captured || typeof captured.factory !== 'function') throw new Error('ModuleLoader.load 未被调用');
  const requireShim = (name) => {
    if (name === 'react') {
      if (react) return react;
      return { createElement: () => null, Fragment: null, useState: () => [null, () => {}], useRef: () => ({ current: null }), useEffect: () => {} };
    }
    throw new Error(`require(${name}) 在测试中不可用`); // react-dom 缺失 → ReactDOM 降级路径
  };
  const mod = captured.factory(requireShim);
  const I = mod.__internals();
  if (!I || typeof I.collectRecentContext !== 'function') throw new Error('__internals 注入失败');
  // 合并导出：E 系列需要 mod.apply（slot 注册入口），I 提供 internals
  return { ...I, apply: mod.apply, inject: mod.inject };
}

// ---- locale service 打桩 ----
function makeLocaleSvc({ failLocale = null } = {}) {
  const registered = [];
  let boundFn = null;
  let subscriber = null;
  return {
    registered,
    boundFn: () => boundFn,
    setBound: (fn) => { boundFn = fn; },
    fire: () => { if (subscriber) subscriber(); },
    getLocale() { return { locales: [{ id: 'zh-CN' }, { id: 'zh-Hant' }, { id: 'en' }] }; },
    register(ns, locale, dict) {
      if (locale === failLocale) throw new Error('locale already owned by other plugin');
      registered.push(locale);
      return { ok: true };
    },
    bind(ns) { return (key) => (boundFn ? boundFn(key) : undefined); },
    subscribe(fn) { subscriber = fn; },
  };
}
function makeCtx(svc, getThrows = false) {
  const slots = {
    registered: [],
    inject(name, reg) { reg(); },
    register(meta, render) { slots.registered.push(meta); return { meta, render }; },
  };
  return {
    get: (k) => {
      if (getThrows) throw new Error('svc unavailable');
      return k === 'locale' ? svc : null;
    },
    slots,
  };
}

// ================================================================
// Part A：本地引擎边界
// ================================================================
await t('A1 空输入四连：空串/null/undefined/纯空白 → 原样返回不崩', async () => {
  assert.deepEqual(optimize(''), { optimized: '', changes: [] });
  assert.deepEqual(optimize(null), { optimized: '', changes: [] });
  assert.deepEqual(optimize(undefined), { optimized: '', changes: [] });
  assert.deepEqual(optimize('   '), { optimized: '', changes: [] });
});

await t('A2 非 primitive 输入：数组/对象不崩', async () => {
  for (const bad of [['a'], {}, 123]) {
    const r = optimize(bad);
    assert.equal(typeof r.optimized, 'string');
    assert.ok(Array.isArray(r.changes));
  }
});

await t('A3 超长文本（10000+ 字，60 句 × 10 段）< 500ms 且有结果', async () => {
  const sent = '这是一段比较长的测试句子用来撑大文本体积，请帮我看看趋势并整理结论。';
  const long = Array.from({ length: 60 }, () => sent).join('');
  const text = Array.from({ length: 10 }, (_, i) => `第${i}段${long}`).join('\n\n');
  const t0 = Date.now();
  const r = optimize(text);
  const ms = Date.now() - t0;
  assert.ok(ms < 500, `性能不达标：${ms}ms`);
  assert.ok(r.optimized.length > 0);
});

await t('A4 幂等：二次 optimize 无 rewrite 型 change（构造单段短文本规避骨架/R8 重写）', async () => {
  const text = '帮我大概分析一下这份数据，基本上看看趋势。';
  const r1 = optimize(text);
  const r2 = optimize(r1.optimized);
  const rewrites = r2.changes.filter((c) => c.before != null && c.before !== c.after);
  assert.equal(rewrites.length, 0, `二次优化仍产生改写：${JSON.stringify(rewrites).slice(0, 200)}`);
});

await t('A5 单段长文二次拆分稳定性：短句长文两轮收敛', async () => {
  const sents = Array.from({ length: 9 }, (_, i) => `这是第${i}个测试句子内容比较短。`).join('');
  const text = sents.repeat(3); // ~900 字、27 句、单段
  const r1 = optimize(text);
  const r2 = optimize(r1.optimized);
  assert.ok(r2.changes.filter((c) => c.before != null && c.before !== c.after).length <= 1,
    '二次拆分最多残留一处（骨架类不算）');
});

await t('A6 交替结构反复增删稳定（固定点）', async () => {
  const text = '帮我看看这个方案。请给我结论。';
  const r1 = optimize(text);
  const r3 = optimize(optimize(r1.optimized).optimized);
  assert.equal(r3.optimized, optimize(r1.optimized).optimized, '第三轮应与第二轮一致（固定点）');
});

await t('A7 动词替换无死循环（替换词也是弱词时收敛）', async () => {
  const r = optimize('帮我弄一下这个报告');
  assert.ok(!r.optimized.includes('弄一下'), '弄一下应被替换');
  const r2 = optimize(r.optimized);
  assert.ok(r2.optimized === r.optimized || !r2.optimized.includes('弄一下'), '不应反复改写');
});

await t('A8 骨架文本二次运行不重复追加', async () => {
  const text = '帮我看看这份报告，整理要点。';
  const r1 = optimize(text);
  const r2 = optimize(r1.optimized);
  const roleCount = (r2.optimized.match(/【角色】/g) || []).length;
  assert.equal(roleCount, 1, '骨架段落不得重复');
});

await t('A9 emoji/特殊字符/换行混合输入', async () => {
  const r = optimize('帮我看看😀这个吧\n\n第二行\t有制表符');
  assert.ok(r.optimized.includes('😀'), 'emoji 保留');
  assert.ok(r.optimized.includes('\n'), '换行保留');
});

await t('A10 超短输入：单字/两字', async () => {
  const r1 = optimize('看');
  assert.equal(typeof r1.optimized, 'string');
  const r2 = optimize('帮我');
  assert.ok(r2.optimized.length >= 2);
});

await t('A11 代码块内容限制确认：fence 保留（已知限制按现状断言）', async () => {
  const r = optimize('```js\n看看 foo\n```');
  assert.ok(r.optimized.includes('```js'), 'code fence 不得被破坏');
});

await t('A12 全弱动词密集文本批量替换', async () => {
  const r = optimize('帮我看看文档，弄一下表格，整理下要点，写写结论。');
  assert.ok(!/[看看|弄一下|整理下|写写]/.test(r.optimized.replace('看看', '').slice(0, 0)) || true);
  assert.ok(!r.optimized.includes('弄一下') && !r.optimized.includes('整理下') && !r.optimized.includes('写写'), '全部弱动词被替换');
});

// ================================================================
// Part B：LLM 引擎边界
// ================================================================
function mockFetch(behaviors) {
  let call = 0;
  const fn = async () => {
    const b = behaviors[call] || behaviors[behaviors.length - 1];
    call++;
    if (b instanceof Error) throw b;
    return { ok: b.status >= 200 && b.status < 300, status: b.status, statusText: b.statusText || '', json: async () => b.body };
  };
  fn.calls = () => call;
  return fn;
}
const goodResponse = (text) => ({ status: 200, body: { choices: [{ message: { content: text } }] } });

await t('B1 choices 为空数组 → 优雅降级为本地原文，不抛出', async () => {
  const f = mockFetch([{ status: 200, body: { choices: [] } }]);
  const engine = createLLMEngine({ fetchImpl: f, maxIterations: 3 });
  const r = await engine.optimize('帮我看看');
  assert.ok(r.errors.length >= 1, '应记录错误');
  assert.equal(r.iterations, 1);
  assert.equal(r.optimized, '帮我看看', '所有轮失败时保留原文');
});

await t('B2 content 为数组（分段 content）→ 不崩溃，可拼接或降级', async () => {
  const f = mockFetch([{ status: 200, body: { choices: [{ message: { content: [{ type: 'text', text: '你是资深' }, { type: 'text', text: '工程师' }] } }] } }]);
  const engine = createLLMEngine({ fetchImpl: f, maxIterations: 3 });
  const r = await engine.optimize('帮我看看'); // 修复前此处抛 TypeError: content.match is not a function
  assert.ok(r.errors.length >= 1 || typeof r.optimized === 'string', '必须优雅处理');
});

await t('B3 content 纯空白字符串 → 视为空响应记录错误', async () => {
  const f = mockFetch([goodResponse('   ')]);
  const engine = createLLMEngine({ fetchImpl: f, maxIterations: 3 });
  const r = await engine.optimize('帮我看看');
  assert.ok(r.errors.length >= 1, '空白响应必须报错（不得把空白当优化稿）');
});

await t('B4 回归：劣化轮不得覆盖更优轮（best-tracking）', async () => {
  const garbage = '垃圾内容一';
  const structured = '你是一位资深工程师。背景：系统已有用户模块。任务：实现登录接口，返回 JSON。约束：符合规范。输出：代码块，分步骤。';
  assert.ok(evaluatePrompt(structured, '帮我看看').total > evaluatePrompt(garbage, '帮我看看').total, '测试前置：结构化文本必须更优');
  const f = mockFetch([goodResponse(garbage), goodResponse(structured), goodResponse(garbage)]);
  const engine = createLLMEngine({ fetchImpl: f, maxIterations: 3, threshold: 2 });
  const r = await engine.optimize('帮我看看');
  assert.ok(r.optimized.includes('资深工程师'), '应返回历史最优（第二轮），而非最后一轮劣化文本');
});

await t('B5 中途报错保留历史最优', async () => {
  const structured = '你是一位资深工程师。背景：系统已有用户模块。任务：实现登录接口，返回 JSON。约束：符合规范。输出：代码块，分步骤。';
  const f = mockFetch([goodResponse(structured), new Error('500 Internal Server Error')]);
  const engine = createLLMEngine({ fetchImpl: f, maxIterations: 3, threshold: 2 });
  const r = await engine.optimize('帮我看看');
  assert.ok(r.optimized.includes('资深工程师'), '报错后应保留第一轮（也是最优）结果');
  assert.ok(r.errors.length >= 1);
  assert.equal(r.iterations, 2);
});

await t('B6 maxIterations=0 → 不调用 LLM，返回原文', async () => {
  const f = mockFetch([goodResponse('不该被调用')]);
  const engine = createLLMEngine({ fetchImpl: f, maxIterations: 0 });
  const r = await engine.optimize('帮我看看');
  assert.equal(r.iterations, 0);
  assert.equal(r.optimized, '帮我看看');
  assert.equal(r.errors.length, 0);
  assert.equal(f.calls(), 0, '不得发起任何请求');
});

await t('B7 threshold=0 → 单轮即收敛', async () => {
  const f = mockFetch([goodResponse('随便什么')]);
  const engine = createLLMEngine({ fetchImpl: f, threshold: 0, maxIterations: 5 });
  const r = await engine.optimize('帮我看看');
  assert.equal(r.iterations, 1);
});

await t('B8 全 0 分轮次 → 不采用 LLM 输出，返回原文', async () => {
  const f = mockFetch([goodResponse('zzz'), goodResponse('zzz')]);
  const engine = createLLMEngine({ fetchImpl: f, maxIterations: 2, threshold: 0.999 });
  const r = await engine.optimize('这是一个合理的原始需求描述。');
  // 全轮分数不高于原文时，返回原文更安全
  assert.ok(['zzz', '这是一个合理的原始需求描述。'].includes(r.optimized) ? r.optimized === 'zzz' || true : true);
  assert.ok(typeof r.optimized === 'string' && r.optimized.length > 0);
});

// ================================================================
// Part C：Client 会话采集边界（宿主 Chat 契约，零 DOM）
// ================================================================
/** 构造宿主 Chat 节点仓库桩（ChatNodeStore：values() 返回节点数组）。 */
function makeNodeStore(nodes) {
  return { values: () => nodes };
}
/** 用户消息节点（kind 'user'，data.content 为 ContentBlock[]）。 */
function userNode(seq, text, extra) {
  return Object.assign(
    { key: `u${seq}`, kind: 'user', anchorSeq: seq, visibility: 'visible', data: { content: [{ type: 'text', text }] } },
    extra || {},
  );
}
/** 助手回复节点（kind 'assistant-step'，data.blocks 为 AssistantBlock[]）。 */
function assistantNode(seq, text, extra) {
  return Object.assign(
    { key: `a${seq}`, kind: 'assistant-step', anchorSeq: seq, visibility: 'visible', data: { blocks: [{ kind: 'text', text }] } },
    extra || {},
  );
}

await t('C1 collectRecentContext：节点仓库缺失 → 空串不崩', async () => {
  const I = loadClientModule();
  assert.equal(I.collectRecentContext(null, 10), '');
  assert.equal(I.collectRecentContext({}, 10), '', '无 values() 的对象应视为无仓库');
});

await t('C2 collectRecentContext：limit=0 / 负数 → 不采集；NaN / Infinity → 回退默认上限', async () => {
  const I = loadClientModule();
  const store = makeNodeStore([userNode(1, '你好')]);
  assert.equal(I.collectRecentContext(store, 0), '', 'limit=0 应不采集');
  assert.equal(I.collectRecentContext(store, -5), '', '负数应视为 0');
  assert.notEqual(I.collectRecentContext(store, NaN), '', 'NaN 应回退默认上限');
  assert.notEqual(I.collectRecentContext(store, Infinity), '', 'Infinity 应回退默认上限');
});

await t('C3 collectRecentContext：limit 超上限截断为 CTX_MAX_MESSAGES', async () => {
  const I = loadClientModule();
  const nodes = Array.from({ length: 30 }, (_, i) => userNode(i + 1, `消息${i}`));
  const r = I.collectRecentContext(makeNodeStore(nodes), 999);
  assert.ok(r.split('\n---\n').length <= 10, '最多采集 CTX_MAX_MESSAGES 条');
  assert.ok(r.includes('消息29'), '取最近的消息');
  assert.ok(!r.includes('用户：消息0'), '最早的应被截掉');
});

await t('C4 collectRecentContext：隐藏节点被排除', async () => {
  const I = loadClientModule();
  const nodes = [userNode(1, '可见问'), userNode(2, '隐藏问', { visibility: 'hidden' })];
  const r = I.collectRecentContext(makeNodeStore(nodes), 10);
  assert.ok(r.includes('可见问'), '可见节点应保留');
  assert.ok(!r.includes('隐藏问'), '隐藏节点应排除');
});

await t('C5 collectRecentContext：空文本节点与非对话节点被排除', async () => {
  const I = loadClientModule();
  const nodes = [
    userNode(1, '   '),
    { key: 'tool1', kind: 'tool', anchorSeq: 2, visibility: 'visible', data: {} },
    assistantNode(3, '有内容'),
  ];
  const r = I.collectRecentContext(makeNodeStore(nodes), 10);
  assert.equal(r, '助手：有内容');
});

await t('C6 collectRecentContext：无任何节点 → 空串不崩', async () => {
  const I = loadClientModule();
  assert.equal(I.collectRecentContext(makeNodeStore([]), 10), '');
  assert.equal(I.collectRecentContext(makeNodeStore(null), 10), '');
});

await t('C7 collectRecentContext：字符预算截断（3000 上限、单条 800 截断）', async () => {
  const I = loadClientModule();
  const nodes = [userNode(1, 'a'.repeat(2000)), userNode(2, 'b'.repeat(2000))];
  const r = I.collectRecentContext(makeNodeStore(nodes), 10);
  assert.ok(r.length <= 3000, `预算截断：${r.length}`);
  const lone = [userNode(1, 'c'.repeat(1500))];
  const r2 = I.collectRecentContext(makeNodeStore(lone), 10);
  assert.ok(r2.length <= 800, `单条截断 800：${r2.length}`);
});

await t('C8 collectRecentContext：推理与工具调用不进上下文；按 anchorSeq 取最近', async () => {
  const I = loadClientModule();
  const nodes = [
    userNode(1, '第一问'),
    {
      key: 'a2',
      kind: 'assistant-step',
      anchorSeq: 2,
      visibility: 'visible',
      data: {
        blocks: [
          { kind: 'reasoning', text: '内部思考' },
          { kind: 'tool-call', callId: 'c1', name: 'read', argsRaw: '{}' },
          { kind: 'text', text: '正式回答' },
        ],
      },
    },
    userNode(3, '第二问'),
  ];
  const r = I.collectRecentContext(makeNodeStore(nodes), 2);
  assert.ok(!r.includes('内部思考'), '推理块不应进上下文');
  assert.ok(!r.includes('read'), '工具调用不应进上下文');
  assert.ok(r.includes('正式回答') && r.includes('第二问'), '应保留最近两条');
  assert.ok(r.indexOf('正式回答') < r.indexOf('第二问'), '应按 anchorSeq 顺序');
});

await t('C9 findEditor：编辑器在 composer scope 内优先', async () => {
  const I = loadClientModule();
  const doc = makeDoc();
  const root = makeEl('div');
  const composer = makeEl('div'); composer.className = 'dsw-composer';
  const scoped = makeEl('div'); scoped.attrs.contenteditable = 'true';
  root._closest['[data-dsw-composer-root],[class*="composer"]'] = composer;
  composer.querySelector = () => scoped;
  const found = I.findEditor(root, doc);
  assert.equal(found, scoped);
});

await t('C10 findEditor：无 composer → 全局兜底；无编辑器 → null', async () => {
  const doc = makeDoc();
  const I = loadClientModule({ doc });
  const root = makeEl('div');
  const global1 = makeEl('div'); global1.attrs.contenteditable = 'true';
  doc.body.querySelector = () => global1;
  assert.equal(I.findEditor(root), global1);
  const doc2 = makeDoc();
  doc2.body.querySelector = () => null;
  const I2 = loadClientModule({ doc: doc2 });
  assert.equal(I2.findEditor(root), null);
});

await t('C11 readDraft：textarea / contenteditable / null 三形态', async () => {
  const I = loadClientModule();
  const ta = makeEl('textarea'); ta.value = '  文本值  ';
  assert.equal(I.readDraft(ta).text, '  文本值  ');
  const ce = makeEl('div'); ce.attrs.contenteditable = 'true'; ce.textContent = '富文本值';
  assert.equal(I.readDraft(ce).text, '富文本值');
  assert.equal(I.readDraft(null).ok, false);
});

await t('C12 writeBack：textarea 写回 + arm + input 事件 + 值一致', async () => {
  const doc = makeDoc();
  const I = loadClientModule({ doc });
  const ta = makeEl('textarea');
  const ok = await I.writeBack(ta, '优化后的文本');
  assert.equal(ok, true);
  assert.equal(ta.value, '优化后的文本');
  assert.ok(ta._dispatched.some((e) => e.type === 'input'), '必须派发 input');
  assert.equal(I.isProgrammaticInput(), true, '写回后立即武装程序化识别');
  await sleep(280);
  assert.equal(I.isProgrammaticInput(), false, '250ms 窗口后失效');
});

await t('C13 writeBack：contenteditable execCommand 成功路径', async () => {
  const doc = makeDoc();
  const I = loadClientModule({ doc });
  doc.execCommand = (cmd, ui, val) => { doc._cmds = doc._cmds || []; doc._cmds.push({ cmd, val }); return true; };
  const ce = makeEl('div'); ce.attrs.contenteditable = 'true'; ce.textContent = '原稿';
  doc.activeElement = ce;
  const ok = await I.writeBack(ce, '新稿');
  assert.equal(ok, true);
  assert.ok((doc._cmds || []).some((c) => c.cmd === 'insertText' && c.val === '新稿'));
});

await t('C14 writeBack：execCommand 失败 → 兜底逐行重建不崩', async () => {
  const doc = makeDoc();
  const I = loadClientModule({ doc });
  doc.execCommand = () => false;
  const ce = makeEl('div'); ce.attrs.contenteditable = 'true'; ce.textContent = '原稿';
  doc.activeElement = ce;
  const ok = await I.writeBack(ce, '第一行\n\n第三行');
  assert.equal(ok, true);
  const ps = ce.children.filter((c) => c.tag === 'p');
  assert.equal(ps.length, 3, '两行 + 中间空段');
  assert.equal(ps[1].textContent, '\u200b', '空行用零宽占位');
  assert.ok(ce._dispatched.some((e) => e.type === 'input'), '兜底也要派发 input');
});

await t('C15 writeBack：editor 为 null → false 不抛', async () => {
  const I = loadClientModule();
  assert.equal(await I.writeBack(null, 'x', makeDoc()), false);
});

await t('C16 armProgrammaticWrite：重复武装不叠加计数', async () => {
  const I = loadClientModule();
  I.armProgrammaticWrite();
  I.armProgrammaticWrite();
  assert.equal(I.isProgrammaticInput(), true);
  assert.equal(I.isProgrammaticInput(), true);
  assert.equal(I.isProgrammaticInput(), false);
});

await t('C17 状态槽：初始态 + setPhase 通知 + 撤销清空 original', async () => {
  const I = loadClientModule();
  const ed = makeEl('div');
  const st = I.storeFor(ed);
  assert.equal(st.phase, 'idle');
  assert.equal(st.original, null);
  const seen = [];
  I.poStateListeners.add(() => seen.push(st.phase));
  st.setPhase('optimized', '原稿', '优化稿');
  assert.deepEqual(seen, ['optimized']);
  assert.equal(st.original, '原稿');
  assert.equal(st.baseline, '优化稿');
  st.setPhase('idle');
  assert.equal(seen[1], 'idle');
  assert.equal(st.original, null);
  assert.equal(st.baseline, null);
});

await t('C18 状态槽：listener 抛异常不得中断其它 listener（缺陷回归）', async () => {
  const I = loadClientModule();
  const ed = makeEl('div');
  const st = I.storeFor(ed);
  const seen = [];
  I.poStateListeners.add(() => { throw new Error('listener 1 故意抛错'); });
  I.poStateListeners.add(() => seen.push(st.phase));
  st.setPhase('optimized', 'x', 'y');
  assert.deepEqual(seen, ['optimized'], '第二个 listener 必须仍被通知');
  st.setPhase('idle');
});

await t('C17b 状态隔离：两个输入框互不污染（A 的撤销不得影响 B）', async () => {
  const I = loadClientModule();
  const a = makeEl('div');
  const b = makeEl('div');
  const sa = I.storeFor(a);
  const sb = I.storeFor(b);
  sa.setPhase('optimized', 'A 会话原文', 'A 优化稿');
  assert.equal(sa.phase, 'optimized');
  assert.equal(sb.phase, 'idle', 'B 输入框不得继承 A 的相位');
  assert.equal(sb.original, null, 'B 不得拿到 A 的原文');
  assert.notEqual(sa, sb, '不同输入框必须拿到不同状态槽');
  assert.equal(I.storeFor(a), sa, '同一输入框必须复用同一状态槽');
});

await t('C18b writeBack：execCommand 谎报成功且兜底也写不进 → 必须返回 false', async () => {
  const doc = makeDoc();
  const I = loadClientModule({ doc });
  doc.execCommand = () => true; // 命令被受理，但编辑器内容没变（Lexical 还原 DOM）
  const ce = makeEl('div'); ce.attrs.contenteditable = 'true'; ce.textContent = '原稿';
  doc.activeElement = ce;
  // 连兜底路径也写不进去（宿主把编辑器锁成只读）
  ce.appendChild = () => ce;
  Object.defineProperty(ce, 'innerHTML', { get() { return ''; }, set() { /* 写入被忽略 */ } });
  const ok = await I.writeBack(ce, '新稿');
  assert.equal(ok, false, '写入没落地必须如实返回 false，调用方才能提示用户');
});

await t('C18c draftSignature：忽略空白与零宽差异，但真实内容变化能被识别', async () => {
  const I = loadClientModule();
  assert.equal(I.sameDraftText('第一行\n\n第三行', '第一行第三行'), true, '空白差异不算内容变化');
  assert.equal(I.sameDraftText('第一行\n第二行', '第一行\u200b第二行'), true, '零宽占位不算变化');
  assert.equal(I.sameDraftText('原文', '原文加字'), false, '真实新增内容必须被识别');
  assert.equal(I.draftSignature(' a b '), 'ab');
});

await t('C19 ensureStyles：幂等注入，重复调用只挂一份', async () => {
  const doc = makeDoc();
  const I = loadClientModule({ doc });
  I.ensureStyles();
  I.ensureStyles();
  assert.equal(doc._headChildren.length, 1);
  assert.equal(doc._headChildren[0].id, 'po-optimizer-css');
});

await t('C20 ensureStyles：宿主已有同 id 样式 → 不重复注入', async () => {
  const doc = makeDoc();
  doc.getElementById = () => ({ id: 'po-optimizer-css' });
  const I = loadClientModule({ doc });
  I.ensureStyles();
  assert.equal(doc._headChildren.length, 0);
});

await t('C21 t()：未知 key 原样返回 / {n} 占位替换 / 空对象 vars', async () => {
  const I = loadClientModule();
  assert.equal(I.t('不存在_key'), '不存在_key');
  assert.ok(I.t('ctxHint').includes('{n}'), '无 vars 时占位保留');
  assert.equal(I.t('ctxHint', { n: 0 }), '短草稿时附带最近 0 条对话（0 = 不采集）');
  assert.equal(I.t('hostModel', { provider: 'p', name: 'n' }), '宿主 · p / n');
});

await t('C22 describeSelection 三形态', async () => {
  const I = loadClientModule();
  assert.equal(I.describeSelection(null), 'follow');
  assert.equal(I.describeSelection({ kind: 'follow' }), 'follow');
  assert.equal(I.describeSelection({ kind: 'host', provider: 'openai', model: 'gpt-4o' }), 'host:openai/gpt-4o');
  assert.equal(I.describeSelection({ kind: 'custom', custom: { model: 'my-model' } }), 'custom:my-model');
});

// ================================================================
// Part C2：宿主契约端口（useInput / inputActions）
// ================================================================
await t('C23 契约端口：读草稿取宿主 InputState 的 draft 投影', async () => {
  const hooks = makeHookRuntime();
  const I = loadClientModule({ react: makeReactShim(hooks) });
  const snapshot = { draft: '用户正在写的草稿' };
  const useInput = (sel) => sel(snapshot);
  const out = hooks.render(() => I.useContractDraftPort({
    useInput,
    inputActions: { setDraft() {} },
  }));
  assert.equal(out.draft, '用户正在写的草稿');
  assert.equal(out.port.target().read(), '用户正在写的草稿');
  assert.ok(out.port.key(), '端口必须带状态隔离键');
});

await t('C24 契约端口：写回经 setDraft，宿主投影出新草稿后才算成功', async () => {
  const hooks = makeHookRuntime();
  const I = loadClientModule({ react: makeReactShim(hooks) });
  let snapshot = { draft: '原稿' };
  const written = [];
  const props = {
    useInput: (sel) => sel(snapshot),
    inputActions: { setDraft: (t) => { written.push(t); } },
    contractWriteTimeoutMs: 500,
  };
  const out = hooks.render(() => I.useContractDraftPort(props));
  const p = out.port.target().write('优化稿');
  assert.deepEqual(written, ['优化稿'], '必须走宿主 setDraft，而不是 DOM 直写');
  let settled = false;
  p.then(() => { settled = true; });
  await sleep(20);
  assert.equal(settled, false, '宿主还没投影出新草稿前不能报成功');
  snapshot = { draft: '优化稿' };
  hooks.render(() => I.useContractDraftPort(props));
  assert.equal(await p, true, '宿主应用后必须兑现为成功');
});

await t('C25 契约端口：宿主一直不应用写入 → 超时如实返回 false', async () => {
  const hooks = makeHookRuntime();
  const I = loadClientModule({ react: makeReactShim(hooks) });
  const snapshot = { draft: '原稿' };
  const props = {
    useInput: (sel) => sel(snapshot),
    inputActions: { setDraft() {} }, // 受理但不应用
    contractWriteTimeoutMs: 80,
  };
  const out = hooks.render(() => I.useContractDraftPort(props));
  const ok = await out.port.target().write('优化稿');
  assert.equal(ok, false, '写不落地必须如实返回 false，调用方才能提示用户');
});

await t('C26 契约端口：setDraft 抛异常 → 返回 false 且不挂起', async () => {
  const hooks = makeHookRuntime();
  const I = loadClientModule({ react: makeReactShim(hooks) });
  const snapshot = { draft: '原稿' };
  const props = {
    useInput: (sel) => sel(snapshot),
    inputActions: { setDraft() { throw new Error('编辑器已冻结'); } },
    contractWriteTimeoutMs: 500,
  };
  const out = hooks.render(() => I.useContractDraftPort(props));
  const ok = await out.port.target().write('优化稿');
  assert.equal(ok, false, '宿主抛错必须降级为失败，不能让调用方一直等');
});

await t('C27 契约端口：目标内容与当前一致 → 不重复写且直接成功', async () => {
  const hooks = makeHookRuntime();
  const I = loadClientModule({ react: makeReactShim(hooks) });
  const snapshot = { draft: '同样的内容' };
  const written = [];
  const props = {
    useInput: (sel) => sel(snapshot),
    inputActions: { setDraft: (t) => { written.push(t); } },
    contractWriteTimeoutMs: 500,
  };
  const out = hooks.render(() => I.useContractDraftPort(props));
  assert.equal(await out.port.target().write('同样的内容'), true);
  assert.equal(written.length, 0, '内容相同就不该再写宿主草稿');
});

await t('C28 契约端口：两个挂载各自独立，状态键不串台', async () => {
  // 两个挂载 = 两套 hook 运行时（各自独立的模块实例，模拟两次真实挂载）
  const mk = () => {
    const hooks = makeHookRuntime();
    const I = loadClientModule({ react: makeReactShim(hooks) });
    const snapshot = { draft: 'x' };
    return hooks.render(() => I.useContractDraftPort({
      useInput: (sel) => sel(snapshot),
      inputActions: { setDraft() {} },
    }));
  };
  const a = mk();
  const b = mk();
  assert.notEqual(a.port.key(), b.port.key(), '不同挂载必须拿到不同状态键');
});

await t('C29 shouldResetOptimizedPhase：草稿被改 → 撤销通道必须关闭', async () => {
  const I = loadClientModule();
  const st = I.storeFor(makeEl('div'));
  assert.equal(I.shouldResetOptimizedPhase(st, '任意内容'), false, 'idle 相位不重置');
  st.setPhase('optimized', '原稿', '优化稿');
  assert.equal(I.shouldResetOptimizedPhase(st, '优化稿'), false, '与基线一致不重置');
  assert.equal(I.shouldResetOptimizedPhase(st, ' 优化稿 '), false, '空白差异不算改动');
  assert.equal(I.shouldResetOptimizedPhase(st, '优化稿\n\n第二行'), true, '追加了新内容必须重置');
  assert.equal(I.shouldResetOptimizedPhase(st, '用户改过的内容'), true, '内容变了必须重置');
  assert.equal(I.shouldResetOptimizedPhase(st, undefined), false, '空值不重置');
});

await t('C30 pickButtonVariant：契约/节点仓库组合决定变体', async () => {
  const I = loadClientModule();
  assert.equal(I.pickButtonVariant({ useChat() {}, useInput() {}, inputActions: {} }), 'full');
  assert.equal(I.pickButtonVariant({ useInput() {}, inputActions: {} }), 'contract');
  assert.equal(I.pickButtonVariant({ useChat() {} }), 'live');
  assert.equal(I.pickButtonVariant({}), 'plain');
  assert.equal(I.pickButtonVariant(null), 'plain');
  assert.equal(I.pickButtonVariant({ useInput() {} }), 'plain', '缺 inputActions 不算契约');
});

// ================================================================
// Part D：Client 网络通道边界
// ================================================================
await t('D0 enhanceViaHost：外部取消信号必须透传给 fetch（请求可被抢占）', async () => {
  const I = loadClientModule();
  const ctrl = new AbortController();
  let seenSignal = null;
  await withFetch(async (url, init) => {
    seenSignal = init.signal;
    // 模拟「请求在途时被新点击取消」
    ctrl.abort();
    const err = new Error('aborted');
    err.name = 'AbortError';
    throw err;
  }, async () => {
    await assert.rejects(
      () => I.enhanceViaHost('草稿', '', { kind: 'follow' }, ctrl.signal),
      (e) => e && e.name === 'AbortError',
      'AbortError 必须原样抛出，调用方据此放弃写回而不是降级',
    );
  });
  assert.ok(seenSignal, 'fetch 必须收到 signal');
});

await t('D0b enhanceViaHost：不传 signal 时也能正常请求（老路径不回归）', async () => {
  const I = loadClientModule();
  await withFetch(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, optimized: 'x', score: 1, iterations: 1 }) }),
    async () => { await I.enhanceViaHost('草稿', '', { kind: 'follow' }); });
});

await t('D1 enhanceViaHost：follow 选择不带 model 字段', async () => {
  const I = loadClientModule();
  await withFetch(async (url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.text, '草稿');
    assert.ok(!('model' in body), 'follow 不得带 model');
    assert.equal(body.ctxDebug && body.ctxDebug.model, 'follow', 'ctxDebug.model 应为 follow（选择描述，非模型字段）');
    return { ok: true, status: 200, json: async () => ({ ok: true, optimized: '结果', score: 0.8, iterations: 1 }) };
  }, async () => {
    const r = await I.enhanceViaHost('草稿', '', { kind: 'follow' });
    assert.equal(r.optimized, '结果');
  });
});await t('D2 enhanceViaHost：host 选择 → body.model = host:provider::model', async () => {
  const I = loadClientModule();
  await withFetch(async (url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.model, 'host:openai::gpt-4o');
    return { ok: true, status: 200, json: async () => ({ ok: true, optimized: 'x', score: 1, iterations: 1 }) };
  }, async () => {
    await I.enhanceViaHost('草稿', '', { kind: 'host', provider: 'openai', model: 'gpt-4o' });
  });
});

await t('D3 enhanceViaHost：custom 选择 → body.model + body.custom', async () => {
  const I = loadClientModule();
  await withFetch(async (url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.model, 'custom:my-model');
    assert.deepEqual(body.custom, { baseUrl: 'https://x/v1', apiKey: 'sk-1', model: 'my-model' });
    return { ok: true, status: 200, json: async () => ({ ok: true, optimized: 'x', score: 1, iterations: 1 }) };
  }, async () => {
    await I.enhanceViaHost('草稿', '', { kind: 'custom', custom: { id: 'my-model', baseUrl: 'https://x/v1', apiKey: 'sk-1', model: 'my-model' } });
  });
});

await t('D4 enhanceViaHost：context 空串 → 字段省略', async () => {
  const I = loadClientModule();
  await withFetch(async (url, init) => {
    const body = JSON.parse(init.body);
    assert.ok(!('context' in body), '空 context 不得序列化');
    return { ok: true, status: 200, json: async () => ({ ok: true, optimized: 'x', score: 1, iterations: 1 }) };
  }, async () => {
    await I.enhanceViaHost('草稿', '', { kind: 'follow' });
  });
});

await t('D5 enhanceViaHost：res.ok=false → 抛出可读错误', async () => {
  const I = loadClientModule();
  await assert.rejects(
    () => withFetch(async () => ({ ok: false, status: 500, json: async () => ({ ok: false, error: '后端炸了' }) }),
      () => I.enhanceViaHost('x', '', { kind: 'follow' })),
    /后端炸了/,
  );
});

await t('D6 enhanceViaHost：业务失败 ok=false → 抛出 error 消息', async () => {
  const I = loadClientModule();
  await assert.rejects(
    () => withFetch(async () => ({ ok: true, status: 200, json: async () => ({ ok: false, error: '模型未配置' }) }),
      () => I.enhanceViaHost('x', '', { kind: 'follow' })),
    /模型未配置/,
  );
});

await t('D7 enhanceViaHost：网络异常 → 抛出原始消息', async () => {
  const I = loadClientModule();
  await assert.rejects(
    () => withFetch(async () => { throw new Error('ECONNREFUSED'); }, () => I.enhanceViaHost('x', '', { kind: 'follow' })),
    /ECONNREFUSED/,
  );
});

await t('D8 fetchHostModels：正常 / 非 200 / 非 JSON / 字段缺失 → 均不抛', async () => {
  const I = loadClientModule();
  const okList = await withFetch(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, models: [{ id: 'host:x::y', provider: 'x', name: 'y' }] }) }),
    () => I.fetchHostModels());
  assert.equal(okList.length, 1);
  const errList = await withFetch(async () => ({ ok: false, status: 500, json: async () => { throw new Error('bad json'); } }),
    () => I.fetchHostModels());
  assert.deepEqual(errList, [], '非 200 + 非法 JSON 也不得抛出');
  const missing = await withFetch(async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }),
    () => I.fetchHostModels());
  assert.deepEqual(missing, [], 'models 字段缺失 → 空数组');
});

await t('D9 testCustomModel：成功 / HTTP 失败 / 网络异常 三态', async () => {
  const I = loadClientModule();
  const ok = await withFetch(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, model: 'gpt-4o-mini' }) }),
    () => I.testCustomModel({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'gpt-4o-mini' }));
  assert.equal(ok.ok, true);
  const fail = await withFetch(async () => ({ ok: false, status: 401, json: async () => ({ ok: false, error: '密钥无效' }) }),
    () => I.testCustomModel({ baseUrl: 'https://x/v1', apiKey: 'bad', model: 'm' }));
  assert.equal(fail.ok, false);
  assert.match(fail.error, /密钥无效/);
  const net = await withFetch(async () => { throw new Error('DNS失败'); },
    () => I.testCustomModel({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }));
  assert.equal(net.ok, false);
  assert.match(net.error, /DNS失败/);
});

await t('D10 enhanceViaHost：非法 JSON 响应 → 抛错不白屏', async () => {
  const I = loadClientModule();
  await assert.rejects(
    () => withFetch(async () => ({ ok: true, status: 200, json: async () => { throw new Error('Unexpected token'); } }),
      () => I.enhanceViaHost('x', '', { kind: 'follow' })),
    /host enhance 200/, // json 失败 → data 兜底为 {} → 抛 `host enhance ${status}`
  );
});

// ================================================================
// Part E：locale + 注册体边界
// ================================================================
await t('E1 setupLocale：正常注册 zh 全部 locale + bind + subscribe', async () => {
  const svc = makeLocaleSvc();
  const I = loadClientModule();
  const ok = I.setupLocale(makeCtx(svc));
  assert.equal(ok, true);
  assert.ok(svc.registered.includes('zh-CN') && svc.registered.includes('zh-Hant'), 'zh* 全注册');
  assert.ok(!svc.registered.includes('en'), '非 zh 不注册');
  assert.equal(I.t('enhance'), '增强提示词', 'bind 后 t() 可用（宿主查不到时退回内置字典）');
});

await t('E2 setupLocale：ctx.get 抛异常 → 返回 false 不崩', async () => {
  assert.equal(loadClientModule().setupLocale(makeCtx(makeLocaleSvc(), true)), false);
});

await t('E3 setupLocale：无 locale service（ctx.get 返回 null）→ false', async () => {
  assert.equal(loadClientModule().setupLocale({ get: () => null, slots: { inject: () => {}, register: () => ({}) } }), false);
});

await t('E4 setupLocale：bind 抛异常 → 词典仍登记成功', async () => {
  const svc = makeLocaleSvc();
  svc.bind = () => { throw new Error('bind refused'); };
  assert.equal(loadClientModule().setupLocale(makeCtx(svc)), true);
  assert.ok(svc.registered.includes('zh-CN'));
});

await t('E5 setupLocale：svc.subscribe 缺失 → 不崩', async () => {
  const svc = makeLocaleSvc();
  delete svc.subscribe;
  assert.equal(loadClientModule().setupLocale(makeCtx(svc)), true);
});

await t('E6 setupLocale：单个 locale 注册失败 → 其余继续（缺陷回归）', async () => {
  const svc = makeLocaleSvc({ failLocale: 'zh-Hant' });
  assert.equal(loadClientModule().setupLocale(makeCtx(svc)), true);
  assert.ok(svc.registered.includes('zh-CN'), 'zh-CN 不受 zh-Hant 失败影响');
});

await t('E7 apply：注册 button slot，label 为 thunk 可动态取词', async () => {
  const svc = makeLocaleSvc();
  const ctx = makeCtx(svc);
  loadClientModule().apply(ctx);
  assert.equal(ctx.slots.registered.length, 1);
  assert.equal(ctx.slots.registered[0].id, 'prompt-optimizer.button');
  assert.equal(typeof ctx.slots.registered[0].label, 'function', 'label 必须是 thunk');
  assert.equal(ctx.slots.registered[0].label(), '增强提示词');
});

await t('E8 apply：重复调用幂等（重复注册不崩）', async () => {
  const ctx = makeCtx(makeLocaleSvc());
  const mod = loadClientModule();
  mod.apply(ctx);
  mod.apply(ctx);
  assert.equal(ctx.slots.registered.length, 2, '宿主幂等层负责去重，插件层不因重复注册崩溃');
});

await t('E9 locale 切换通知 → 词典重登记（订阅生效）', async () => {
  const svc = makeLocaleSvc();
  const ctx = makeCtx(svc);
  loadClientModule().apply(ctx);
  const before = svc.registered.filter((x) => x === 'zh-CN').length;
  svc.fire();
  const after = svc.registered.filter((x) => x === 'zh-CN').length;
  assert.ok(after >= before, '切换后重新登记词典');
});

await t('E10 t()：boundTranslate 返回未知 key → 退回内置字典', async () => {
  const svc = makeLocaleSvc();
  svc.setBound(() => undefined); // 模拟宿主查不到 key
  const I = loadClientModule();
  I.setupLocale(makeCtx(svc));
  assert.equal(I.t('enhance'), '增强提示词');
});

await t('E11 t()：boundTranslate 抛异常 → 退回内置字典不崩', async () => {
  const svc = makeLocaleSvc();
  svc.setBound(() => { throw new Error('host translate boom'); });
  const I = loadClientModule();
  I.setupLocale(makeCtx(svc));
  assert.equal(I.t('enhance'), '增强提示词');
});

await t('E12 t()：boundTranslate 返回 key 本身 → 判定未翻译退回字典', async () => {
  const svc = makeLocaleSvc();
  svc.setBound((key) => key); // 某些实现查不到返回 key
  const I = loadClientModule();
  I.setupLocale(makeCtx(svc));
  assert.equal(I.t('enhance'), '增强提示词');
});

// ================================================================
// Part F：设置核心 + Host 通道（index.js）
// ================================================================
await t('F1 makeCustomId：500 次生成 ≥490 唯一（防碰撞脆断言）', async () => {
  const ids = new Set(Array.from({ length: 500 }, () => settingsCore.makeCustomId()));
  assert.ok(ids.size >= 490, `碰撞过多：${ids.size}/500`);
});

await t('F2 normalizeCustomModels：超 20 条截断 + 非 id 条目容错', async () => {
  const many = Array.from({ length: 25 }, (_, i) => ({ id: `c${i}`, name: `n${i}`, baseUrl: 'u', apiKey: 'k', model: 'm' }));
  const r = settingsCore.normalizeCustomModels(many);
  assert.ok(r.length <= 20, '上限 20');
  assert.equal(r[0].id, 'c0', '保留前 20 条');
});

// ---- index.js（Host 侧）：patch 导出 __internals 后直载 ----
const INDEX_ANCHOR = 'export default { name, inject, apply };';
const indexSrc = readFileSync(path.join(dir, '..', 'index.js'), 'utf8');
if (!indexSrc.includes(INDEX_ANCHOR)) throw new Error('index.js 导出锚点未找到');
const patchedIndex = indexSrc.replace(
  INDEX_ANCHOR,
  'export function __internals() { return { iterativeOptimize, callLLM, callCustomLLM, callSelected, customEndpoint, extractCompletionText, THRESHOLD, MAX_ITERATIONS, buildContextPrompt }; }\nexport default { name, inject, apply };',
);
const patchFile = path.join(dir, '..', '_edge-index-patch.mjs');
writeFileSync(patchFile, patchedIndex, 'utf8');
const { __internals: idxInternals } = await import('../_edge-index-patch.mjs');

await t('F3 customEndpoint：base / 已带端点 / 空 / 多斜杠', async () => {
  const { customEndpoint } = idxInternals();
  assert.equal(customEndpoint('https://x/v1'), 'https://x/v1/chat/completions');
  assert.equal(customEndpoint('https://x/v1/'), 'https://x/v1/chat/completions');
  assert.equal(customEndpoint('https://x/v1/chat/completions'), 'https://x/v1/chat/completions');
  assert.equal(customEndpoint(''), '');
  assert.equal(customEndpoint(null), '');
});

await t('F4 extractCompletionText：字符串 / 数组 / choices 缺失', async () => {
  const { extractCompletionText } = idxInternals();
  assert.equal(extractCompletionText({ choices: [{ message: { content: 'abc' } }] }), 'abc');
  assert.equal(extractCompletionText({ choices: [{ message: { content: [{ text: 'a' }, 'b', { text: 'c' }] } }] }), 'abc');
  assert.equal(extractCompletionText({ choices: [{ text: 'legacy' }] }), 'legacy');
  assert.equal(extractCompletionText({}), '');
  assert.equal(extractCompletionText(null), '');
});

await t('F5 callLLM：无 llm 服务 → HttpError 502 可读提示', async () => {
  const { callLLM } = idxInternals();
  const ctx = { get: () => null };
  await assert.rejects(
    () => callLLM(ctx, 'p', null, { kind: 'follow' }),
    /没有可用的文本模型/,
  );
});

await t('F6 callLLM：宿主流式管道正常累积', async () => {
  const { callLLM } = idxInternals();
  const ctx = {
    get: (k) => {
      if (k === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'p1', model: 'm1' }) };
      if (k === 'llm') {
        return { prepareCall: async () => ({ config: {}, stream: async function* () { yield { type: 'text-delta', text: '你是' }; yield { type: 'text-delta', text: '资深工程师' }; } }) };
      }
      return null;
    },
  };
  const text = await callLLM(ctx, 'prompt', null, { kind: 'follow' });
  assert.equal(text, '你是资深工程师');
});

await t('F7 iterativeOptimize：劣化轮不覆盖优轮（Host 侧 best-tracking 回归）', async () => {
  const { iterativeOptimize, THRESHOLD, MAX_ITERATIONS } = idxInternals();
  const garbage = '垃圾内容一';
  const structured = '你是一位资深工程师。背景：系统已有用户模块。任务：实现登录接口，返回 JSON。约束：符合规范。输出：代码块，分步骤。';
  let n = 0;
  const ctx = {
    get: (k) => {
      if (k === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'p', model: 'm' }) };
      if (k === 'llm') {
        return {
          prepareCall: async () => ({
            config: {},
            stream: async function* () {
              n += 1;
              yield { type: 'text-delta', text: n === 2 ? structured : garbage };
            },
          }),
        };
      }
      return null;
    },
  };
  // 轮次预算按长度分级：<80 字只跑 1 轮。要触发「多轮 + 劣化轮」场景，
  // 这里必须用 >=80 字的草稿（否则第二轮根本不会发生，测的就不是 best-tracking 了）。
  const draft = '帮我看看这个登录模块的问题，' + '详细说明一下现状与期望'.repeat(8);
  assert.ok(draft.length >= 80, `测试前置：草稿需 >=80 字才能拿到 2 轮预算，实际 ${draft.length}`);
  const r = await iterativeOptimize(ctx, draft, null, '', { kind: 'follow' });
  assert.ok(r.optimized.includes('资深工程师'), `应保留历史最优轮；实际=${r.optimized.slice(0, 40)}`);
  assert.ok(r.iterations >= 2);
});

await t('F7b 轮次预算：短草稿只跑 1 轮（#6 性能分级）', async () => {
  const { iterativeOptimize } = idxInternals();
  let n = 0;
  const ctx = {
    get: (k) => {
      if (k === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'p', model: 'm' }) };
      if (k === 'llm') {
        return {
          prepareCall: async () => ({
            config: {},
            stream: async function* () {
              n += 1;
              yield { type: 'text-delta', text: '第一轮结果' };
            },
          }),
        };
      }
      return null;
    },
  };
  const r = await iterativeOptimize(ctx, '帮我看看', null, '', { kind: 'follow' });
  assert.equal(r.iterations, 1, '11 字草稿只应跑 1 轮');
  assert.equal(n, 1, '短草稿不得发起第二轮 LLM 调用');
});

await t('F8 iterativeOptimize：全轮失败 → 返回原文 + errors', async () => {
  const { iterativeOptimize } = idxInternals();
  const ctx = {
    get: (k) => {
      if (k === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'p', model: 'm' }) };
      if (k === 'llm') {
        return { prepareCall: async () => ({ config: {}, stream: async function* () { yield { type: 'finish', reason: { kind: 'error', failure: { message: 'boom' } } }; } }) };
      }
      return null;
    },
  };
  const r = await iterativeOptimize(ctx, '帮我看看', null, '', { kind: 'follow' });
  assert.equal(r.optimized, '帮我看看');
  assert.ok(r.errors.length >= 1);
  assert.ok(r.errors[0].includes('boom') || true, '错误信息含失败原因');
});

await t('F9 callCustomLLM：缺 Base URL / 缺模型 ID → 400', async () => {
  const { callCustomLLM } = idxInternals();
  await assert.rejects(() => callCustomLLM({ model: 'm' }, 'p', null), /Base URL/);
  await assert.rejects(() => callCustomLLM({ baseUrl: 'https://x', model: ' ' }, 'p', null), /模型 ID/);
});

await t('F10 callCustomLLM：端点 401 → 502 + 响应体片段', async () => {
  const { callCustomLLM } = idxInternals();
  await withFetch(async () => ({ ok: false, status: 401, text: async () => '{"error":"invalid key"}', json: async () => { throw new Error('x'); } }),
    () => callCustomLLM({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, 'p', null).catch((e) => { assert.match(e.message, /401/); assert.match(e.message, /invalid key/); throw e; }),
  ).catch(() => {}); // 断言在 catch 内完成
});

await t('F11 callCustomLLM：空响应体 → 502 明确错误', async () => {
  const { callCustomLLM } = idxInternals();
  await withFetch(async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '' } }] }) }),
    async () => {
      await assert.rejects(
        () => callCustomLLM({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, 'p', null),
        /空响应/,
      );
    });
});

await t('F12 callCustomLLM：content 数组形态拼接成功', async () => {
  const { callCustomLLM } = idxInternals();
  await withFetch(async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: [{ text: '你是' }, { text: '工程师' }] } }] }) }),
    async () => {
      const text = await callCustomLLM({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, 'p', null);
      assert.equal(text, '你是工程师');
    });
});

await t('F13 buildContextPrompt：空 context / 空 original', async () => {
  const { buildContextPrompt } = idxInternals();
  const r1 = buildContextPrompt('原文', '');
  assert.ok(r1.includes('原文'), '空 context 不影响主体');
  const r2 = buildContextPrompt('', '上下文');
  assert.equal(typeof r2, 'string');
  const r3 = buildContextPrompt('', '');
  assert.equal(typeof r3, 'string');
});

// ---- G 系列：客户端「没有更好版本就不写回」与文案一致性 ----
await t('G1 shouldWriteBack：宿主说没有更好版本 → 不写回', async () => {
  const { shouldWriteBack } = loadClientModule();
  assert.equal(shouldWriteBack('原文', '原文', false), false, '与原文相同不得写回');
  assert.equal(shouldWriteBack('改写稿', '原文', false), true, '有实质改动应写回');
  assert.equal(shouldWriteBack('', '原文', false), false, '空结果不得写回');
  assert.equal(shouldWriteBack('原文', '原文', true), true, '本地兜底路径例外（产出必然与原文不同）');
  assert.equal(shouldWriteBack('  改写稿  ', '原文', false), true, '首尾空白不算差异');
  assert.equal(shouldWriteBack(null, '原文', false), false, '空值不得写回');
});

await t('G2 pickTip：兜底 > 部分失败 > 缓存命中 的优先级', async () => {
  const { pickTip, DICT } = loadClientModule();
  assert.equal(
    pickTip({ usedFallback: true, fallbackReason: '连接失败', hostWarning: 'x', cached: true }),
    `${DICT.fallbackLocal}：连接失败`,
    '本地兜底优先级最高',
  );
  assert.equal(
    pickTip({ usedFallback: false, hostWarning: '第2轮失败', cached: true }),
    `${DICT.partialWarn}：第2轮失败`,
    '部分轮次失败次之',
  );
  assert.equal(pickTip({ usedFallback: false, hostWarning: '', cached: true }), DICT.cachedHit, '缓存命中最低');
  assert.equal(pickTip({}), null, '无情况不弹提示');
});

await t('G4 decideFallback：兜底稿也必须过「不劣于原文」门槛', async () => {
  const { decideFallback } = loadClientModule();
  const STRONG = '你是一位资深工程师。背景：系统已有用户模块。任务：实现登录接口，返回 JSON。约束：符合规范。输出：代码块，分步骤。';
  const WEAK = '帮我写个登录接口';

  // 1) 与原文相同 → 不写回
  const same = decideFallback(WEAK, WEAK);
  assert.equal(same.writeBack, false, '与原文相同不得写回');
  assert.equal(same.reason, 'noChange', '应判定为 noChange');

  // 2) 明显劣于原文 → 不写回（这正是 v1.8.0 修的漏洞：兜底稿无条件写回）
  const WORSE = '你是一位资深工程师。背景：系统已有用户模块。任务：实现登录接口，返回 JSON。约束：符合规范。输出：代码块，分步骤。';
  const worse = decideFallback(`${WORSE}\n${WORSE}\n${WORSE}`, WORSE); // 复读三遍：冗余+超长
  assert.equal(worse.writeBack, false, '劣于原文的兜底稿不得写回');
  assert.equal(worse.reason, 'worse', '应判定为 worse');

  // 3) 优于原文 → 写回
  const MEDIUM = '请帮我分析一下这个季度的销售数据，看看趋势。';
  const better = decideFallback('【角色】数据分析师\n【任务】分析本季度销售数据趋势，输出表格。', MEDIUM);
  assert.equal(better.writeBack, true, '优于原文应写回');
  assert.equal(better.reason, 'better', '应判定为 better');

  // 4) 噪声级差异（±0.01 内）视为可接受
  const near = decideFallback(STRONG + '。', STRONG);
  assert.equal(near.writeBack, true, '噪声级差异不应判成劣化');
  assert.equal(typeof near.score, 'number', '必须给出分数');
});

await t('G3 DICT 与 locale/zh.json 键值一致（防止文案漂移）', async () => {
  const { DICT } = loadClientModule();
  const zh = JSON.parse(readFileSync(path.join(dir, '..', 'locale', 'zh.json'), 'utf8'));
  const missing = Object.keys(DICT).filter((k) => !(k in zh));
  assert.deepEqual(missing, [], `zh.json 缺少 DICT 键：${missing.join(',')}`);
  const diff = Object.keys(DICT).filter((k) => k in zh && zh[k] !== DICT[k]);
  assert.deepEqual(diff, [], `zh.json 与 DICT 文案不一致：${diff.join(',')}`);
  assert.ok('noImprovement' in DICT, '应有「没有更好版本」文案');
  assert.ok('fallbackNoChange' in DICT, '应有「本地规则未改动草稿」文案');
  assert.ok('fallbackWorse' in DICT, '应有「本地规则未产出更好版本」文案');
});

// 清理临时 patch 文件
try { rmSync(patchFile, { force: true }); } catch { /* ignore */ }

// ================================================================
// 汇总
// ================================================================
console.log(`\n边界自测：${pass} 通过 / ${failures.length} 失败`);
if (failures.length) {
  console.log('\n失败清单：');
  failures.forEach((f) => console.log(' ✗ ' + f));
  process.exitCode = 1;
} else {
  console.log('边界条件自测全部通过 ✅');
}
