# 贡献指南

感谢你考虑为 `dsh-prompt-improver` 做贡献。这份文档说明本地怎么跑起来、代码写在哪、提交前必须过什么。

> English summary: see [Code of Conduct](#code-of-conduct) for behavioural expectations; the workflow below is Chinese-first because the codebase's comments and user-facing strings are Chinese.

## 环境要求

| 依赖 | 版本 | 说明 |
|---|---|---|
| Node.js | ≥ 20 | CI 矩阵覆盖 20 / 22；`npm ci` 需要 20+ |
| npm | ≥ 10 | 随 Node 20+ 自带 |
| Git | 任意近期版本 | 仓库用 LF 换行（`.gitattributes`） |

**不需要**额外安装依赖 —— 本项目运行时零依赖，`node_modules/` 只在 CI 里为空。

## 快速开始

```bash
git clone https://github.com/WANG235-CELL/dsh-prompt-improver.git
cd dsh-prompt-improver
npm ci        # 无依赖，实际只是校验 lock 文件
npm test      # 12 个自测套件
npm run verify  # 校验 npm 发布包内容
```

## 三条命令

| 命令 | 作用 | 何时跑 |
|---|---|---|
| `npm test` | 12 个自测套件（`test/selftest-*.mjs`），纯 Node、无外部依赖 | 每次改动后 |
| `npm run verify` | 跑 `npm pack --dry-run`，断言发布包恰好 15 个文件且不含内部文件 | 改了 `package.json` 的 `files`、加删源文件后 |
| `npm run sync` | 把 `settings-core.js` / `optimizer-core.js` / `evaluator.js` / `chat-context.js` 的源码同步进 `client.js` 的内联块 | 改了上面这四个文件之一后，**必须**跑 |

### 为什么需要 `npm run sync`

宿主（DeepSeek Harness）只注入**单个** `client.js` 文件。为了避免在 `client.js` 里重复写一遍规则引擎，四个纯逻辑模块的源码被内联进 `client.js`，并用哨兵标记圈起来：

```js
// >>> INLINE:settings-core.js BEGIN（由 tools/sync-inline.mjs 生成，请勿手改）>>>
...
// >>> INLINE:settings-core.js END <<<
```

`tools/sync-inline.mjs` 负责把外部文件的内容替换进对应内联块。**直接改内联块里的内容会在下次 sync 时被覆盖。** 正确做法是改外部源文件，然后跑 `npm run sync`。

`test/selftest-drift.mjs` 有守卫用例：内联块与外部文件不一致时测试会失败，所以漏跑 `sync` 不会漏到 CI。

## 代码写在哪

```
index.js          Host 侧：迭代收敛编排 + LLM 通道（宿主/自定义）
client.js         Client 侧：UI 按钮、设置面板、写回/撤销、locale
optimizer-core.js 本地规则引擎
evaluator.js      五维评分器 + compareToBaseline（择优口径唯一来源）
llm-engine.js     直连 LLM 引擎（自定义端点用）
meta-prompt.js    优化指令模板
chat-context.js   会话尾部窗口抽取（纯函数）
settings-core.js  设置持久化（宿主端）
locale/zh.json    中文文案（与 client.js 内置词典同步）
```

### 硬约束（改动前务必读）

1. **`evaluator.js` 的 `compareToBaseline` 是"择优口径"的唯一来源。** 宿主迭代引擎、直连 LLM 引擎、客户端兜底三处都调用它。**禁止**在任何其他地方写死阈值或基线 —— `test/selftest-drift.mjs` 的 D6 用例会扫源码并让违规改动失败。
2. **文案有单一口径。** `client.js` 里的 `DICT` 与 `locale/zh.json` 必须逐字一致，由 `test/selftest-edge.mjs` 守卫。改文案要同时改两处，然后跑 `npm run sync`。
3. **客户端写回只写"不劣于原文"的稿子。** 宿主 LLM 通道、客户端兜底通道都要过 `compareToBaseline` 门槛；劣于原文就保留原稿并如实提示，绝不写回劣化稿。
4. **`client.js` 不要整体重排。** 它有 2400+ 行且内联块靠行首哨兵定位，格式化会破坏 `sync`。改这个文件时只动需要的行。
5. **纯逻辑模块保持纯函数。** `optimizer-core.js` / `evaluator.js` / `chat-context.js` / `settings-core.js` 不得依赖宿主 API 或 DOM，这样 Node 端能直接测。

## 提交规范

用 [Conventional Commits](https://www.conventionalcommits.org/)：

```
<type>(<scope>): <subject>

type:  feat | fix | docs | chore | test | refactor | perf | build | ci
scope: client | host | evaluator | optimizer | settings | llm | docs | repo
```

示例：

```
fix(client): 兜底稿也过「不劣于原文」门槛
docs(v1.8.1): README 更正发布状态
chore(repo): .gitignore 去掉 UTF-8 BOM
```

- 标题行用中文或英文都可以，但同一批改动内保持一致。
- 标题行不加句号。
- 正文（若有）说明**为什么**，不是"改了什么" —— diff 已经说了改了什么。

## 提交前检查清单

```bash
npm test          # 必须全绿
npm run verify    # 改了 files 白名单或增删文件时必须
npm run sync      # 改了四个内联源文件之一时必须
git diff --check  # 确认没有行尾空白 / 冲突标记
```

四条都过了再推。

## 拉取请求

1. 从 `main` 切分支：`git switch -c feat/xxx` 或 `fix/xxx`。
2. 改动 + 自测 + 提交（见上）。
3. 推送：`git push -u origin <分支名>`。
4. 开 PR 到 `main`。PR 描述里写清：改了什么、为什么、怎么验证的。
5. CI 会跑 Ubuntu/Windows × Node 20/22 的 `npm ci` + `npm test` + `npm run verify`，全绿才可合并。

**改动 `client.js` 或四个内联源文件时，PR 里请贴出 `npm run sync` 之后的 `git diff`**，方便 reviewer 核对内联块变化。

## 发布流程（维护者）

发布是不可逆操作（npm 版本不可删除，只能弃用），所以只有维护者执行：

```bash
# 1. 版本号三处同步：package.json、package-lock.json、client.js 的 const VERSION
npm test && npm run verify

# 2. 提交 + 打 tag
git commit -am "chore(v1.9.0): ..."
git tag -a v1.9.0 -m "v1.9.0"
git push origin main && git push origin v1.9.0

# 3. 发布（先在官方源确认登录态；.npmrc 开了 provenance，本地发布要关掉它）
npm whoami --registry=https://registry.npmjs.org
npm publish --registry=https://registry.npmjs.org --provenance=false
```

> 国内 `.npmrc` 若把 registry 指向镜像，镜像上没有凭据会报 `ENEEDAUTH`；发布务必显式加 `--registry=https://registry.npmjs.org`。

发布后还要更新 `CHANGELOG.md`，并在 README 的「收录与规范符合性」一节确认 `dist-tags.latest` 已切换。

## 代码审查

维护者会重点看这几件事：

- 择优口径是否统一走 `compareToBaseline`（有无新写死的阈值）。
- 文案是否两边（`DICT` 与 `locale/zh.json`）同步。
- 是否引入了对宿主的隐式依赖到纯逻辑模块。
- 是否有对应的新自测用例。
- 改动 `client.js` 内联块时，`sync` 是否跑过（漂移守卫会验）。

## Code of Conduct

参与本项目即表示同意 [行为准则](CODE_OF_CONDUCT.md)。

## License

提交贡献即表示同意你的贡献按 [MIT 协议](LICENSE) 授权。
