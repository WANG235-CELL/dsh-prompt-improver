// LLM 引擎自测（打桩 fetch）：node selftest-llm.mjs
import assert from 'node:assert/strict';
import { createLLMEngine, LLMEngineError } from '../llm-engine.js';

// 工具：构造 mock fetch，模拟 OpenAI-compatible 响应
function mockFetch(behaviors) {
  let call = 0;
  const fn = async (url, opts) => {
    const b = behaviors[call] || behaviors[behaviors.length - 1];
    call++;
    if (b instanceof Error) throw b;
    if (typeof b === 'function') return b(url, opts, call);
    // b = { status, body } 或 Response-like
    return {
      ok: b.status >= 200 && b.status < 300,
      status: b.status,
      statusText: b.statusText || '',
      json: async () => b.body,
    };
  };
  fn.calls = () => call;
  return fn;
}

// 好响应：直接给高分文本
function goodResponse(text) {
  return { status: 200, body: { choices: [{ message: { content: text } }] } };
}

// 1) 基本调用：单轮成功，分数达标 → 迭代 1 次终止
{
  const good = '你是一位资深工程师。背景：系统已有用户模块。任务：实现登录接口，返回 JSON。约束：符合规范。输出：代码块，分步骤。';
  const f = mockFetch([goodResponse(good)]);
  const engine = createLLMEngine({ fetchImpl: f, maxIterations: 3, threshold: 0.85 });
  const r = await engine.optimize('帮我看看代码');
  assert.ok(r.optimized.includes('资深工程师'), '应返回 LLM 改写结果');
  assert.ok(r.iterations <= 3, '迭代不超过上限');
  assert.ok(r.score > 0, '应有分数');
  assert.equal(r.errors.length, 0, '无错误');
  assert.ok(f.calls() >= 1, '至少调用一次 LLM');
}

// 2) 不收敛：LLM 总返回低分 → 跑满 maxIterations
{
  const low = '随便写点东西';
  const f = mockFetch([goodResponse(low), goodResponse(low), goodResponse(low)]);
  const engine = createLLMEngine({ fetchImpl: f, maxIterations: 3, threshold: 0.99 });
  const r = await engine.optimize('帮我看看');
  assert.equal(r.iterations, 3, '应跑满 3 轮');
}

// 3) LLM 报错 → 降级保留上一轮
{
  const f = mockFetch([
    goodResponse('第一轮好的结果'),
    new Error('500 Internal Server Error'),
  ]);
  const engine = createLLMEngine({ fetchImpl: f, maxIterations: 3 });
  const r = await engine.optimize('帮我看看');
  assert.equal(r.iterations, 2, '第二轮失败后停止');
  assert.ok(r.errors.length >= 1, '应记录错误');
  assert.ok(r.optimized.includes('第一轮好的结果'), '保留第一轮结果');
}

// 4) 缺 fetchImpl → 抛 LLMEngineError
{
  assert.throws(() => createLLMEngine({}), LLMEngineError, '缺 fetchImpl 应抛错');
}

// 5) API 非 200 → 抛 LLMEngineError
{
  const f = mockFetch([{ status: 401, statusText: 'Unauthorized', body: {} }]);
  const engine = createLLMEngine({ fetchImpl: f });
  const r = await engine.optimize('测试');
  assert.ok(r.errors.length >= 1, '非 200 应记录错误');
}

// 6) 劣化稿不得被采纳：基线是「原文自己的评分」（与宿主引擎语义对齐）
{
  const strong = '你是一位资深工程师。背景：系统已有用户模块。任务：实现登录接口，返回 JSON。约束：符合规范。输出：代码块，分步骤。';
  const f = mockFetch([goodResponse('随便写点东西')]);
  const engine = createLLMEngine({ fetchImpl: f, maxIterations: 1 });
  const r = await engine.optimize(strong);
  assert.equal(r.optimized, strong, '劣于原文的稿不得被采纳');
  assert.equal(r.improved, false, '未采纳任何改写时 improved 应为 false');
  assert.equal(r.errors.length, 0, '劣化不是错误');
}

// 7) 近乎同分的改写仍应被采纳（1 分以内属噪声，不阻断优化）
{
  const strong = '你是一位资深工程师。背景：系统已有用户模块。任务：实现登录接口，返回 JSON。约束：符合规范。输出：代码块，分步骤。';
  const nearTie = strong.slice(0, -1);
  const f = mockFetch([goodResponse(nearTie)]);
  const engine = createLLMEngine({ fetchImpl: f, maxIterations: 1 });
  const r = await engine.optimize(strong);
  assert.equal(r.optimized, nearTie, '近乎同分的改写应被采纳');
  assert.equal(r.improved, true);
}

console.log('LLM 引擎自测全部通过 ✅');
