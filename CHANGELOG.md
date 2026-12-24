# Changelog

本文件记录 `dsh-prompt-improver` 的所有重要变更。

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [Unreleased]

### Added

- 仓库治理文件：`CONTRIBUTING.md`、`CHANGELOG.md`、`CODE_OF_CONDUCT.md`、`SECURITY.md`、`.editorconfig`、`.npmrc`。
- CI 增加 `npm run sync` 一致性检查（内联块与外部源文件是否同步）。
- `tools/check-pack.mjs` 的发布守卫补上仓库治理文件与 `test/`、`docs/`、`.github/` 的禁止项，防止协作文件混进 npm 分发包。

### Changed

- README 的版本变更表迁移到本文件；README 只保留当前版本的快速说明与历史索引。
- CI 的 `actions/checkout` / `actions/setup-node` 从 v4 升到 v5（改用 Node 24 运行时，消除 GitHub 的 Node 20 弃用警告）。

### Verified

- CI（Ubuntu/Windows × Node 20/22）两轮全绿：治理文件提交 `59cae49`（运行 51575061002）、action 升级提交 `446ac0e`（运行 51582137906），后者确认弃用警告已消失。

## [1.8.1] - 2026-12-24

### Fixed

- 插件市场（dshfind）的 ENTRY 静态检查判定 `dsh.capabilities` 缺失（观察到 `network:ingress` / `network:egress` / `tools:register` 三个触发点却未声明）→ WARN。补齐声明：`dsh.capabilities = ["network:ingress","network:egress","tools:register"]`，并按触发映射补 `dsh.labels = ["prompt-modification","third-party-model-provider","remote-access"]`。
- 未声明宿主版本兼容区间，兼容性检查无从判定（`DSC-02` 恒为 NA、锚点回落默认运行时）。新增 `engines.dsh = ">=0.2.2-0 <0.3.0"`（实测已装桌面 runtime 为 0.2.2-rc.5，落在区间内）。

复检结论：对官方 `dsh-standards@1.6.8` 跑 entry scope，结果由 `status=pass / hygiene 2 WARN` 变为 `status=pass / hygiene 0 / warn=0 / fail=0`。

### Notes

- 已发布：npm 官方源 `dsh-prompt-improver@1.8.1`（`dist-tags.latest = 1.8.1`）。

## [1.8.0] - 2026-12-22

### Fixed

- 客户端兜底路径的结果**无条件写回**：`shouldWriteBack(optimized, draft, usedFallback)` 首行 `if (usedFallback) return true;` —— 宿主通道一失败，本地规则产出的劣化稿直接覆盖用户输入框（实测中等质量草稿 Δ分 −0.099）。改为兜底也过「不劣于原文」门槛：`decideFallback()` 用 `PO_EVALUATOR.compareToBaseline` 裁决，明显劣于原文就保留原稿、如实提示（含第一条改进建议），绝不写回劣化稿。
- 三条择优路径各写一份阈值/基线逻辑，口径迟早漂移。收敛到 `evaluator.js` 的 `compareToBaseline(candidate, original, tolerance)` + `SCORE_TOLERANCE`；宿主迭代引擎、直连 LLM 引擎、客户端兜底全部调用它，`selftest-drift.mjs` D6 守卫（禁止各自写死阈值）。
- 兜底沿用宿主通道的「没有更好版本」文案，语义错位。区分「本地规则没有改动你的草稿」与「本地规则未产出更好的版本，已保留原文」两条文案（DICT ↔ `locale/zh.json` 一致性守卫覆盖）。

### Added

- `selftest-evaluator.mjs`（第 12 套件，11 条用例）：基线自洽、容差内打平、明显劣化拒绝、自定义/非法容差。

### Notes

- 风格差异说明：LLM 通道遵循生产 meta-prompt（**禁止**注入【角色】等标签分节），本地兜底引擎保留结构骨架补全规则（会追加【角色】/【背景】等占位节）。两者由同一把评分尺子裁决，但产出风格不同 —— LLM 可用时以 LLM 通道为准。
- 真机冒烟（2026-12-22，DSH web 实例 + Playwright 驱动真实 composer）：宿主通道 `POST /prompt-optimizer/enhance` 返回 200（`score 0.5378`、`improved: true`、`source: llm`），优化稿经宿主契约写回输入框，撤销能还原原文；断开宿主通道后，中等质量草稿保留原文并提示「本地规则未产出更好的版本，已保留原文」，好稿提示「本地规则没有改动你的草稿」，差稿由兜底骨架（评分 60）正常写回。

## [1.7.0] - 2026-12-21

### Changed

- 草稿读写靠 DOM 抓取（`querySelector('[contenteditable]')` + `execCommand`），编辑器状态还原时会静默丢失写回。改为走宿主槽位契约：`useInput(s => s.draft)` 读、`inputActions.setDraft(text)` 写，宿主负责历史合并、光标落点与段落切分；契约缺失时才退 DOM 兜底。
- 契约端口与 DOM 兜底两套读写逻辑分叉。统一成同一组 `key / read / write` 端口，调用方不感知走的是哪条路；`pickButtonVariant()` 按可用 hook 选组件形态。

### Fixed

- 写回只信宿主受理（`execCommand` 返回 true 就当成功）。改为契约写入回读校验：宿主把新草稿投影出来才算成功，超时/异常一律如实返回 false 并提示「写入失败」。
- 契约模式下没有 DOM `input` 事件，撤销通道无法感知用户改动。改为草稿投影变化即视为用户动笔，`shouldResetOptimizedPhase()` 关闭撤销通道（与 DOM 模式 input 事件等价）。

## [1.6.0] - 2026-12-20

### Fixed

- 劣化稿被当成优化结果（`bestScore` 从 0 起算，LLM 稿只要 > 0 分就被采纳）。改为以原文自评为基线，`selectBestText()` 只采纳不劣于原文的候选；客户端判定「没有更好版本」时不写回并如实提示。
- 缓存键不含实际模型（`selection=null` / `follow` 时指纹恒为 `host:||`）。`modelFingerprint()` 解析真实 provider/model 纳入缓存键，换模型不再命中旧缓存。
- 无整体时间预算、外部取消传不进模型调用。新增 100s 总预算多轮共享（`TOTAL_TIMEOUT_MS`），`combineSignals()` 把外部取消与超时合并后交给 `prepareCall`；工具超时 60s → 110s，与客户端 120s 对齐。

### Added

- `selftest-host-engine.mjs`（第 11 套件）：覆盖宿主 `apply()`、工具契约、HTTP 路由错误分支，并补客户端决策函数与 DICT ↔ `locale/zh.json` 一致性用例。

### Added (tooling)

- `npm run release`（校验 + 发布一条命令）。

## [1.5.0] - 2026-12-19

### Changed

- 上下文采集改用宿主 Chat 契约（槽位标准 props 的 `useChat` → `s.nodes`，稳定节点结果集），点击时读 `values()` 取当前会话节点；不再遍历宿主聊天 DOM。
- 局部窗口上下文（Layer-2）：草稿 < 200 字时采集最近 ≤ 若干条（上限 1000 字）对话消息随请求发送；host 仅首轮拼接 prompt 辅助场景推断；长草稿自带场景信息，跳过采集；采集失败静默降级为无上下文。

### Fixed

- 客户端注册 id 与包名对齐为 `dsh-prompt-improver`（宿主按包名匹配客户端图行，id 不一致时客户端 bundle 整体不加载，按钮整个不出现）。

## [0.0.0-stage] - 2026-12-18

### Added

- 初始版本：从内部工作区拆出独立仓库。宿主侧迭代收敛优化 + 客户端按钮 / 设置面板 / 写回撤销 / 本地规则引擎兜底。

[Unreleased]: https://github.com/WANG235-CELL/dsh-prompt-improver/compare/v1.8.1...HEAD
[1.8.1]: https://github.com/WANG235-CELL/dsh-prompt-improver/compare/v1.8.0...v1.8.1
[1.8.0]: https://github.com/WANG235-CELL/dsh-prompt-improver/compare/v1.7.0...v1.8.0
[1.7.0]: https://github.com/WANG235-CELL/dsh-prompt-improver/compare/v1.6.0...v1.7.0
[1.6.0]: https://github.com/WANG235-CELL/dsh-prompt-improver/compare/v1.5.0...v1.6.0
[1.5.0]: https://github.com/WANG235-CELL/dsh-prompt-improver/compare/0.0.0-stage...v1.5.0
[0.0.0-stage]: https://github.com/WANG235-CELL/dsh-prompt-improver/releases/tag/0.0.0-stage
