# Changelog

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。

## [Unreleased]

### Added

- 仓库补齐协作文件：`CONTRIBUTING.md`、`CHANGELOG.md`、`SECURITY.md`、`.editorconfig`、`.npmrc`。
- CI 增加内联同步校验（`node tools/sync-inline.mjs --check`）。
- 发布守卫（`tools/check-pack.mjs`）补上禁止项，防止协作文件和 `test/`、`tools/` 混进 npm 包。

### Changed

- README 精简：删掉市场收录机制的说明，变更历史移到本文件。
- CI 的 `actions/checkout` / `actions/setup-node` 升到 v5（改用 Node 24 运行时，消除 Node 20 弃用警告）。

## [1.8.1] - 2026-12-24

### Fixed

- 补齐 `dsh.capabilities`（`network:ingress`、`network:egress`、`tools:register`）与 `dsh.labels`（`prompt-modification`、`third-party-model-provider`、`remote-access`）。此前声明缺失，市场静态检查给出 WARN。
- 新增 `engines.dsh = ">=0.2.2-0 <0.3.0"`，此前没有声明宿主版本区间，兼容性检查无从判定。

复检：对官方 `dsh-standards@1.6.8` 跑 entry scope，由 `status=pass / hygiene 2 WARN` 变为 `status=pass / hygiene 0 / warn=0 / fail=0`。

## [1.8.0] - 2026-12-22

### Fixed

- 客户端兜底路径无条件写回：宿主通道一失败，本地规则产出的劣化稿直接覆盖用户输入框。改为兜底也过「不劣于原文」门槛，劣于原文就保留原稿并提示。
- 三条择优路径各写一份阈值/基线逻辑。收敛到 `evaluator.js` 的 `compareToBaseline()` + `SCORE_TOLERANCE`，漂移守卫（`selftest-drift.mjs` D6）禁止各路径自写阈值。
- 兜底沿用宿主通道的「没有更好版本」文案，语义错位。拆成「本地规则没有改动你的草稿」和「本地规则未产出更好的版本，已保留原文」两条。

### Added

- `selftest-evaluator.mjs`（第 12 套件）。

### Notes

- LLM 通道遵循生产 meta-prompt（禁止【角色】等标签分节），本地兜底引擎保留结构骨架补全规则（会追加【角色】/【背景】等占位节）。两者由同一把评分尺子裁决，产出风格不同 —— LLM 可用时以 LLM 通道为准。
- 真机冒烟（DSH web 实例 + Playwright 驱动真实 composer）：宿主通道返回 200（`score 0.5378`、`improved: true`、`source: llm`），优化稿经宿主契约写回输入框，撤销能还原原文；断开宿主通道后，中等质量草稿保留原文并提示，好稿提示「本地规则没有改动你的草稿」，差稿由兜底骨架正常写回。

## [1.7.0] - 2026-12-21

### Changed

- 草稿读写从 DOM 抓取（`querySelector('[contenteditable]')` + `execCommand`）改为宿主槽位契约：`useInput(s => s.draft)` 读、`inputActions.setDraft(text)` 写，宿主负责历史合并、光标落点与段落切分；契约缺失时才退 DOM 兜底。
- 契约端口与 DOM 兜底统一成同一组 `key / read / write` 接口，调用方不感知走的哪条路。

### Fixed

- 写回只信宿主受理（`execCommand` 返回 true 就当成功）。改为契约写入回读校验，宿主把新草稿投影出来才算成功。
- 契约模式下没有 DOM `input` 事件，撤销通道感知不到用户改动。改为草稿投影变化即视为用户动笔。

## [1.6.0] - 2026-12-20

### Fixed

- 劣化稿被当成优化结果（`bestScore` 从 0 起算，LLM 稿只要 > 0 分就被采纳）。改为以原文自评为基线，只采纳不劣于原文的候选。
- 缓存键不含实际模型（`follow` 模式指纹恒为 `host:||`），换模型仍命中旧缓存。改为解析真实 provider/model 纳入缓存键。
- 无整体时间预算、外部取消传不进模型调用。新增 100 秒总预算（多轮共享），取消信号与超时合并后交给 `prepareCall`；工具超时 60 秒 → 110 秒。

### Added

- `selftest-host-engine.mjs`（第 11 套件）：覆盖宿主 `apply()`、工具契约、HTTP 路由错误分支。
- `npm run release`（校验 + 发布一条命令）。

## [1.5.0] - 2026-12-19

### Changed

- 上下文采集改用宿主 Chat 契约（槽位标准 props 的 `useChat` → `s.nodes`），不再遍历宿主聊天 DOM。
- 草稿不足 200 字时采集最近若干条对话随请求发送；长草稿自带场景信息，跳过采集。

### Fixed

- 客户端注册 id 与包名对齐为 `dsh-prompt-improver`。宿主按包名匹配客户端图行，id 不一致时整个客户端 bundle 不加载，按钮完全不出现。

## [0.0.0-stage] - 2026-12-18

### Added

- 初始版本：宿主侧迭代收敛优化 + 客户端按钮、设置面板、写回撤销、本地规则引擎兜底。

[Unreleased]: https://github.com/WANG235-CELL/dsh-prompt-improver/compare/v1.8.1...HEAD
[1.8.1]: https://github.com/WANG235-CELL/dsh-prompt-improver/compare/v1.8.0...v1.8.1
[1.8.0]: https://github.com/WANG235-CELL/dsh-prompt-improver/compare/v1.7.0...v1.8.0
[1.7.0]: https://github.com/WANG235-CELL/dsh-prompt-improver/compare/v1.6.0...v1.7.0
[1.6.0]: https://github.com/WANG235-CELL/dsh-prompt-improver/compare/v1.5.0...v1.6.0
[1.5.0]: https://github.com/WANG235-CELL/dsh-prompt-improver/compare/0.0.0-stage...v1.5.0
[0.0.0-stage]: https://github.com/WANG235-CELL/dsh-prompt-improver/releases/tag/0.0.0-stage
