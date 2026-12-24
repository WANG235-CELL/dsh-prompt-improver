// 打包清单自测（tools/check-pack.mjs）
//
// 为什么需要它：package.json 的 "files" 白名单一旦漏写，发布出去的东西就
// 少了模块；一旦多写（比如把 selftest-*.mjs 或调试日志打进去），包就变胖、
// 还可能把本地调试残留带给用户。npm pack --dry-run 能真实反映发布内容，
// 所以 CI 里直接断言它。
//
// 用法：node tools/check-pack.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 发布包必须且只包含这些文件
const EXPECTED = [
  'LICENSE',
  'README.md',
  'chat-context.js',
  'client.js',
  'cordis.patch.yml',
  'evaluator.js',
  'icon.svg',
  'index.js',
  'llm-engine.js',
  'locale/zh.json',
  'meta-prompt.js',
  'optimizer-core.js',
  'package.json',
  'settings-core.js',
  'templates.js',
].sort();

// 绝不能进包的文件（自测、工具、调试残留、仓库治理文件）
const FORBIDDEN = [
  /^selftest-.*\.mjs$/,
  /^tools\//,
  /^enhance-log\.jsonl$/,
  /^\.git/,
  // 仓库协作与治理文件：属于 GitHub 仓库，不属于 npm 分发物
  /^test\//,
  /^docs\//,
  /^\.github\//,
  /^CONTRIBUTING\.md$/,
  /^CHANGELOG\.md$/,
  /^CODE_OF_CONDUCT\.md$/,
  /^SECURITY\.md$/,
  /^\.editorconfig$/,
  /^\.npmrc$/,
];

// Windows 上直接 spawn npm.cmd 会 EINVAL（.cmd 需要 shell），而用
// shell:true 又会触发 DEP0190 警告。走 cmd.exe 显式执行最稳。
const isWin = process.platform === 'win32';
const cmd = isWin ? process.env.ComSpec || 'cmd.exe' : 'npm';
const args = isWin ? ['/d', '/s', '/c', 'npm', 'pack', '--dry-run', '--json'] : ['pack', '--dry-run', '--json'];
const res = spawnSync(cmd, args, { cwd: root, encoding: 'utf8' });
if (res.error) {
  console.error(`无法执行 npm pack：${res.error.message}`);
  process.exit(1);
}
const out = res.stdout || '';
let parsed;
try {
  parsed = JSON.parse(out);
} catch {
  console.error(`npm pack --dry-run --json 输出不是合法 JSON，无法校验发布清单：\n${out.slice(0, 400)}`);
  process.exit(1);
}
const files = (parsed[0]?.files || []).map((f) => f.path).sort();

const missing = EXPECTED.filter((f) => !files.includes(f));
const extra = files.filter((f) => !EXPECTED.includes(f));
const forbidden = files.filter((f) => FORBIDDEN.some((re) => re.test(f)));

if (missing.length) {
  console.error(`✗ 发布包缺少 ${missing.length} 个文件：\n  ${missing.join('\n  ')}`);
}
if (extra.length) {
  console.error(`✗ 发布包混入了 ${extra.length} 个不该发布的文件：\n  ${extra.join('\n  ')}`);
}
if (forbidden.length) {
  console.error(`✗ 发布包包含禁止项：\n  ${forbidden.join('\n  ')}`);
}
if (missing.length || extra.length || forbidden.length) process.exit(1);

console.log(`发布清单自测通过 ✅（${files.length} 个文件，与预期完全一致）`);
