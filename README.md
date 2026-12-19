# dsh-prompt-improver

DeepSeek Harness（DSH）对话输入框右下角的「增强提示词」按钮插件。

选中文本框里的草稿，一键交给宿主 LLM 迭代收敛优化；LLM 不可用时自动降级为内置本地规则引擎，永远不会白屏。

> Prompt enhancer button for the DSH composer: iterative LLM optimization with a local rule-engine fallback.

## 功能

- **一键增强**：composer 输入框右下角按钮，对当前草稿做多轮「优化 → 评分 → 收敛」迭代（阈值默认 0.85，最多 2 轮）
- **双通道**：优先走宿主 LLM（跟随当前模型 / 指定宿主模型 / 自定义 OpenAI 兼容端点）；宿主不可用时自动降级本地规则引擎并提示
- **上下文采集**：短草稿自动附带最近 N 条对话（取自宿主 Chat 契约的会话节点，800 字/条、3000 字总预算截断，条数可在设置里调）
- **本地规则引擎**：弱动词替换、冗余词清理、句长拆分、结构化骨架，离线可用
- **评分面板**：结构 / 冗余 / 清晰度 / 格式 / 长度五维评分，劣化轮自动回退历史最优
- **撤销**：一键恢复原稿（程序化写入识别，不误伤宿主状态）
- **设置面板**：右键按钮打开——模型选择、上下文条数、自定义模型（Base URL / API Key / 模型 ID，可测连通性）
- **locale service 接入**：文案经宿主 locale service 注册，语言切换自动跟随

## 安装

### 方式一：DSH 插件市场（推荐）

DSH 内打开插件市场，搜索 `composer optimizer` 或 `提示词`，一键安装。

### 方式二：npm

```bash
npm install dsh-prompt-improver
```

然后在 DSH 插件管理中启用（或重启 DSH 自动加载）。

### 方式三：从源码

```bash
git clone https://github.com/WANG235-CELL/dsh-prompt-improver.git
cd dsh-prompt-improver
npm install   # 无运行时依赖，仅可选
npm test      # 10 个自测套件（含 83 例边界自测）
```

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
npm test          # 回归：core / llm / route / templates / context / variants / settings / edge / drift / perf（10 套件）
npm run verify    # 发布内容校验（npm pack 白名单 15 个文件）
```

结构：

```
index.js          Host 侧：迭代收敛编排 + LLM 通道（宿主/自定义）
client.js         Client 侧：UI 按钮、设置面板、写回/撤销、locale
optimizer-core.js 本地规则引擎
evaluator.js      五维评分器
llm-engine.js     直连 LLM 引擎（自定义端点用）
meta-prompt.js    优化指令模板（提示词工程规则，供迭代收敛使用）
chat-context.js   会话尾部窗口抽取（宿主 Chat 契约 → 上下文，纯函数）
settings-core.js  设置持久化（宿主端）
locale/zh.json    中文文案（与 client.js 内置词典同步）
```

## License

MIT
