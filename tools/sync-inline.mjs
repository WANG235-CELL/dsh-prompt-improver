#!/usr/bin/env node
/**
 * 内联同步器 —— 把共享模块生成为 client.js / index.js 里的内联块。
 *
 * 为什么需要它：
 *   插件的运行时（浏览器里的 client.js、宿主里的 index.js）必须自包含，
 *   不能依赖运行时的模块解析；而共享模块（settings-core / optimizer-core /
 *   evaluator / meta-prompt）才是被自测覆盖的那一份。手工维护两份必然漂移，
 *   于是「自测绿、运行行为不对」。
 *
 *   本脚本让共享模块成为唯一事实来源：内联块是**生成物**，
 *   selftest-drift.mjs 每次都比对生成结果，漂移即测试失败（CI 拦截）。
 *
 * 用法：
 *   node tools/sync-inline.mjs          # 写入内联块
 *   node tools/sync-inline.mjs --check  # 只校验（CI 用；不一致退出码 1）
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/**
 * 内联目标表。
 * - module：共享模块文件名（相对仓库根）
 * - key：内联块标识，也是导出对象的常量名后缀（PO_<KEY>）
 * - indent：内联块所在作用域的缩进空格数（client.js 在函数体内 = 2，index.js 顶层 = 0）
 */
export const TARGETS = [
  { file: 'client.js', module: 'settings-core.js', key: 'SETTINGS', indent: 2 },
  { file: 'client.js', module: 'optimizer-core.js', key: 'ENGINE', indent: 2 },
  { file: 'client.js', module: 'evaluator.js', key: 'EVALUATOR', indent: 2 },
  { file: 'client.js', module: 'chat-context.js', key: 'CHATCTX', indent: 2 },
  { file: 'index.js', module: 'evaluator.js', key: 'EVALUATOR', indent: 0 },
  { file: 'index.js', module: 'meta-prompt.js', key: 'META', indent: 0 },
];

/**
 * 把模块源码转成可内联的 IIFE 体：去掉 import/export，收集导出名。
 * @param {string} source 模块源码
 * @returns {{ body: string, exported: string[] }}
 */
export function embed(source) {
  const exported = [];
  const out = [];
  for (const line of source.split('\n')) {
    if (/^\s*import\s/.test(line)) continue;
    let m = line.match(/^export\s+(?:async\s+)?function\s+([A-Za-z0-9_$]+)/);
    if (m) { exported.push(m[1]); out.push(line.replace(/^export\s+/, '')); continue; }
    m = line.match(/^export\s+(?:const|let|var)\s+([A-Za-z0-9_$]+)/);
    if (m) { exported.push(m[1]); out.push(line.replace(/^export\s+/, '')); continue; }
    if (/^export\s+default\s/.test(line)) continue;
    if (/^export\s*\{/.test(line)) {
      const inner = line.replace(/^export\s*\{/, '').replace(/\}\s*;?\s*$/, '');
      for (const part of inner.split(',')) {
        const t = part.trim();
        if (!t) continue;
        const as = t.split(/\s+as\s+/);
        exported.push((as[1] || as[0]).trim());
      }
      continue;
    }
    out.push(line);
  }
  return { body: out.join('\n').replace(/\s+$/, ''), exported };
}

/** 生成内联块文本（标记 + IIFE）。 */
export function renderBlock({ module, key, indent }, source) {
  const { body, exported } = embed(source);
  const pad = ' '.repeat(indent);
  const inner = ' '.repeat(indent + 2);
  const bodyLines = body.split('\n').map((l) => (l ? inner + l : l));
  const names = exported.join(', ');
  return [
    `${pad}// >>> INLINE:${module} BEGIN（由 tools/sync-inline.mjs 生成，请勿手改） >>>`,
    `${pad}const PO_${key} = (() => {`,
    ...bodyLines,
    `${inner}return { ${names} };`,
    `${pad}})();`,
    `${pad}// <<< INLINE:${module} END <<<`,
  ].join('\n');
}

/** 正则元字符转义。 */
function escRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 取出文件里某个内联块的当前文本（找不到返回 null）。 */
export function readBlock(text, module) {
  const esc = escRe(module);
  const re = new RegExp(
    `^[ \\t]*// >>> INLINE:${esc} BEGIN[^\\n]*\\n[\\s\\S]*?^[ \\t]*// <<< INLINE:${esc} END[^\\n]*$`,
    'm',
  );
  const m = text.match(re);
  return m ? m[0].replace(/^[ \t]*\n/, '').replace(/\n[ \t]*$/, '') : null;
}

/** 用新块替换文件里的旧块（按标记定位，块不存在则报错）。 */
export function replaceBlock(text, module, block) {
  const esc = escRe(module);
  const re = new RegExp(
    `^[ \\t]*// >>> INLINE:${esc} BEGIN[^\\n]*\\n[\\s\\S]*?^[ \\t]*// <<< INLINE:${esc} END[^\\n]*$`,
    'm',
  );
  if (re.test(text)) return text.replace(re, () => block);
  throw new Error(`目标文件里找不到 INLINE:${module} 标记，请先手工插入标记块`);
}

/** 生成全部目标的新内容。 */
export function buildAll(root = ROOT) {
  const files = new Map();
  for (const target of TARGETS) {
    const src = readFileSync(path.join(root, target.module), 'utf8');
    const block = renderBlock(target, src);
    const filePath = path.join(root, target.file);
    const current = files.has(target.file)
      ? files.get(target.file)
      : readFileSync(filePath, 'utf8');
    files.set(target.file, replaceBlock(current, target.module, block));
  }
  return files;
}

/** --check：比对生成结果与磁盘内容，返回不一致的文件列表。 */
export function checkAll(root = ROOT) {
  const out = [];
  for (const target of TARGETS) {
    const src = readFileSync(path.join(root, target.module), 'utf8');
    const block = renderBlock(target, src);
    const filePath = path.join(root, target.file);
    const text = readFileSync(filePath, 'utf8');
    const current = readBlock(text, target.module);
    if (current !== block) out.push(`${target.file} :: INLINE:${target.module}`);
  }
  return out;
}

function main() {
  const check = process.argv.includes('--check');
  if (check) {
    const bad = checkAll();
    if (bad.length) {
      console.error('内联块与共享模块不一致（请运行 node tools/sync-inline.mjs）：');
      bad.forEach((b) => console.error('  ✗ ' + b));
      process.exit(1);
    }
    console.log('内联同步检查通过：所有内联块与共享模块一致 ✅');
    return;
  }
  const files = buildAll();
  for (const [name, text] of files) {
    writeFileSync(path.join(ROOT, name), text, 'utf8');
    console.log('已更新 ' + name);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
