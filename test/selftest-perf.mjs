// 性能与缓存自测（selftest-perf.mjs）—— 对应审计 Top10 #6「轮次预算与缓存」
//
// 验收标准（来自审计报告）：
//   1) 同一草稿连点两次：第二次 <300ms 且**不产生 LLM 调用**
//   2) 11 字草稿 iterations == 1（短草稿不再跑满 3 轮）
//   3) 轮次预算按长度分级：<80→1，<200→2，>=200→3
//
// 用法：node selftest-perf.mjs
import assert from 'node:assert/strict';
import {
  buildRoute,
  cacheKeyFor,
  iterationBudget,
  readCache,
  writeCache,
} from '../index.js';

// ------------------------------------------------------------
// 假 LLM：记录每次 prepareCall/stream，用于证明缓存命中时**零调用**
// ------------------------------------------------------------
function makeCtx(reply = '请分析现有代码结构，补充接口兼容与测试验证要求，最后给出可执行步骤。') {
  const calls = [];
  const llm = {
    async prepareCall(opts, signal) {
      calls.push({ kind: 'prepareCall', opts });
      return {
        config: { opts },
        async *stream(payload) {
          calls.push({ kind: 'stream', payload });
          yield { type: 'text-delta', text: reply };
          yield { type: 'finish', reason: { kind: 'ok' } };
        },
      };
    },
  };
  const ctx = {
    get(name) {
      if (name === 'llm') return llm;
      if (name === 'agentDefaultModel') {
        return { currentSelection: () => ({ provider: 'test-provider', model: 'test-model' }) };
      }
      return undefined;
    },
  };
  return { ctx, calls };
}

function makeReq(body, url = '/prompt-optimizer/enhance') {
  const raw = Buffer.from(JSON.stringify(body), 'utf8');
  return {
    url,
    method: 'POST',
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

// ------------------------------------------------------------
// 1) 轮次预算分级
// ------------------------------------------------------------
assert.equal(iterationBudget('写一份周报'), 1, '11 字短草稿应只跑 1 轮');
assert.equal(iterationBudget('x'.repeat(79)), 1, '79 字应 1 轮');
assert.equal(iterationBudget('x'.repeat(80)), 2, '80 字应 2 轮');
assert.equal(iterationBudget('x'.repeat(199)), 2, '199 字应 2 轮');
assert.equal(iterationBudget('x'.repeat(200)), 3, '200 字应 3 轮');
assert.equal(iterationBudget('x'.repeat(5000)), 3, '超长草稿也不超过 3 轮');

// ------------------------------------------------------------
// 2) 缓存键：同草稿同键，不同草稿不同键；上下文/模型参与键
// ------------------------------------------------------------
const k1 = cacheKeyFor('abc', 'ctx', { kind: 'follow' });
const k2 = cacheKeyFor('abc', 'ctx', { kind: 'follow' });
const k3 = cacheKeyFor('abd', 'ctx', { kind: 'follow' });
const k4 = cacheKeyFor('abc', 'ctx2', { kind: 'follow' });
assert.equal(k1, k2, '同输入同键');
assert.notEqual(k1, k3, '不同草稿不同键');
assert.notEqual(k1, k4, '不同上下文不同键');
assert.notEqual(
  cacheKeyFor('abc', 'ctx', { kind: 'custom', custom: { baseUrl: 'https://a/v1', model: 'm', apiKey: 'k1' } }),
  cacheKeyFor('abc', 'ctx', { kind: 'custom', custom: { baseUrl: 'https://a/v1', model: 'm', apiKey: 'k2' } }),
  '不同 API Key 应视为不同缓存条目',
);

// 缓存读写
assert.equal(readCache('不存在的键'), null, '未命中应返回 null');
writeCache('t1', { optimized: 'X', score: 0.9, iterations: 1, errors: [] });
assert.deepEqual(readCache('t1').optimized, 'X', '写入后应能读到');

// ------------------------------------------------------------
// 3) 端到端：同一草稿两次请求 → 第二次命中缓存且**零 LLM 调用**
// ------------------------------------------------------------
{
  const { ctx, calls } = makeCtx();
  const route = buildRoute(ctx);

  const res1 = makeRes();
  await route(makeReq({ text: '写一份周报' }), res1);
  assert.equal(res1.status, 200, '首次请求应成功');
  assert.equal(res1.payload.iterations, 1, '11 字草稿 iterations 应为 1');
  assert.equal(res1.payload.source, 'llm', '首次应走 LLM');
  assert.equal(res1.payload.cached, false, '首次不应命中缓存');
  const firstCalls = calls.length;
  assert.ok(firstCalls > 0, '首次应产生 LLM 调用');

  const t0 = Date.now();
  const res2 = makeRes();
  await route(makeReq({ text: '写一份周报' }), res2);
  const elapsed = Date.now() - t0;
  assert.equal(res2.status, 200, '第二次请求应成功');
  assert.equal(res2.payload.cached, true, '第二次应命中缓存');
  assert.equal(res2.payload.source, 'cache', '第二次来源应标记为 cache');
  assert.equal(calls.length, firstCalls, '第二次**不得**产生新的 LLM 调用');
  assert.ok(elapsed < 300, `缓存命中应 <300ms，实际 ${elapsed}ms`);
  assert.equal(res2.payload.optimized, res1.payload.optimized, '缓存结果应与首次一致');
}

// ------------------------------------------------------------
// 4) 不同草稿不共享缓存；失败结果不入缓存
// ------------------------------------------------------------
{
  const { ctx, calls } = makeCtx();
  const route = buildRoute(ctx);
  const resA = makeRes();
  await route(makeReq({ text: '第一条草稿内容' }), resA);
  const n1 = calls.length;
  const resB = makeRes();
  await route(makeReq({ text: '另一条完全不同的草稿' }), resB);
  assert.ok(calls.length > n1, '不同草稿应触发新的 LLM 调用');
  assert.equal(resB.payload.cached, false, '不同草稿不应命中缓存');
}

// ------------------------------------------------------------
// 5) LLM 报错时结果带 errors，且不入缓存（下次仍会重试）
// ------------------------------------------------------------
{
  let failNext = true;
  const ctx = {
    get(name) {
      if (name === 'llm') {
        return {
          async prepareCall() {
            return {
              config: {},
              async *stream() {
                if (failNext) {
                  failNext = false;
                  yield { type: 'finish', reason: { kind: 'error', failure: { message: '模型炸了' } } };
                  return;
                }
                yield { type: 'text-delta', text: '正常结果' };
                yield { type: 'finish', reason: { kind: 'ok' } };
              },
            };
          },
        };
      }
      if (name === 'agentDefaultModel') {
        return { currentSelection: () => ({ provider: 'p', model: 'm' }) };
      }
      return undefined;
    },
  };
  const route = buildRoute(ctx);
  const res1 = makeRes();
  await route(makeReq({ text: '会失败的草稿' }), res1);
  assert.equal(res1.status, 200, '失败仍返回 200');
  assert.ok(res1.payload.errors.length > 0, '失败应带 errors');
  assert.equal(res1.payload.cached, false, '失败结果不应标缓存');

  const res2 = makeRes();
  await route(makeReq({ text: '会失败的草稿' }), res2);
  assert.equal(res2.payload.cached, false, '失败结果不应被缓存复用');
}

console.log('性能与缓存自测全部通过 ✅（轮次预算 + 5 分钟草稿缓存）');
