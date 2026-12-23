// 评估器自测：node selftest-evaluator.mjs
//
// 背景：v1.8.0 把「值不值得写回」的判定收敛到 evaluator.compareToBaseline 一处，
// 宿主迭代引擎（index.js）、直连 LLM 引擎（llm-engine.js）、客户端兜底（client.js）
// 三条路径共用同一把尺子。这个套件守住那把尺子本身。
import assert from 'node:assert/strict';
import { evaluatePrompt, compareToBaseline, SCORE_TOLERANCE, METRIC_WEIGHTS } from '../evaluator.js';

let pass = 0;
const failures = [];
function t(name, fn) {
  try {
    fn();
    pass += 1;
    console.log(' ✓ ' + name);
  } catch (e) {
    failures.push(`${name}: ${e && e.message}`);
    console.log(' ✗ ' + name + ' — ' + (e && e.message));
  }
}

const STRONG = '你是一位资深工程师。背景：系统已有用户模块。任务：实现登录接口，返回 JSON。约束：符合规范。输出：代码块，分步骤。';
const WEAK = '帮我写个登录接口';
const MEDIUM = '请帮我分析一下这个季度的销售数据，看看趋势。';

// ---- 1) evaluatePrompt 基本契约 ----
t('evaluatePrompt 返回 0-1 的 total 与五项明细', () => {
  const r = evaluatePrompt(STRONG, WEAK);
  assert.ok(r.total >= 0 && r.total <= 1, 'total 必须落在 0-1');
  assert.equal(r.total, Math.round(r.total * 10000) / 10000, 'total 保留 4 位小数');
  for (const k of Object.keys(METRIC_WEIGHTS)) {
    assert.ok(k in r.metrics, `缺少指标 ${k}`);
  }
  // 权重之和为 1，结构齐全
  const sum = Object.values(METRIC_WEIGHTS).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - 1) < 1e-9, `权重之和应为 1（实际 ${sum}）`);
});

t('结构化提示词得分高于松散提示词', () => {
  const s = evaluatePrompt(STRONG, WEAK).total;
  const w = evaluatePrompt(WEAK, WEAK).total;
  assert.ok(s > w, `结构化（${s}）应高于松散（${w}）`);
});

t('evaluatePrompt 空文本不炸', () => {
  const r = evaluatePrompt('', '');
  assert.equal(typeof r.total, 'number');
});

// ---- 2) compareToBaseline：择优的唯一口径 ----
t('compareToBaseline：基线取原文自评，且自洽', () => {
  const cmp = compareToBaseline(STRONG, WEAK);
  assert.equal(cmp.base, evaluatePrompt(WEAK, WEAK).total, '基线必须是原文自评分');
  assert.equal(cmp.score, evaluatePrompt(STRONG, WEAK).total, '候选分必须是候选稿自评');
  assert.equal(cmp.delta, Math.round((cmp.score - cmp.base) * 10000) / 10000, 'delta 保留 4 位');
  assert.equal(cmp.acceptable, cmp.score >= cmp.base - SCORE_TOLERANCE, 'acceptable 与容差口径一致');
});

t('compareToBaseline：明显劣于原文 → 不可接受', () => {
  const cmp = compareToBaseline(WEAK, STRONG);
  assert.ok(cmp.delta < 0, `劣化稿 delta 应为负（实际 ${cmp.delta}）`);
  assert.equal(cmp.acceptable, false, '明显劣化必须不可接受');
});

t('compareToBaseline：噪声级差异视为可接受（容差内）', () => {
  // 加一个句号：分差在容差内 → 视为打平，不该把用户原稿判掉
  const cmp = compareToBaseline(STRONG + '。', STRONG);
  assert.ok(Math.abs(cmp.delta) <= SCORE_TOLERANCE + 1e-9, `噪声分差应 ≤ 容差（实际 ${cmp.delta}）`);
  assert.equal(cmp.acceptable, true, '容差内差异应判为可接受');
});

t('compareToBaseline：完全相同 → 打平且可接受', () => {
  const cmp = compareToBaseline(STRONG, STRONG);
  assert.equal(cmp.delta, 0);
  assert.equal(cmp.acceptable, true);
});

t('compareToBaseline：自定义容差生效', () => {
  const strict = compareToBaseline(WEAK, STRONG, 0);
  assert.equal(strict.acceptable, false, '容差 0 时劣化不可接受');
  const loose = compareToBaseline(WEAK, STRONG, 5);
  assert.equal(loose.acceptable, true, '容差放宽后应可接受');
});

t('compareToBaseline：非法容差回退到默认值', () => {
  const cmp = compareToBaseline(WEAK, STRONG, Number.NaN);
  assert.equal(cmp.acceptable, compareToBaseline(WEAK, STRONG).acceptable, 'NaN 容差应回退默认值');
});

t('SCORE_TOLERANCE 是 0.01 且被导出', () => {
  assert.equal(SCORE_TOLERANCE, 0.01);
});

// ---- 3) 三条路径共用同一把尺子（出口一致性）----
t('三条路径对同一候选稿给出同一判定', async () => {
  // index.js selectBestText / llm-engine.js optimize / client.js decideFallback
  // 都不允许自带阈值，全部走 compareToBaseline —— 这里验证 evaluator 出口稳定
  const candidate = STRONG + '\n' + STRONG + '\n' + STRONG; // 复读三遍：冗余与长度双降
  const a = compareToBaseline(candidate, STRONG);
  const b = compareToBaseline(candidate, STRONG);
  assert.deepEqual(a, b, '同一输入必须得到同一判定');
  assert.equal(a.acceptable, false, '复读稿（冗余+超长）应被判为不可接受');
  assert.ok(a.delta < -SCORE_TOLERANCE, `劣化幅度应超过容差（实际 ${a.delta}）`);
});

// 汇总
console.log(`\n评估器自测：${pass} 通过 / ${failures.length} 失败`);
if (failures.length) {
  console.log('\n失败清单：');
  failures.forEach((f) => console.log(' ✗ ' + f));
  process.exitCode = 1;
} else {
  console.log('评估器自测全部通过 ✅');
}
