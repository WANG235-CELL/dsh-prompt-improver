// 变体引擎自测（打桩 fetch）：node selftest-variants.mjs
import assert from 'node:assert/strict';
import { createVariantEngine, LLMEngineError } from '../llm-engine.js';

function mockVariantFetch(calls) {
  let i = 0;
  const fn = async () => {
    const c = calls[i] || calls[calls.length - 1];
    i++;
    if (c instanceof Error) throw c;
    if (c === null) return { ok: false, status: 500, statusText: 'Internal', json: async () => ({}) };
    return { ok: true, status: 200, statusText: '', json: async () => c };
  };
  fn.calls = () => i;
  return fn;
}

// 1) generateVariants 返回 2 个变体
{
  const f = mockVariantFetch([
    { choices: [{ message: { content: '变体A：你是一位工程师。任务：实现接口。输出：代码块。' } }] },
    { choices: [{ message: { content: '变体B：你是一位专家。任务：实现接口，约束：规范。输出：JSON。' } }] },
  ]);
  const ve = createVariantEngine({ fetchImpl: f });
  const r = await ve.generateVariants('帮我看看这个');
  assert.equal(r.variants.length, 2, '应有 2 个变体');
  assert.equal(r.variants[0].temperature, 0.2);
  assert.equal(r.variants[1].temperature, 0.7);
  assert.ok(r.variants[0].score > 0, '正常变体应有分数');
  assert.ok(r.variants[0].text.includes('变体A'), '应返回 LLM 结果');
}

// 2) 温度数组可自定义
{
  const f = mockVariantFetch([
    { choices: [{ message: { content: 'x' } }] },
    { choices: [{ message: { content: 'y' } }] },
  ]);
  const ve = createVariantEngine({ fetchImpl: f, temperatures: [0.1, 0.9] });
  const r = await ve.generateVariants('测试');
  assert.equal(r.variants[0].temperature, 0.1);
  assert.equal(r.variants[1].temperature, 0.9);
}

// 3) 缺 fetchImpl → 抛错
{
  assert.throws(() => createVariantEngine({}), LLMEngineError);
}

// 4) 单变体 LLM 失败（空 choices）→ 降级保留原文 + 记录错误
{
  const f = mockVariantFetch([
    { choices: [{ message: { content: '好的结果' } }] },
    { choices: [] },
  ]);
  const ve = createVariantEngine({ fetchImpl: f });
  const r = await ve.generateVariants('帮我看看');
  assert.equal(r.variants[0].text, '好的结果', '正常变体');
  assert.ok(r.variants[1].errors.length >= 1, '失败变体应有错误记录');
  assert.equal(r.variants[1].text, '帮我看看', '失败时保留原文');
}

console.log('变体引擎自测全部通过 ✅');
