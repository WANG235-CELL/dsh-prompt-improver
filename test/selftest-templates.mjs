// 模板库自测：node selftest-templates.mjs
import assert from 'node:assert/strict';
import { TEMPLATES } from '../templates.js';

// 1) 5 个场景
assert.equal(TEMPLATES.length, 5, '应有 5 个场景');

// 2) 每个模板有 id/label/icon/body
for (const t of TEMPLATES) {
  assert.ok(t.id, `${t.label} 缺 id`);
  assert.ok(t.label, `${t.id} 缺 label`);
  assert.ok(t.icon, `${t.id} 缺 icon`);
  assert.ok(typeof t.body === 'string' && t.body.length > 0, `${t.id} 缺 body`);
  // body 含五要素引导句
  assert.ok(t.body.includes('【角色】'), `${t.id} body 缺【角色】`);
  assert.ok(t.body.includes('【任务】'), `${t.id} body 缺【任务】`);
  assert.ok(t.body.includes('【输出】'), `${t.id} body 缺【输出】`);
}

// 3) id 唯一
const ids = TEMPLATES.map((t) => t.id);
assert.equal(new Set(ids).size, ids.length, 'id 应唯一');

// 4) 模板 body 经本地优化后仍含引导句（幂等不破坏）
import { optimize } from '../optimizer-core.js';
for (const t of TEMPLATES) {
  const r = optimize(t.body);
  assert.ok(r.optimized.includes('【角色】'), `${t.id} 优化后应保留【角色】`);
  assert.ok(r.optimized.includes('【任务】'), `${t.id} 优化后应保留【任务】`);
}

console.log('模板库自测全部通过 ✅');
