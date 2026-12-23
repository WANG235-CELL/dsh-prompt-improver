// 注册桩自测：stub window.__ModuleLoader__ + ctx.slots，
// 从 client.js 源码捕获 factory，断言 conversation.input.right 注册契约。
// 用法：node selftest-route.mjs（client.js 未实现时预期 FAIL）
import fs from 'node:fs';
import assert from 'node:assert/strict';

const ReactShim = {
  createElement: (type, props, ...children) => ({
    type,
    props: props ?? {},
    children: children.length === 1 ? [children[0]] : children,
  }),
  Fragment: Symbol('Fragment'),
  useState(init) {
    let state = typeof init === 'function' ? init() : init;
    return [state, (next) => { state = typeof next === 'function' ? next(state) : next; }];
  },
  useRef(init) { return { current: init }; },
  useEffect(fn) { fn(); },
};
const requireShim = (name) => (name === 'react' ? ReactShim : (() => { throw new Error(`require('${name}') not available in selftest`); })());

// ---- 捕获 client.js 顶层的 load 调用 ----
const src = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
assert.ok(src.includes("window.__ModuleLoader__.load"), 'client.js 应调用 window.__ModuleLoader__.load');

const win = { __captured__: null, __ModuleLoader__: undefined };
// 把 window 守卫条件短路为 true + 顶层 load 调用替换为捕获器，保持 spec 原样。
const finalSrc = src
  .replace(
    /if\s*\(\s*typeof window !== 'undefined' && window\.__ModuleLoader__\s*\)\s*\{/,
    'if (true) {'
  )
  .replace(
    /window\.__ModuleLoader__\.load\(/,
    'window.__captured__ = (spec) => { window.__captured__ = { spec }; return spec; }; window.__captured__('
  );
new Function('window', finalSrc)(win);

const spec = win.__captured__ && win.__captured__.spec;
assert.ok(spec, '应捕获到 load 的 spec');
// 注册 id 必须与 package.json 的 name 一致：宿主以包名作为客户端图行 id，
// 不一致时客户端 bundle 整体不加载（症状：按钮不出现、无报错）。
const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
assert.equal(spec.id, pkg.name, `插件 id 应等于 package.json 的 name（${pkg.name}）`);
assert.equal(typeof spec.factory, 'function', 'spec 应含 factory');

// ---- 执行 factory 取模块对象 ----
const moduleResult = spec.factory(requireShim);
assert.ok(moduleResult, 'factory 应返回模块对象');
assert.deepEqual(moduleResult.inject, ['slots'], 'inject 应只含 slots（Client 本地规则；LLM 走 Agent 工具通道）');
assert.equal(typeof moduleResult.apply, 'function', 'apply 应为函数');

// ---- 执行 apply，捕获 slot 注入与注册 ----
const slots = { injected: [], registered: [] };
const ctx = {
  slots: {
    inject(name, callback) {
      slots.injected.push(name);
      callback(ctx); // 宿主语义：inject 时注册器回调即被执行
    },
    register(opts, component) {
      slots.registered.push({ opts, component });
      return () => {};
    },
  },
  remote: undefined,
};
moduleResult.apply(ctx);

assert.ok(slots.injected.includes('conversation.input.right'), '应注入 conversation.input.right 槽位');
const reg = slots.registered.find((r) => r.opts.id === 'prompt-optimizer.button');
assert.ok(reg, '应注册 prompt-optimizer.button');
assert.equal(reg.opts.name, 'conversation.input.right', 'name 字段应为槽位名');
assert.equal(typeof reg.component, 'function', 'component 应为函数');
assert.equal(reg.opts.order, 900, 'order 应为 900（排在原生右排控件之后）');

// ---- 引擎同源断言：client.js 的引擎块由 optimizer-core.js 生成（逐字一致性见 selftest-drift.mjs） ----
const coreSrc = fs.readFileSync(new URL('../optimizer-core.js', import.meta.url), 'utf8');
for (const marker of ['INLINE:optimizer-core.js', 'FILLER_WORDS', 'FUZZY_WORDS', 'SKELETON_SECTIONS', 'MAX_PARAGRAPH_CHARS']) {
  assert.ok(src.includes(marker), `client.js 应内联引擎标记 ${marker}`);
}
assert.ok(coreSrc.includes('FILLER_WORDS') && coreSrc.includes('FUZZY_WORDS'), 'optimizer-core.js 应含规则表');

console.log('注册桩自测全部通过 ✅');
