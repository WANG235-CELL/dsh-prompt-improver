// 漂移守卫自测（selftest-drift.mjs）
//
// 为什么要它：client.js / index.js 运行时必须自包含，所以共享模块在运行时
// 是「内联副本」。手工维护副本必然漂移，于是「自测全绿、线上行为不同」——
// 这正是本次审计发现的核心病根之一。
//
// 现在内联块是**生成物**：tools/sync-inline.mjs 从共享模块生成，
// 本测试每次都比对生成结果。改了共享模块忘了重新生成 → 立即失败。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkAll, TARGETS, renderBlock } from '../tools/sync-inline.mjs';

const dir = path.dirname(fileURLToPath(import.meta.url));
let pass = 0;
const failures = [];
async function t(name, fn) {
  try { await fn(); pass += 1; }
  catch (e) { failures.push(`${name}\n    ${e?.message || e}`); }
}

await t('D1 所有内联块与共享模块逐字一致', async () => {
  const bad = checkAll(path.join(dir, '..'));
  assert.deepEqual(bad, [], `以下内联块已漂移，请运行 node tools/sync-inline.mjs：\n${bad.join('\n')}`);
});

await t('D2 内联块确实是自包含的（不残留 import/export 语句）', async () => {
  for (const target of TARGETS) {
    const text = readFileSync(path.join(dir, '..', target.file), 'utf8');
    const re = new RegExp(
      `^[ \\t]*// >>> INLINE:${target.module.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')} BEGIN[^\\n]*\\n([\\s\\S]*?)^[ \\t]*// <<< INLINE:${target.module.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')} END[^\\n]*$`,
      'm',
    );
    const m = text.match(re);
    assert.ok(m, `${target.file} 缺少 INLINE:${target.module} 块`);
    const body = m[1];
    assert.ok(!/^\s*import\s/m.test(body), `${target.file}::${target.module} 内联块里出现了 import`);
    assert.ok(!/^\s*export\s/m.test(body), `${target.file}::${target.module} 内联块里出现了 export`);
  }
});

await t('D3 生成器是幂等的（连续两次生成结果相同）', async () => {
  const target = TARGETS[0];
  const src = readFileSync(path.join(dir, '..', target.module), 'utf8');
  const a = renderBlock(target, src);
  const b = renderBlock(target, src);
  assert.equal(a, b, '同样的输入必须生成同样的块');
});

await t('D4 内联块的导出名齐全（PO_* 对象含全部导出）', async () => {
  for (const target of TARGETS) {
    const src = readFileSync(path.join(dir, '..', target.module), 'utf8');
    const block = renderBlock(target, src);
    const obj = new Function(`${block}\nreturn PO_${target.key};`)();
    const mod = await import(pathToFileURL(path.join(dir, '..', target.module)).href);
    const modKeys = Object.keys(mod).filter((k) => k !== 'default').sort();
    const blockKeys = Object.keys(obj).sort();
    assert.deepEqual(blockKeys, modKeys, `${target.file}::${target.module} 导出名与模块不一致`);
    for (const k of modKeys) {
      assert.ok(k in obj, `${target.file}::${target.module} 缺少导出 ${k}`);
    }
  }
});

await t('D5 共享模块本身能被 Node 直接加载（生成物不是唯一入口）', async () => {
  const core = await import('../optimizer-core.js');
  const ev = await import('../evaluator.js');
  const set = await import('../settings-core.js');
  const meta = await import('../meta-prompt.js');
  assert.equal(typeof core.optimize, 'function');
  assert.equal(typeof ev.evaluatePrompt, 'function');
  assert.equal(typeof set.readSettings, 'function');
  assert.ok(meta.LLM_META_PROMPT.length > 50, 'meta-prompt 不能是空壳');
  assert.ok(
    meta.LLM_META_PROMPT.includes('禁止使用【角色】等标签分节'),
    '生产 meta-prompt 应明确禁止【角色】标签分节',
  );
  assert.ok(
    !meta.LLM_META_PROMPT.includes('补全五要素结构'),
    '生产 meta-prompt 不应残留早期 V2 的「补全五要素结构」指令',
  );
});

await t('D6 三条择优路径共用同一把尺子（不各自写死阈值）', async () => {
  const indexSrc = readFileSync(path.join(dir, '..', 'index.js'), 'utf8');
  const clientSrc = readFileSync(path.join(dir, '..', 'client.js'), 'utf8');
  const llmSrc = readFileSync(path.join(dir, '..', 'llm-engine.js'), 'utf8');

  // 宿主迭代引擎与客户端兜底：走内联 evaluator 的 compareToBaseline
  assert.ok(indexSrc.includes('PO_EVALUATOR.compareToBaseline'), 'index.js 必须走 PO_EVALUATOR.compareToBaseline');
  assert.ok(clientSrc.includes('PO_EVALUATOR.compareToBaseline'), 'client.js 必须走 PO_EVALUATOR.compareToBaseline');

  // 直连 LLM 引擎：模块级 import，且不再自带阈值常量
  assert.ok(
    /import\s*\{[^}]*compareToBaseline[^}]*\}\s*from\s*'\.\/evaluator\.js'/.test(llmSrc),
    'llm-engine.js 必须从 evaluator.js 导入 compareToBaseline',
  );
  assert.ok(
    !/const\s+SCORE_TOLERANCE\s*=\s*0\.01/.test(llmSrc),
    'llm-engine.js 不得自带阈值常量（应由 evaluator.js 统一提供）',
  );
  assert.ok(
    /compareToBaseline\(/.test(llmSrc),
    'llm-engine.js 必须用 compareToBaseline 做择优判定',
  );
});

if (failures.length) {
  console.error(`漂移守卫自测：${pass} 通过 / ${failures.length} 失败`);
  failures.forEach((f) => console.error(' ✗ ' + f));
  process.exit(1);
}
console.log(`漂移守卫自测全部通过 ✅（${pass} 条）`);
