# 贡献指南

本地怎么跑、代码写在哪、提交前要过什么。

## 环境

Node.js ≥ 20。运行时零依赖，不需要额外装包。

```bash
git clone https://github.com/WANG235-CELL/dsh-prompt-improver.git
cd dsh-prompt-improver
npm ci
npm test
```

## 三条命令

| 命令 | 作用 | 何时跑 |
|---|---|---|
| `npm test` | 12 个自测套件（`test/selftest-*.mjs`），纯 Node、无外部依赖 | 每次改动后 |
| `npm run verify` | 跑 `npm pack --dry-run`，断言发布包恰好 15 个文件 | 增删源文件、改 `package.json` 的 `files` 后 |
| `npm run sync` | 把四个共享模块的源码同步进 `client.js` / `index.js` 的内联块 | 改了下面列的四个文件后，**必须**跑 |

### 为什么需要 `npm run sync`

宿主只注入单个 client 文件。为了不在 `client.js` 里重写一遍规则引擎，四个纯逻辑模块的源码被内联进 `client.js`，用哨兵标记圈起来：

```js
// >>> INLINE:settings-core.js BEGIN（由 tools/sync-inline.mjs 生成，请勿手改）>>>
...
// >>> INLINE:settings-core.js END <<<
```

`tools/sync-inline.mjs` 负责把外部文件的内容替换进对应内联块。**直接改内联块里的内容会在下次 sync 时被覆盖**，要改就改外部源文件然后跑 `npm run sync`。

`test/selftest-drift.mjs` 每次都比对内联块和源文件，漏跑 sync 会直接测试失败。

## 代码写在哪

```
index.js           宿主侧：迭代收敛编排 + LLM 通道
client.js          客户端侧：按钮、设置面板、写回/撤销、locale
optimizer-core.js  本地规则引擎
evaluator.js       五维评分器 + compareToBaseline
llm-engine.js      直连 LLM 引擎（自定义端点）
meta-prompt.js     优化指令模板
chat-context.js    会话尾部抽取
settings-core.js   设置持久化
locale/zh.json     中文文案
```

### 几条约定

1. **择优口径只有一处。** `evaluator.js` 的 `compareToBaseline` 是唯一的判定入口，宿主迭代引擎、直连 LLM 引擎、客户端兜底三处都调它。不要在别处写死阈值或基线 —— `selftest-drift.mjs` 的 D6 用例会扫源码，违规改动会失败。
2. **文案有两份，要同步。** `client.js` 里的 `DICT` 与 `locale/zh.json` 必须逐字一致，`selftest-edge.mjs` 有守卫。改文案要同时改两处，然后跑 `npm run sync`。
3. **写回只写不劣于原文的稿。** 两条通道都要过 `compareToBaseline`；劣于原文就保留原稿并提示。
4. **`client.js` 不要整体重排。** 它两千多行，内联块靠行首哨兵定位，格式化会破坏 sync。改这个文件时只动需要的行。
5. **纯逻辑模块保持纯函数。** `optimizer-core.js` / `evaluator.js` / `chat-context.js` / `settings-core.js` 不依赖宿主 API 和 DOM，Node 端才能直接测。

## 提交

用 [Conventional Commits](https://www.conventionalcommits.org/)：

```
<type>(<scope>): <subject>

type:  feat | fix | docs | chore | test | refactor | perf | build | ci
scope: client | host | evaluator | optimizer | settings | llm | docs | repo
```

标题行不加句号。正文（如果有）写**为什么**，不是写改了什么 —— diff 已经说了改了什么。

提交前跑：

```bash
npm test
npm run verify
npm run sync      # 改了四个内联源文件之一时
git diff --check
```

## 拉取请求

1. 从 `main` 切分支：`git switch -c feat/xxx`。
2. 改动 + 自测 + 提交。
3. `git push -u origin <分支名>`。
4. 开 PR 到 `main`，写清改了什么、为什么、怎么验证的。

CI 跑 Ubuntu/Windows × Node 20/22 的 `npm ci` + `npm test` + `npm run verify` + 内联同步校验，全绿才可合并。

改了 `client.js` 或四个内联源文件时，PR 里贴一下 `npm run sync` 之后的 diff，方便 reviewer 对照内联块的变化。

## 发布（维护者）

npm 版本发出去撤不回，所以只有维护者发。

```bash
# 版本号三处要同步：package.json、package-lock.json、client.js 的 const VERSION
npm test && npm run verify

git commit -am "chore(v1.9.0): ..."
git tag -a v1.9.0 -m "v1.9.0"
git push origin main && git push origin v1.9.0

npm publish --registry=https://registry.npmjs.org --provenance=false
```

本机 `.npmrc` 若把 registry 指向国内镜像，镜像上没有凭据会报 `ENEEDAUTH`，发布时显式加 `--registry=https://registry.npmjs.org`。仓库的 `.npmrc` 开了 provenance，本地发布要加 `--provenance=false`。

发完更新 `CHANGELOG.md`。

## License

提交贡献即表示同意你的贡献按 [MIT 协议](LICENSE) 授权。
