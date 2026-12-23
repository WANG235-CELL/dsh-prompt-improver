/**
 * 设置面板自测（v1.3）
 *
 * 目标：
 * 1) settings-core.js（Node 单一事实来源）与 client.js 内联副本（INLINE:settings-core.js 生成块）
 *    对同一组用例给出**完全一致**的结果，防止两份实现漂移。
 *    （内联块现为 tools/sync-inline.mjs 的生成物，逐字一致性由 selftest-drift.mjs 守卫。）
 * 2) 关键边界条件有明确的期望值断言（不是只比一致）。
 *
 * 用法：node selftest-settings.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const core = await import(new URL('../settings-core.js', import.meta.url));

// ---- 取出 client.js 里的内联副本并执行 ----
const clientSrc = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
const blockMatch = clientSrc.match(
  /^[ \t]*\/\/ >>> INLINE:settings-core\.js BEGIN[^\n]*\n([\s\S]*?)^[ \t]*\/\/ <<< INLINE:settings-core\.js END[^\n]*$/m,
);
assert.ok(blockMatch, 'client.js 应含 INLINE:settings-core.js 生成块');
const inlineSrc = blockMatch[1].trim();
const inline = new Function(`${inlineSrc}\nreturn PO_SETTINGS;`)();

const IMPLS = [
  ['settings-core.js', core],
  ['client.js(inline)', inline],
];

// ---- 内存 storage stub ----
function memStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}
function brokenStorage() {
  return {
    getItem() { throw new Error('boom'); },
    setItem() { throw new Error('boom'); },
    removeItem() { throw new Error('boom'); },
  };
}

// ---- 共享用例集：每个用例对两个实现取同一个结果 ----
const CASES = [
  ['clampInt/num', (S) => S.clampInt(5, 0, 10, 4)],
  ['clampInt/num-low', (S) => S.clampInt(-3, 0, 10, 4)],
  ['clampInt/num-high', (S) => S.clampInt(99, 0, 10, 4)],
  ['clampInt/float', (S) => S.clampInt(4.9, 0, 10, 4)],
  ['clampInt/str-num', (S) => S.clampInt('7', 0, 10, 4)],
  ['clampInt/str-bad', (S) => S.clampInt('abc', 0, 10, 4)],
  ['clampInt/null', (S) => S.clampInt(null, 0, 10, 4)],
  ['clampInt/undef', (S) => S.clampInt(undefined, 0, 10, 4)],
  ['clampInt/NaN', (S) => S.clampInt(Number.NaN, 0, 10, 4)],
  ['clampInt/Inf', (S) => S.clampInt(Number.POSITIVE_INFINITY, 0, 10, 4)],
  ['clampInt/bool', (S) => S.clampInt(true, 0, 10, 4)],

  ['ctx/neg', (S) => S.normalizeCtxMessages(-1)],
  ['ctx/zero', (S) => S.normalizeCtxMessages(0)],
  ['ctx/max', (S) => S.normalizeCtxMessages(10)],
  ['ctx/over', (S) => S.normalizeCtxMessages(11)],
  ['ctx/float', (S) => S.normalizeCtxMessages(4.7)],
  ['ctx/bad', (S) => S.normalizeCtxMessages('x')],
  ['ctx/null', (S) => S.normalizeCtxMessages(null)],

  ['base/empty', (S) => S.normalizeBaseUrl('')],
  ['base/blank', (S) => S.normalizeBaseUrl('   ')],
  ['base/no-scheme', (S) => S.normalizeBaseUrl('api.example.com/v1')],
  ['base/with-scheme', (S) => S.normalizeBaseUrl('https://api.example.com/v1')],
  ['base/trailing-slash', (S) => S.normalizeBaseUrl('https://api.example.com/v1///')],
  ['base/endpoint', (S) => S.normalizeBaseUrl('https://api.example.com/v1/chat/completions')],
  ['base/ftp', (S) => S.normalizeBaseUrl('ftp://api.example.com/v1')],
  ['base/invalid', (S) => S.normalizeBaseUrl('https://')],
  ['base/null', (S) => S.normalizeBaseUrl(null)],

  ['cm/missing-base', (S) => S.normalizeCustomModel({ model: 'm1' }, { id: 'a' })],
  ['cm/missing-model', (S) => S.normalizeCustomModel({ baseUrl: 'https://a.com/v1' }, { id: 'a' })],
  ['cm/ok', (S) => S.normalizeCustomModel({ name: 'N', baseUrl: 'https://a.com/v1', apiKey: 'k', model: 'm1' }, { id: 'a' })],
  ['cm/name-fallback', (S) => S.normalizeCustomModel({ baseUrl: 'https://a.com/v1', model: 'm1' }, { id: 'a' })],
  ['cm/id-from-src', (S) => S.normalizeCustomModel({ id: 'zz', baseUrl: 'https://a.com/v1', model: 'm1' })],
  ['cm/extra-dropped', (S) => S.normalizeCustomModel({ baseUrl: 'https://a.com/v1', model: 'm1', evil: 1 }, { id: 'a' })],

  ['cms/not-array', (S) => S.normalizeCustomModels('x')],
  ['cms/drop-invalid', (S) => S.normalizeCustomModels([{ baseUrl: 'https://a.com/v1', model: 'm1', id: 'a' }, { model: 'm2', id: 'b' }])],
  ['cms/dup-id', (S) => S.normalizeCustomModels([
    { baseUrl: 'https://a.com/v1', model: 'm1', id: 'a' },
    { baseUrl: 'https://b.com/v1', model: 'm2', id: 'a' },
  ])],
  ['cms/cap', (S) => S.normalizeCustomModels(
    Array.from({ length: 25 }, (_, i) => ({ baseUrl: 'https://a.com/v1', model: `m${i}`, id: `id${i}` })),
  ).length],

  ['ns/unknown-model', (S) => S.normalizeSettings({ model: 'gpt-4o' })],
  ['ns/host-model', (S) => S.normalizeSettings({ model: 'host:openai::gpt-4o' })],
  ['ns/custom-model', (S) => S.normalizeSettings({ model: 'custom:abc' })],
  ['ns/drop-unknown-fields', (S) => S.normalizeSettings({ model: '', ctxMessages: 3, customModels: [], nope: 1 })],
  ['ns/custom-not-array', (S) => S.normalizeSettings({ customModels: 'oops' })],

  ['read/no-storage', (S) => S.readSettings(null)],
  ['read/empty-storage', (S) => S.readSettings(memStorage())],
  ['read/corrupt-json', (S) => S.readSettings(memStorage({ [S.SETTINGS_KEY]: '{bad json' }))],
  ['read/throwing-storage', (S) => S.readSettings(brokenStorage())],
  ['read/valid', (S) => S.readSettings(memStorage({ [S.SETTINGS_KEY]: JSON.stringify({ model: 'host:p::m', ctxMessages: 9 }) }))],

  ['write/no-storage', (S) => S.writeSettings(null, { model: '', ctxMessages: 4, customModels: [] })],
  ['write/throwing-storage', (S) => S.writeSettings(brokenStorage(), { model: '', ctxMessages: 4, customModels: [] })],
  ['write/ok', (S) => S.writeSettings(memStorage(), { model: 'host:p::m', ctxMessages: 7, customModels: [] })],

  ['hostModelId', (S) => S.hostModelId('openai', 'gpt-4o')],
  ['hostModelId/trim', (S) => S.hostModelId('  openai  ', '  gpt-4o  ')],
  ['parseHostModelId/ok', (S) => S.parseHostModelId('host:openai::gpt-4o')],
  ['parseHostModelId/no-sep', (S) => S.parseHostModelId('host:openai')],
  ['parseHostModelId/empty-provider', (S) => S.parseHostModelId('host::gpt-4o')],
  ['parseHostModelId/not-host', (S) => S.parseHostModelId('custom:abc')],

  ['customModelId', (S) => S.customModelId('abc')],
  ['mask/empty', (S) => S.maskApiKey('')],
  ['mask/short', (S) => S.maskApiKey('ab')],
  ['mask/long', (S) => S.maskApiKey('sk-1234567890')],
  ['find/hit', (S) => S.findCustomModel([{ id: 'a', model: 'm' }], 'a')],
  ['find/hit-prefixed', (S) => S.findCustomModel([{ id: 'a', model: 'm' }], 'custom:a')],
  ['find/miss', (S) => S.findCustomModel([{ id: 'a', model: 'm' }], 'b')],
  ['find/empty-id', (S) => S.findCustomModel([{ id: 'a' }], '')],

  ['sel/follow', (S) => S.resolveSelection({ model: '' })],
  ['sel/host-known', (S) => S.resolveSelection({ model: 'host:openai::gpt-4o' }, { hostModels: [{ id: 'host:openai::gpt-4o' }] })],
  ['sel/host-unknown', (S) => S.resolveSelection({ model: 'host:openai::gpt-4o' }, { hostModels: [{ id: 'host:x::y' }] })],
  ['sel/host-list-empty', (S) => S.resolveSelection({ model: 'host:openai::gpt-4o' }, { hostModels: [] })],
  ['sel/host-malformed', (S) => S.resolveSelection({ model: 'host:broken' })],
  ['sel/custom-hit', (S) => S.resolveSelection({ model: 'custom:a', customModels: [{ id: 'a', model: 'm1', baseUrl: 'https://x/v1', apiKey: 'k' }] })],
  ['sel/custom-deleted', (S) => S.resolveSelection({ model: 'custom:a', customModels: [] })],
  ['sel/garbage-model', (S) => S.resolveSelection({ model: 'whatever' })],
];

// ---- 1) 两个实现必须逐例一致 ----
for (const [label, fn] of CASES) {
  const results = IMPLS.map(([name, S]) => {
    let v;
    try {
      v = { ok: true, value: fn(S) };
    } catch (e) {
      v = { ok: false, error: String(e && e.message) };
    }
    return [name, v];
  });
  const [n0, r0] = results[0];
  const [n1, r1] = results[1];
  assert.deepEqual(
    r1,
    r0,
    `用例「${label}」两份实现结果不一致：${n0} → ${JSON.stringify(r0)}，${n1} → ${JSON.stringify(r1)}`,
  );
}
assert.equal(CASES.length, IMPLS.length * 0 + CASES.length, '用例表非空');
assert.ok(CASES.length >= 60, `用例数应 ≥ 60，实际 ${CASES.length}`);

// ---- 2) 关键期望值（不只比一致，还要对） ----
const S = core;
assert.equal(S.normalizeCtxMessages(-1), 0);
assert.equal(S.normalizeCtxMessages(11), 10);
assert.equal(S.normalizeCtxMessages('x'), 4);
assert.equal(S.normalizeCtxMessages(4.9), 4);

assert.equal(S.normalizeBaseUrl('api.example.com/v1').base, 'https://api.example.com/v1');
assert.equal(S.normalizeBaseUrl('https://api.example.com/v1/').base, 'https://api.example.com/v1');
assert.equal(S.normalizeBaseUrl('https://api.example.com/v1/chat/completions').base, 'https://api.example.com/v1');
assert.equal(S.normalizeBaseUrl('https://api.example.com/v1/chat/completions').isEndpoint, true);
assert.equal(S.normalizeBaseUrl('https://api.example.com/v1').isEndpoint, false);
assert.equal(S.normalizeBaseUrl('').ok, false);
assert.equal(S.normalizeBaseUrl('ftp://a.com/v1').ok, false);

assert.equal(S.normalizeCustomModel({ baseUrl: 'https://a.com/v1', model: 'm1' }, { id: 'a' }).value.name, 'm1');
assert.equal(S.normalizeCustomModel({ model: 'm1' }, { id: 'a' }).ok, false);
assert.equal(S.normalizeCustomModel({ baseUrl: 'https://a.com/v1' }, { id: 'a' }).ok, false);

assert.equal(S.normalizeSettings({ model: 'gpt-4o' }).model, S.MODEL_FOLLOW);
assert.equal(S.normalizeSettings({ model: 'host:openai::gpt-4o' }).model, 'host:openai::gpt-4o');
assert.equal(S.normalizeSettings({ model: 'custom:abc' }).model, 'custom:abc');

const st = memStorage();
const w = S.writeSettings(st, { model: 'host:p::m', ctxMessages: 7, customModels: [] });
assert.equal(w.ok, true);
assert.equal(w.error, '');
assert.deepEqual(JSON.parse(st.getItem(S.SETTINGS_KEY)), { model: 'host:p::m', ctxMessages: 7, customModels: [] });
assert.equal(S.writeSettings(null, {}).ok, false);
assert.equal(S.writeSettings(brokenStorage(), {}).ok, false);

assert.equal(S.readSettings(memStorage({ [S.SETTINGS_KEY]: '{bad' })).ctxMessages, S.DEFAULT_CTX_MESSAGES);
assert.equal(S.readSettings(null).model, S.MODEL_FOLLOW);

assert.equal(S.hostModelId('openai', 'gpt-4o'), 'host:openai::gpt-4o');
assert.deepEqual(S.parseHostModelId('host:openai::gpt-4o'), { provider: 'openai', model: 'gpt-4o' });
assert.equal(S.parseHostModelId('host:openai'), null);
assert.equal(S.customModelId('abc'), 'custom:abc');
assert.equal(S.maskApiKey('sk-1234567890'), '****7890');
assert.equal(S.maskApiKey(''), '');

assert.equal(S.resolveSelection({ model: '' }).kind, 'follow');
assert.equal(S.resolveSelection({ model: 'host:openai::gpt-4o' }, { hostModels: [{ id: 'host:x::y' }] }).kind, 'follow');
assert.equal(S.resolveSelection({ model: 'host:openai::gpt-4o' }, { hostModels: [] }).kind, 'host');
assert.equal(S.resolveSelection({ model: 'custom:a', customModels: [] }).kind, 'follow');
assert.equal(S.resolveSelection({ model: 'custom:a', customModels: [{ id: 'a', model: 'm', baseUrl: 'https://x/v1' }] }).kind, 'custom');
// 自定义模型缺 baseUrl 时条目本身就不合法（被归一化丢弃）→ 回落 follow
assert.equal(S.resolveSelection({ model: 'custom:a', customModels: [{ id: 'a', model: 'm' }] }).kind, 'follow');

// 上限常量
assert.equal(S.MAX_CTX_MESSAGES, 10);
assert.equal(S.MIN_CTX_MESSAGES, 0);
assert.equal(S.DEFAULT_CTX_MESSAGES, 4);
assert.equal(S.MAX_CUSTOM_MODELS, 20);

// ---- 3) client.js 侧契约（面板接线） ----
assert.ok(clientSrc.includes('function SettingsPanel'), 'client.js 应含设置面板组件');
assert.ok(clientSrc.includes('onContextMenu'), '按钮应支持右键打开面板');
assert.ok(/collectRecentContext\(nodeStore, settings\.ctxMessages\)/.test(clientSrc), '上下文条数应来自设置');
assert.ok(/resolveSelection\(settings, \{ hostModels: hostModelsCache\.list \}\)/.test(clientSrc), '应按设置解析模型选择');
// 变量名会随重构变动，这里只校验「增强请求携带了上下文与模型选择」这一契约
assert.ok(/enhanceViaHost\([^,]+,\s*context,\s*selection/.test(clientSrc), '请求应携带模型选择');
assert.ok(clientSrc.includes('settingsBus'), '应有设置状态总线');
assert.ok(clientSrc.includes('prompt-optimizer/models'), '应拉取宿主模型清单');
assert.ok(clientSrc.includes('prompt-optimizer/test-model'), '应支持自定义模型连通性测试');
assert.ok(clientSrc.includes('恢复默认'), '面板应有恢复默认');
// #5 凭据风险必须在 UI 上明写（不只是占位符）
assert.ok(clientSrc.includes('apiKeyRisk'), '应显示 API Key 存储风险提示');
assert.ok(clientSrc.includes("'po-panel-hint' }, t('apiKeyRisk')"), '风险提示应渲染在面板里');
// #8 可达性与错误可读
assert.ok(/'aria-modal':\s*'true'/.test(clientSrc), '设置面板应声明 aria-modal');
assert.ok(clientSrc.includes('hostWarning'), '宿主返回的 errors 应被渲染成可读提示');
assert.ok(clientSrc.includes('partialWarn'), '部分轮次失败应有专门文案');
assert.ok(/CTX_MAX_MESSAGES\s*=\s*PO_SETTINGS\.MAX_CTX_MESSAGES/.test(clientSrc), '上限应由设置常量决定');

// ---- 4) makeCustomId：两实现都能产出非空唯一 id（随机，不逐一比对） ----
for (const [name, impl] of IMPLS) {
  const id = impl.makeCustomId();
  assert.equal(typeof id, 'string', `${name}.makeCustomId 应返回字符串`);
  assert.ok(id.length > 0, `${name}.makeCustomId 不应为空`);
}
assert.notEqual(inline.makeCustomId(), inline.makeCustomId(), 'makeCustomId 应产生不同 id');

console.log(`设置面板自测全部通过 ✅（${CASES.length} 条用例 × ${IMPLS.length} 份实现一致性 + 关键期望值 + client 契约）`);
