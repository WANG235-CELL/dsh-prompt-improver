# dsh-prompt-improver

DeepSeek Harness（DSH）对话输入框右下角的「增强提示词」按钮插件。

选中文本框里的草稿，一键交给宿主 LLM 迭代收敛优化；LLM 不可用时自动降级为内置本地规则引擎，永远不会白屏。

> Prompt enhancer button for the DSH composer: iterative LLM optimization with a local rule-engine fallback.

📦 已发布到 npm：**[`dsh-prompt-improver`](https://www.npmjs.com/package/dsh-prompt-improver)**（MIT）· 最新版本 `1.8.1`（`dist-tags.latest = 1.8.1`）

[![dshfind](https://dshfind.com/api/badge/WANG235-CELL/dsh-prompt-improver?lang=zh)](https://dshfind.com/zh/plugins/WANG235-CELL/dsh-prompt-improver)
[![npm](https://img.shields.io/npm/v/dsh-prompt-improver?label=npm)](https://www.npmjs.com/package/dsh-prompt-improver)

> 变更历史见 [CHANGELOG.md](CHANGELOG.md) · 参与贡献见 [CONTRIBUTING.md](CONTRIBUTING.md) · 安全问题见 [SECURITY.md](SECURITY.md)

## 功能

- **一键增强**：composer 输入框右下角按钮，对当前草稿做多轮「优化 → 评分 → 收敛」迭代（阈值默认 0.85，最多 2 轮）
- **双通道**：优先走宿主 LLM（跟随当前模型 / 指定宿主模型 / 自定义 OpenAI 兼容端点）；宿主不可用时自动降级本地规则引擎并提示
- **上下文采集**：短草稿自动附带最近 N 条对话（取自宿主 Chat 契约的会话节点，800 字/条、3000 字总预算截断，条数可在设置里调）
- **本地规则引擎**：弱动词替换、冗余词清理、句长拆分、结构化骨架，离线可用
- **评分面板**：结构 / 冗余 / 清晰度 / 格式 / 长度五维评分；以**用户原文为基线**，明显更差的改写自动保留原文并如实提示，绝不把劣化稿写回输入框
- **超时与取消**：整条链路 100s 总预算（多轮共享），外部取消信号直达模型调用；Agent 工具超时 110s，与客户端 120s 等待三级对齐
- **撤销**：一键恢复原稿（程序化写入识别，不误伤宿主状态）
- **宿主契约优先**：草稿读取走 `useInput(s => s.draft)`、写回走 `inputActions.setDraft()`（宿主负责历史合并、光标落点与段落切分，不会被编辑器状态还原）；契约不可用时才退到 DOM 兜底
- **设置面板**：右键按钮打开——模型选择、上下文条数、自定义模型（Base URL / API Key / 模型 ID，可测连通性）
- **locale service 接入**：文案经宿主 locale service 注册，语言切换自动跟随

## 安装

### 方式一：DSH 插件市场（推荐）

DSH 内打开插件市场，搜索 `composer optimizer` 或 `提示词`，一键安装。

> 市场每日自动爬取 GitHub topic `dsh-plugin` 下的公开仓库（本仓库已打上该 topic），收录需要一点时间；想立刻用，走下面的 npm 安装。

### 方式二：npm

```bash
npm install dsh-prompt-improver
# 走国内镜像时若提示找不到包，等镜像同步或显式指定官方源：
npm install dsh-prompt-improver --registry=https://registry.npmjs.org/
```

然后在 DSH 插件管理中启用（或重启 DSH 自动加载）。

### 方式三：从源码

```bash
git clone https://github.com/WANG235-CELL/dsh-prompt-improver.git
cd dsh-prompt-improver
npm install   # 无运行时依赖，仅可选
npm test      # 12 个自测套件（含 95 例边界自测）
```

## 收录与规范符合性（dshfind / dsh-plugin-guide）

市场（dshfind.com）**不需要手动提交**，但要过两道门，缺一不可：

| 门 | 机制（源码级事实） | 本插件状态 |
|---|---|---|
| ① 进入市场目录 | 每日 02:17 UTC（北京 10:17）自动爬 GitHub topic `dsh-plugin` 下的公开仓库；另有 npm `keywords:dsh-plugin` 发现通道与人工收录通道 | ✅ 仓库已打 topic `dsh-plugin`（2026-12-23），下一次抓取即收录 |
| ② npm 包七项复核 | name/version、无 deprecated、无 preinstall/install/postinstall/prepare 生命周期脚本、repository 为 https 且与仓库一致、`dsh.bundle.patch` 为安全相对路径、无 legacy `cordis` 依赖、engines.node + dist integrity 且 tarball 指向官方源 | ✅ 七项全部通过（`npm view dsh-prompt-improver@1.8.0` + 本地包复核） |
| ③ ENTRY 静态检查 | 市场每晚 `npm pack` → 解包 → 用 `dsh-standards@1.6.8` 跑 `--scope entry --entry-claim static --no-exec` | ✅ `status=pass`、`blocking=0`、`hygiene=0`（本地对官方 checker 复检结果） |

声明字段（`package.json` 的 `dsh`）：

```json
"dsh": {
  "capabilities": ["network:ingress", "network:egress", "tools:register"],
  "labels": ["prompt-modification", "third-party-model-provider", "remote-access"],
  "engines.dsh": ">=0.2.2-0 <0.3.0"
}
```

- `network:ingress` —— 插件在宿主 web server 上注册 `POST /prompt-optimizer/enhance`（仅回环）；
- `network:egress` —— 客户端调用宿主路由，以及可选的自定义 OpenAI 兼容端点直连；
- `tools:register` —— 注册 Agent 工具 `prompt-optimizer.enhance`；
- `prompt-modification` —— 改写用户输入框里的系统提示词；
- `third-party-model-provider` —— 可接第三方模型端点；
- `remote-access` —— 声明了入站网络面（与 `network:ingress` 对应）。

> 提示：市场详情页的 README 富化有门槛（仓库 star ≥ 10 才渲染完整 README，否则只有约 60 字薄页）。star 数不影响**收录**，只影响**展示**。

## 使用

1. 在 DSH 对话输入框写草稿；
2. 点右下角「增强提示词」按钮；
3. 等待优化完成，按钮上方出现评分与优化稿，直接回填输入框；
4. 不满意点「撤销」恢复原稿；
5. 右键按钮可打开设置：切换模型、调整上下文条数、添加自定义模型。

## 自定义模型

设置面板 → 自定义模型 → 添加：

| 字段 | 说明 |
|---|---|
| Base URL | OpenAI 兼容端点，如 `https://api.example.com/v1`（自动拼 `/chat/completions`） |
| API Key | 对应密钥 |
| 模型 ID | 如 `gpt-4o-mini` |

「测试」按钮验证连通性后再保存。

## 开发

```bash
npm test          # 回归：12 套件（test/selftest-*.mjs，纯 Node，无外部依赖）
npm run verify    # 发布内容校验（npm pack 白名单 15 个文件）
npm run sync      # 同步 client.js / index.js 里的内联块（改了共享模块后必跑）
```

结构：

```
index.js          Host 侧：迭代收敛编排 + LLM 通道（宿主/自定义）
client.js         Client 侧：UI 按钮、设置面板、写回/撤销、locale
optimizer-core.js 本地规则引擎
evaluator.js      五维评分器 + compareToBaseline（择优口径唯一来源）
llm-engine.js     直连 LLM 引擎（自定义端点用）
meta-prompt.js    优化指令模板（提示词工程规则，供迭代收敛使用）
chat-context.js   会话尾部窗口抽取（宿主 Chat 契约 → 上下文，纯函数）
settings-core.js  设置持久化（宿主端）
locale/zh.json    中文文案（与 client.js 内置词典同步）
test/             12 个自测套件（node test/selftest-*.mjs，纯 Node，无外部依赖）
tools/            sync-inline.mjs（内联代码块同步）、check-pack.mjs（发布内容校验）
.github/workflows/ci.yml  CI：Ubuntu/Windows × Node 20/22 跑 npm ci + npm test + npm run verify + 内联同步校验
```

> `client.js` 有 2400+ 行：宿主只注入单个 client 文件，四个纯逻辑模块（settings-core / optimizer-core / evaluator / chat-context）的源码因此被内联进其中，由 `tools/sync-inline.mjs` 生成、漂移守卫覆盖。改这四个文件后必须跑 `npm run sync`。详见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## v1.8.1 变更

> 完整变更历史见 [CHANGELOG.md](CHANGELOG.md)。本节只列当前版本要点。

| 缺口 | 修复 |
|---|---|
| 插件市场（dshfind）的 ENTRY 静态检查判定 `dsh.capabilities` 缺失（观察到 `network:ingress` / `network:egress` / `tools:register` 三个触发点却未声明）→ WARN | 补齐声明：`dsh.capabilities = ["network:ingress","network:egress","tools:register"]`，并按触发映射补 `dsh.labels = ["prompt-modification","third-party-model-provider","remote-access"]` |
| 未声明宿主版本兼容区间，兼容性检查无从判定（`DSC-02` 恒为 NA、锚点回落默认运行时） | 新增 `engines.dsh = ">=0.2.2-0 <0.3.0"`（实测已装桌面 runtime 为 0.2.2-rc.5，落在区间内） |

> 复检结论：对官方 `dsh-standards@1.6.8` 跑 entry scope，结果由 `status=pass / hygiene 2 WARN` 变为 `status=pass / hygiene 0 / warn=0 / fail=0`。
>
> 本版已发布：npm 官方源 `dsh-prompt-improver@1.8.1`（`dist-tags.latest = 1.8.1`），安装方式见上文「安装」。

<details>
<summary>更早版本的变更摘要（v1.6.0 – v1.8.0）</summary>

完整表格见 [CHANGELOG.md](CHANGELOG.md)，此处仅列每版主线：

- **v1.8.0** —— 客户端兜底路径的结果不再无条件写回：兜底稿也要过「不劣于原文」门槛（`compareToBaseline`）；三条择优路径的阈值/基线口径收敛到 `evaluator.js` 唯一来源；新增 `selftest-evaluator.mjs`。
- **v1.7.0** —— 草稿读写改走宿主槽位契约（`useInput` / `inputActions.setDraft`），契约缺失时才退 DOM 兜底；写回增加回读校验。
- **v1.6.0** —— 劣化稿不再被当成优化结果（以原文自评为基线）；缓存键纳入真实模型指纹，换模型不命中旧缓存；新增 100s 总预算与外部取消透传。

</details>

## 参与贡献

见 [CONTRIBUTING.md](CONTRIBUTING.md)（开发环境、跑测试、提交规范、发布流程）。

- 遇到安全问题请**不要**开公开 Issue，见 [SECURITY.md](SECURITY.md)。
- 参与即表示同意 [行为准则](CODE_OF_CONDUCT.md)。

## License

MIT
