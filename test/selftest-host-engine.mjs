// 宿主引擎契约自测（selftest-host-engine.mjs）
//
// 覆盖本轮补强的缺口：
//   1) 劣化稿不得被当成优化结果（selectBestText + iterativeOptimize）
//   2) 缓存键必须包含「本次实际使用的模型」（modelFingerprint + cacheKeyFor）
//   3) 整体时间预算 + 外部取消必须真正传到模型调用（combineSignals）
//   4) 宿主 apply() / 工具契约 / HTTP 路由错误分支此前零覆盖
//
// 用法：node selftest-host-engine.mjs
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  apply,
  buildRoute,
  cacheKeyFor,
  combineSignals,
  modelFingerprint,
  selectBestText,
} from '../index.js';

const dir = path.dirname(fileURLToPath(import.meta.url));

// index.js 的内部函数未公开导出：沿用 selftest-edge 的 patch 手法取用。
// patch 文件写到系统临时目录，避免污染发布包清单（npm run verify 校验文件数）。
const ANCHOR = 'export default { name, inject, apply };';
const src = readFileSync(path.join(dir, '..', 'index.js'), 'utf8');
if (!src.includes(ANCHOR)) throw new Error('index.js 导出锚点未找到');
const patchFile = path.join(os.tmpdir(), `prompt-optimizer-host-engine-${process.pid}.mjs`);
writeFileSync(
  patchFile,
  src.replace(
    ANCHOR,
    'export function __internals() { return { iterativeOptimize, TOTAL_TIMEOUT_MS, SCORE_TOLERANCE }; }\nexport default { name, inject, apply };',
  ),
  'utf8',
);
const { __internals: idxInternals } = await import(pathToFileURL(patchFile).href);

// ------------------------------------------------------------
// 测试素材：强提示词 / 弱提示词
// ------------------------------------------------------------
const STRONG = '你是一位资深工程师。背景：系统已有用户模块。任务：实现登录接口，返回 JSON。约束：符合规范。输出：代码块，分步骤。';
const WEAK = '帮我写个登录接口';

/** 构造一个带假 LLM 的宿主 ctx（reply 决定每轮输出，数组用尽后复用最后一条）。 */
function makeCtx(replies) {
  const list = Array.isArray(replies) ? replies : [replies];
  let n = 0;
  const ctx = {
    get(name) {
      if (name === 'llm') {
        return {
          async prepareCall(opts, signal) {
            return {
              config: { opts },
              async *stream() {
                const text = list[Math.min(n, list.length - 1)];
                n += 1;
                yield { type: 'text-delta', text };
                yield { type: 'finish', reason: { kind: 'ok' } };
              },
            };
          },
        };
      }
      if (name === 'agentDefaultModel') {
        return { currentSelection: () => ({ provider: 'test-provider', model: 'test-model' }) };
      }
      return undefined;
    },
  };
  return ctx;
}

// ------------------------------------------------------------
// 1) selectBestText：以原文为基线，明显更差的候选一律不采纳
// ------------------------------------------------------------
{
  const r = selectBestText(STRONG, [WEAK]);
  assert.equal(r.text, STRONG, '明显劣于原文的候选不得被采纳');
  assert.equal(r.improved, false, '未采纳任何候选时 improved 应为 false');
  assert.ok(r.score > 0, '应给出原文自身的评分');
}
{
  const r = selectBestText(WEAK, [STRONG]);
  assert.equal(r.text, STRONG, '更优候选应被采纳');
  assert.equal(r.improved, true, '采纳候选后 improved 应为 true');
}
{
  const r = selectBestText(WEAK, [STRONG, WEAK]);
  assert.equal(r.text, STRONG, '劣化轮不得覆盖更优轮');
}
{
  const r = selectBestText(WEAK, []);
  assert.equal(r.text, WEAK, '无候选时保留原文');
  assert.equal(r.improved, false);
  const r2 = selectBestText(WEAK, ['   ', null, undefined]);
  assert.equal(r2.text, WEAK, '空白候选应被忽略');
}
{
  // 噪声级差异（1 分以内）视为等价：仍然采纳，不至于把「优化」变成「什么都不做」
  const nearTie = STRONG.slice(0, -1);
  const r = selectBestText(STRONG, [nearTie]);
  assert.equal(r.text, nearTie, '近乎同分的候选仍应被采纳');
  assert.equal(r.improved, true);
}

// ------------------------------------------------------------
// 2) 模型指纹 + 缓存键隔离：换模型不得命中旧模型的缓存
// ------------------------------------------------------------
{
  const ctx = makeCtx(STRONG);
  assert.equal(modelFingerprint(ctx, null), 'host:test-provider|test-model', 'selection=null 也应解析真实模型');
  assert.equal(modelFingerprint(ctx, { kind: 'follow' }), 'host:test-provider|test-model', 'follow 应解析真实模型');
  assert.equal(modelFingerprint(ctx, { kind: 'host', provider: 'p2', model: 'm2' }), 'host:p2|m2', 'host 应取显式模型');
  const customFp = modelFingerprint(ctx, { kind: 'custom', custom: { baseUrl: 'https://x/v1', model: 'm', apiKey: 'k' } });
  assert.ok(customFp.startsWith('custom:https://x/v1|m|'), 'custom 指纹应含端点与模型');
  assert.notEqual(
    customFp,
    modelFingerprint(ctx, { kind: 'custom', custom: { baseUrl: 'https://x/v1', model: 'm', apiKey: 'k2' } }),
    '不同 API Key 应视为不同模型',
  );

  const k1 = cacheKeyFor('草稿', 'ctx', null, modelFingerprint(ctx, null));
  const k2 = cacheKeyFor('草稿', 'ctx', null, 'host:other|other');
  assert.notEqual(k1, k2, '换模型后缓存键必须不同');
  assert.equal(k1, cacheKeyFor('草稿', 'ctx', null, modelFingerprint(ctx, null)), '同模型应命中同一键');
  assert.equal(cacheKeyFor('草稿', 'ctx', null), cacheKeyFor('草稿', 'ctx', null), '旧的三参调用仍稳定');
}

// ------------------------------------------------------------
// 3) combineSignals：外部取消与超时合并成一个信号
// ------------------------------------------------------------
{
  const s = combineSignals(null, 1000);
  assert.ok(s && typeof s.aborted === 'boolean', '无外部信号时应给出超时信号');
  assert.equal(s.aborted, false);
}
{
  const ctl = new AbortController();
  ctl.abort(new Error('用户取消'));
  const s = combineSignals(ctl.signal, 1000);
  assert.equal(s.aborted, true, '外部已取消时合成信号应立即 aborted');
}
{
  const s = combineSignals(null, 20);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(s.aborted, true, '超时后应 aborted');
}

// ------------------------------------------------------------
// 4) iterativeOptimize：劣化稿保留原文，更优稿才写回
// ------------------------------------------------------------
{
  const { iterativeOptimize } = idxInternals();
  const r = await iterativeOptimize(makeCtx(WEAK), STRONG, null, '', { kind: 'follow' });
  assert.equal(r.optimized, STRONG, '劣化稿不得被当成优化结果');
  assert.equal(r.improved, false);
  assert.equal(r.errors.length, 0, '劣化不算错误');
}
{
  const { iterativeOptimize } = idxInternals();
  const r = await iterativeOptimize(makeCtx(STRONG), WEAK, null, '', { kind: 'follow' });
  assert.equal(r.optimized, STRONG, '更优稿应被采纳');
  assert.equal(r.improved, true);
}
{
  const { iterativeOptimize } = idxInternals();
  const ctxFail = {
    get: (name) =>
      name === 'llm'
        ? {
            prepareCall: async () => ({
              config: {},
              async *stream() {
                yield { type: 'finish', reason: { kind: 'error', failure: { message: 'boom' } } };
              },
            }),
          }
        : null,
  };
  const r = await iterativeOptimize(ctxFail, WEAK, null, '', { kind: 'follow' });
  assert.equal(r.optimized, WEAK, '全轮失败应返回原文');
  assert.ok(r.errors.length >= 1, '应记录失败原因');
  assert.equal(r.improved, false);
}
{
  const { TOTAL_TIMEOUT_MS, SCORE_TOLERANCE } = idxInternals();
  assert.ok(TOTAL_TIMEOUT_MS > 0 && TOTAL_TIMEOUT_MS <= 120000, '整体预算应落在合理区间');
  assert.ok(SCORE_TOLERANCE > 0 && SCORE_TOLERANCE <= 0.05, '评分容差应足够小');
}

// ------------------------------------------------------------
// 5) 宿主 apply()：工具注册 / service 提供 / 路由前缀
// ------------------------------------------------------------
function makeApplyCtx() {
  const reg = { tools: [], provided: [], routes: [] };
  const ctx = {
    effect(fn) {
      const disposers = [];
      const it = typeof fn === 'function' ? fn() : fn;
      if (it && typeof it.next === 'function') {
        let r = it.next();
        while (!r.done) {
          if (typeof r.value === 'function') disposers.push(r.value);
          r = it.next();
        }
      }
      return () => {
        for (const d of disposers.reverse()) {
          try { d(); } catch { /* ignore */ }
        }
      };
    },
    tools: {
      register(tool) {
        reg.tools.push(tool);
        return () => {
          const i = reg.tools.indexOf(tool);
          if (i >= 0) reg.tools.splice(i, 1);
        };
      },
    },
    provide(name, svc) {
      reg.provided.push({ name, svc });
      return () => {};
    },
    webServer: {
      register(def) {
        reg.routes.push(def);
        return () => {};
      },
    },
    get: () => null,
  };
  return { ctx, reg };
}
{
  const { ctx, reg } = makeApplyCtx();
  const dispose = apply(ctx);
  assert.equal(reg.tools.length, 1, '应注册 1 个 Agent 工具');
  const tool = reg.tools[0];
  assert.equal(tool.name, 'prompt-optimizer.enhance', '工具名不得漂移');
  assert.ok(tool.timeoutMs > 100000, '工具超时必须大于宿主总预算 100s，否则工具先被掐断');
  assert.equal(tool.output.schema.properties.improved.type, 'boolean', '输出 schema 应含 improved');
  assert.deepEqual(tool.parameters.required, ['text'], 'text 应为必填');
  assert.equal(reg.provided.length, 1, '应提供 1 个 Cordis service');
  assert.equal(reg.provided[0].name, 'promptOptimizer');
  assert.equal(typeof reg.provided[0].svc.enhance, 'function', 'service 应暴露 enhance');
  assert.equal(reg.provided[0].svc.typertRemote.namespace, 'po', 'typertRemote 命名空间不得漂移');
  assert.equal(reg.routes.length, 1, '应注册 1 条 HTTP 路由');
  assert.equal(reg.routes[0].path, '/prompt-optimizer');
  assert.equal(reg.routes[0].kind, 'prefix');
  dispose();
  assert.equal(reg.tools.length, 0, '卸载后工具应被注销');
}

// ------------------------------------------------------------
// 6) Cordis service 通道：enhance() 走同一套择优与缓存逻辑
// ------------------------------------------------------------
{
  const { ctx, reg } = makeApplyCtx();
  const inner = makeCtx(STRONG);
  ctx.get = (name) => inner.get(name);
  apply(ctx);
  const svc = reg.provided[0].svc;
  const r = await svc.enhance(WEAK);
  assert.equal(r.optimized, STRONG, 'service 通道应返回更优稿');
  assert.equal(r.improved, true);
  await assert.rejects(() => svc.enhance('   '), /non-empty/, '空文本应被拒绝');
}

// ------------------------------------------------------------
// 7) HTTP 路由错误分支（此前零覆盖）
// ------------------------------------------------------------
function makeReq(body, url = '/prompt-optimizer/enhance', method = 'POST') {
  const raw = typeof body === 'string' ? Buffer.from(body, 'utf8') : Buffer.from(JSON.stringify(body), 'utf8');
  return {
    url,
    method,
    headers: { 'content-type': 'application/json' },
    signal: undefined,
    async *[Symbol.asyncIterator]() {
      yield raw;
    },
  };
}

function makeRes() {
  return {
    status: 0,
    payload: null,
    headersSent: false,
    writeHead(status) {
      this.status = status;
      this.headersSent = true;
    },
    end(chunk) {
      this.payload = chunk ? JSON.parse(String(chunk)) : null;
    },
  };
}
{
  const route = buildRoute(makeCtx(STRONG));
  await assert.rejects(() => route(makeReq({ text: 'x' }, '/prompt-optimizer/nope'), makeRes()), /未知接口/, '未知路径应 404');
  await assert.rejects(() => route(makeReq({ text: 'x' }, '/prompt-optimizer/enhance', 'GET'), makeRes()), /不支持的方法/, '错方法应 405');
  await assert.rejects(() => route(makeReq({}), makeRes()), /缺少 text 字段/, '空 text 应 400');
  await assert.rejects(() => route(makeReq({ text: 'x'.repeat(20001) }), makeRes()), /文本过长/, '超长 text 应 413');
  await assert.rejects(() => route(makeReq('{不是JSON'), makeRes()), /不是有效的 JSON/, '非法 JSON 应 400');
  await assert.rejects(() => route(makeReq(''), makeRes()), /请求体为空/, '空请求体应 400');
  await assert.rejects(() => route(makeReq('x'.repeat(70 * 1024)), makeRes()), /请求体过大/, '超 64KB 请求体应 413');
}

// 清理临时 patch 文件
try { rmSync(patchFile, { force: true }); } catch { /* ignore */ }

console.log('宿主引擎契约自测全部通过 ✅（择优基线 + 模型指纹缓存隔离 + 超时取消 + 工具与路由契约）');
