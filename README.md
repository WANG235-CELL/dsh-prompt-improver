# dsh-prompt-improver

DeepSeek Harness（DSH）对话输入框右下角的「增强提示词」按钮。

把当前草稿交给 LLM 迭代改写，改写结果写回输入框；LLM 不可用时降级到内置的本地规则引擎。

[![dshfind](https://dshfind.com/api/badge/WANG235-CELL/dsh-prompt-improver?lang=zh)](https://dshfind.com/zh/plugins/WANG235-CELL/dsh-prompt-improver)
[![npm](https://img.shields.io/npm/v/dsh-prompt-improver?label=npm)](https://www.npmjs.com/package/dsh-prompt-improver)

安装：

```bash
npm install dsh-prompt-improver
```

装完在 DSH 插件管理里启用，或重启 DSH。也可以直接在 DSH 插件市场搜 `提示词`。

## 用法

1. 在输入框写草稿；
2. 点右下角「增强提示词」；
3. 按钮上方显示评分和改写稿，改写稿写回输入框；
4. 不满意点「撤销」恢复原稿；
5. 右键按钮打开设置：优化模型、上下文条数、自定义模型。

短草稿（不足 200 字）会自动带上最近几条对话作为上下文，让模型知道你在做什么。条数可在设置里调，调到 0 就不采集。

## 行为说明

- **只写更好的稿子。** 改写稿会和原文比分（结构、冗余、清晰度、格式、长度五个维度），明显更差就保留原文并提示，不往输入框里写坏东西。
- **写回走宿主接口。** 草稿读 `useInput(s => s.draft)`、写 `inputActions.setDraft()`，宿主负责合并历史、落光标、切段落；宿主接口不可用时才退回 DOM 方式。
- **超时与取消。** 整条链路 100 秒预算，多轮共用；外部取消信号直接传到模型调用。
- **上下文与草稿会发给模型。** 宿主通道发给当前对话所用的模型；配了自定义端点就发给那个端点。插件本身不记录、不上报。
- **自定义模型的 API Key 明文存在浏览器 localStorage**（键名 `prompt-optimizer.settings.v1`），不上传任何服务器。共用机器请慎用。

## 自定义模型

设置面板 → 自定义模型 → 添加，填 Base URL、API Key、模型 ID。Base URL 填到 `/v1` 这种粒度就行，会自动拼 `/chat/completions`。先点「测试」确认连通再保存。

## 开发

```bash
npm test          # 12 个自测套件（test/selftest-*.mjs，纯 Node，无外部依赖）
npm run verify    # 校验 npm 发布包内容
npm run sync      # 同步 client.js / index.js 里的内联块
```

```
index.js           宿主侧：迭代收敛编排 + LLM 通道
client.js          客户端侧：按钮、设置面板、写回/撤销、locale
optimizer-core.js  本地规则引擎
evaluator.js       五维评分器
llm-engine.js      直连 LLM 引擎（自定义端点）
meta-prompt.js     优化指令模板
chat-context.js    会话尾部抽取
settings-core.js   设置持久化
locale/zh.json     中文文案
test/              自测套件
tools/             sync-inline.mjs（内联同步）、check-pack.mjs（发布校验）
```

宿主只注入单个 client 文件，所以 `optimizer-core.js` / `evaluator.js` / `chat-context.js` / `settings-core.js` 四个模块的源码被内联进 `client.js`，由 `npm run sync` 生成。**改这四个文件后必须跑 `npm run sync`**，否则漂移守卫会失败。

## 文档

- [CHANGELOG.md](CHANGELOG.md) — 变更历史
- [CONTRIBUTING.md](CONTRIBUTING.md) — 开发与提交流程
- [SECURITY.md](SECURITY.md) — 漏洞报告与信任边界

## License

MIT
