// 尾部窗口上下文自测：校验 buildContextPrompt（纯函数）与 client 采集常量契约。
// 用法：node selftest-context.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';

const { buildContextPrompt, MAX_CONTEXT_CHARS, DRAFT_AUTO_CONTEXT_MIN } =
  await import('./index.js');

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
const settings = await import('./settings-core.js');
assert.equal(settings.MIN_CTX_MESSAGES, 0, '上下文条数下限应为 0（不采集）');
assert.equal(settings.MAX_CTX_MESSAGES, 10, '上下文条数上限应为 10');
assert.equal(settings.DEFAULT_CTX_MESSAGES, 4, '上下文条数默认值应为 4');

// ---- client.js 契约：尾部窗口采集与豁免 ----
const clientSrc = fs.readFileSync(new URL('./client.js', import.meta.url), 'utf8');
assert.ok(clientSrc.includes('collectRecentContext'), 'client.js 应含 collectRecentContext');
assert.ok(clientSrc.includes('CTX_DRAFT_MIN'), 'client.js 应含草稿豁免线 CTX_DRAFT_MIN');
assert.ok(/CTX_MAX_MESSAGES\s*=\s*PO_SETTINGS\.MAX_CTX_MESSAGES/.test(clientSrc), '尾部窗口上限应由设置常量决定');
assert.ok(/CTX_MAX_CHARS\s*=\s*3000/.test(clientSrc), 'client 窗口总长应为 3000 字');
assert.ok(/text,\s*context:\s*context \|\| undefined/.test(clientSrc), '请求体应携带 context 字段');
assert.ok(/length < CTX_DRAFT_MIN \? collectRecentContext/.test(clientSrc), '短草稿才采集上下文');
assert.ok(/collectRecentContext\(editor, settings\.ctxMessages\)/.test(clientSrc), '上下文条数应按用户设置生效');

console.log('尾部窗口上下文自测全部通过 ✅');
