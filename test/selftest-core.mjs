// 引擎自测：node selftest-core.mjs
import assert from 'node:assert/strict';
import { optimize, RULE_KEYS } from '../optimizer-core.js';

// 1) 空文本
{
  const r = optimize('');
  assert.equal(r.optimized, '');
  assert.equal(r.changes.length, 0);
}

// 2) 含虚词（尽量/大概/吧被删；句子骨架保留）
{
  const r = optimize('尽量把大概的几个功能做好吧');
  assert.ok(!r.optimized.includes('尽量'));
  assert.ok(!r.optimized.includes('大概'));
  assert.ok(!r.optimized.includes('吧'));
  assert.ok(r.optimized.includes('几个功能做好'));
  assert.ok(r.changes.some((c) => c.rule === 'fillers'));
}

// 3) 长段拆分（>200 字且句子数≥3 才触发；短段落保持不动）
{
  // 单行长段：40 句，每句 6 字 = 240 字 > 200
  const long = Array.from({ length: 40 }, (_, i) => `需求${i + 1}已定。`).join('');
  assert.ok(long.length > 200, `前提：段落应 >200 字（实际 ${long.length}）`);
  const r = optimize(long);
  assert.ok(r.optimized.includes('\n\n'));
  assert.ok(r.changes.some((c) => c.rule === 'split'));

  // 短段落（<200 字）不触发拆分
  const short = '一句话描述需求。';
  const r2 = optimize(short);
  assert.ok(!r2.changes.some((c) => c.rule === 'split'));
}

// 4) 结构补全
{
  const r = optimize('帮我写个登录接口');
  assert.ok(r.optimized.includes('【角色】'));
  assert.ok(r.optimized.includes('【背景】'));
  assert.ok(r.optimized.includes('【约束】'));
  assert.ok(r.optimized.includes('【输出】'));
  assert.ok(r.changes.some((c) => c.rule === 'structure'));
}

// 5) 模糊量词标注（advisory 不改写正文；但结构规则仍会补骨架——正文原文保留）
{
  const r = optimize('给我看一些例子');
  assert.ok(r.changes.some((c) => c.rule === 'advisory'));
  assert.ok(r.optimized.startsWith('给我看一些例子'));
}

// 6) 幂等性：优化两遍结果相同（含结构骨架不重复追加）
{
  const once = optimize('尽量把这个功能做好吧，大概要几天');
  const twice = optimize(once.optimized);
  assert.equal(once.optimized, twice.optimized, '优化两遍应相同（结构骨架幂等）');
  assert.equal((once.optimized.match(/【角色】/g) || []).length, 1, '【角色】骨架只应出现一次');
}

// 8) R7 动词强化：弱动词被替换为强动词
{
  const r = optimize('帮我看看这个代码');
  assert.ok(r.optimized.includes('分析'), 'R7：「看看」应被替换为「分析」');
  assert.ok(r.changes.some((c) => c.rule === 'R7'), 'R7 应产出 change 记录');

  // 不含弱动词的文本不触发
  const r2 = optimize('分析这个代码');
  assert.ok(!r2.changes.some((c) => c.rule === 'R7'), '无弱动词不应触发 R7');
}

// 9) R7 幂等性：优化两遍结果相同
{
  const x = '帮我看看这个';
  const once = optimize(x);
  const twice = optimize(once.optimized);
  assert.equal(once.optimized, twice.optimized, 'R7 幂等');
}

// 10) R8 分隔符归一：≥3 段且无已有分隔符时插入 ### 部分N
{
  const x = '第一段内容。\n\n第二段内容。\n\n第三段内容。';
  const r = optimize(x);
  assert.ok(r.optimized.includes('### 部分'), 'R8：应插入部分标题');
  assert.ok(r.changes.some((c) => c.rule === 'R8'), 'R8 应产出 change 记录');

  // 已有分隔符（### 标题）不触发
  const x2 = '### 标题一\n内容。\n\n### 标题二\n内容。\n\n### 标题三\n内容。';
  const r2 = optimize(x2);
  assert.ok(!r2.changes.some((c) => c.rule === 'R8'), '已有分隔符不应触发 R8');
}

// 11) R9 示例检测：含"任务"但无"示例"时 advisory 提示
{
  // 用 structure:false 隔离 R1，避免 R1 骨架补全干扰 R9 判定
  const x = '请完成以下任务：分析数据。';
  const r = optimize(x, { structure: false });
  assert.ok(r.changes.some((c) => c.rule === 'R9'), 'R9：应产出 change 记录');
  // advisory 不改写正文
  assert.ok(!r.optimized.includes('【示例】'), 'R9 不应向正文插入示例引导（advisory）');

  // 已含"示例"不触发
  const x2 = '请完成以下任务，示例：数据。';
  const r2 = optimize(x2, { structure: false });
  assert.ok(!r2.changes.some((c) => c.rule === 'R9'), '已含"示例"不应触发 R9');
}

// 12) R10 输出格式：无任何格式关键词时 advisory 提示
{
  // 用 structure:false 隔离 R1，避免 R1 骨架补全引入"输出"字样干扰 R10
  const x = '请分析数据。';
  const r = optimize(x, { structure: false });
  assert.ok(r.changes.some((c) => c.rule === 'R10'), 'R10：应产出 change 记录');
  // advisory 不改写正文
  assert.ok(!r.optimized.includes('【输出格式】'), 'R10 不应向正文插入格式引导（advisory）');

  // 已含"输出"不触发
  const x2 = '请分析数据，输出结果。';
  const r2 = optimize(x2, { structure: false });
  assert.ok(!r2.changes.some((c) => c.rule === 'R10'), '已含"输出"不应触发 R10');
}

// 13) R11 长度 advisory：>4000 字时添加 advisory
{
  const x = '请分析数据。'.repeat(1000); // ~6000 字
  const r = optimize(x, { split: false, structure: false, delimiters: false });
  assert.ok(r.changes.some((c) => c.rule === 'R11'), 'R11：超长文本应触发');
  // advisory 不改写正文
  assert.equal(r.optimized, x, 'R11 advisory 不应改写正文');

  // 短文本不触发
  const r2 = optimize('短文本。', { split: false, structure: false, delimiters: false });
  assert.ok(!r2.changes.some((c) => c.rule === 'R11'), '短文本不应触发 R11');
}

// 14) R12 重复检测：相邻句子 Jaccard 相似 >0.6 时 advisory
{
  const x = '请分析数据。请分析数据。';
  const r = optimize(x);
  assert.ok(r.changes.some((c) => c.rule === 'R12'), 'R12：重复句子应触发');

  // 完全不同的句子不触发
  const x2 = '请分析数据。然后撰写报告。';
  const r2 = optimize(x2);
  assert.ok(!r2.changes.some((c) => c.rule === 'R12'), '不同句子不应触发 R12');
}

// 15) R13 列表编号：≥3 行以 -/•/* 开头且无编号时 advisory
{
  const x = '- 第一项\n- 第二项\n- 第三项';
  const r = optimize(x, { structure: false });
  assert.ok(r.changes.some((c) => c.rule === 'R13'), 'R13：无编号列表应触发');

  // 已有编号列表不触发
  const x2 = '1. 第一项\n2. 第二项\n3. 第三项';
  const r2 = optimize(x2, { structure: false });
  assert.ok(!r2.changes.some((c) => c.rule === 'R13'), '已有编号不应触发 R13');
}

// 16) R7-R13 整体幂等：优化两遍结果相同
{
  const x = '帮我看看这个任务。\n\n第二段内容。\n\n第三段内容。';
  const once = optimize(x);
  const twice = optimize(once.optimized);
  assert.equal(once.optimized, twice.optimized, 'R7-R13 整体幂等');
}

// 17) 新规则掩码：verbs/delimiters/examples/format/length/dedup/numbering 默认 true，显式 false 时关闭
{
  const x = '帮我看看这个任务。';
  const rOff = optimize(x, { verbs: false, delimiters: false, examples: false, format: false, length: false, dedup: false, numbering: false });
  assert.ok(!rOff.changes.some((c) => c.rule === 'R7'), 'verbs:false 应关闭 R7');
  const rOn = optimize(x);
  assert.ok(rOn.changes.some((c) => c.rule === 'R7'), '默认应启用 R7');
}

// 18) RULE_KEYS
assert.deepEqual(RULE_KEYS, ['structure', 'fillers', 'split', 'advisory', 'verbs', 'delimiters', 'examples', 'format', 'length', 'dedup', 'numbering']);

// ============ evaluator（V2 Chunk 2）============
import { evaluatePrompt, METRIC_WEIGHTS } from '../evaluator.js';

// 19) 好 prompt 得高分（≥0.80）
{
  const good = '你是一位资深后端工程师。背景：目前系统已有用户模块。任务：实现登录接口，要求返回 JSON 格式。约束：必须符合公司规范，不能引入新依赖。输出：以代码块给出实现，分步骤说明。';
  const r = evaluatePrompt(good, '');
  assert.ok(r.total >= 0.8, `好 prompt 应 ≥0.80（实际 ${r.total}）`);
  assert.ok(r.metrics.structure === 1, '五要素全中');
}

// 20) 差 prompt 得低分（≤0.50）
{
  const bad = '帮我看看，大概弄一下就行，一些东西。';
  const r = evaluatePrompt(bad, '');
  assert.ok(r.total <= 0.5, `差 prompt 应 ≤0.50（实际 ${r.total}）`);
  assert.ok(r.metrics.clarity < 0.5, '弱动词应压低 clarity');
}

// 21) 幂等：相同输入两次结果完全相同
{
  const a = evaluatePrompt('请分析数据，输出 JSON。');
  const b = evaluatePrompt('请分析数据，输出 JSON。');
  assert.deepEqual(a, b, 'evaluatePrompt 幂等');
  assert.equal(a.total, b.total);
}

// 22) length metric：optimized 比 original 长 3 倍时受惩罚
{
  const original = '分析数据。';
  const optimized = original + original + original; // 3× 长
  const r = evaluatePrompt(optimized, original);
  assert.ok(r.metrics.length < 1, `3× 长度应压低 length（实际 ${r.metrics.length}）`);
  // 对照：长度未超 1.5× 时 length=1
  const r2 = evaluatePrompt(original, original);
  assert.equal(r2.metrics.length, 1, '等长时 length 应为 1');
}

// 23) METRIC_WEIGHTS 合计 ≈ 1.0
{
  const sum = Object.values(METRIC_WEIGHTS).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - 1.0) < 1e-9, `权重合计应≈1（实际 ${sum}）`);
}

console.log('引擎自测全部通过 ✅');
