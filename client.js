/**
 * 提示词增强器 · Client 半区（composer 右下角「增强提示词」按钮）。
 *
 * Client + Host 半边配对：
 * - 入口：conversation.input.right 槽位（提交按钮左侧工具行），28×28 圆形双态按钮。
 * - 草稿通道（v1.7.0）：优先走宿主契约 —— 读 useInput(s => s.draft)、
 *   写 inputActions.setDraft(text)（宿主负责历史合并、光标落点、段落切分，
 *   不会被编辑器状态还原）；契约不可用时才退到 DOM 兜底路径。
 * - 兜底口径（v1.8.0）：本地规则引擎的结果也要过「不劣于原文」这道门槛
 *   （decideFallback → PO_EVALUATOR.compareToBaseline），与宿主迭代引擎、
 *   直连 LLM 引擎同一把尺子；劣于原文就保留原稿并如实告知，绝不写回劣化稿。
 * - 交互：
 *   · 空闲态 ✦（tooltip「增强提示词」）→ 点击：读草稿 → LLM 优化（模型跟随对话框选择）
 *     → 备份原文 → 原地替换 → 按钮切 ↺（tooltip「撤销优化，恢复原稿」）+ 显示评分。
 *   · 已优化态 ↺ → 点击：写回原文 → 回 ✦，备份丢弃（一次性，Q1=a）。
 *   · 用户在优化稿上动笔（契约草稿变化 / DOM input 事件）→ 撤销通道自动关闭、
 *     备份丢弃、回 ✦（Q2=b），恢复只靠宿主原生 Ctrl+Z。
 *   · 空草稿点击 → 按钮旁 2s 浮层轻提示「先写点内容」。
 *   · 写入失败（宿主编辑器冻结 / DOM 被还原）→ 浮层「写入失败」，按钮保持 ✦，可重试。
 * - LLM 增强通道：
 *   · 按钮 onClick：fetch 同源 /prompt-optimizer/enhance → 宿主 webServer 路由 →
 *     ctx.llm.prepareCall + call.stream（模型自动跟随对话框当前选择、凭据用宿主配置，
 *     浏览器端零 key、零 CORS）；失败回退本地规则（Q3=不降级）。
 *   · Agent 工具 prompt-optimizer.enhance（index.js 注册在宿主 agent 工具表，
 *     走 ctx.llm.stream + 迭代收敛），Agent 对话中可直接调用，独立于本按钮。
 * - 尾部窗口上下文（v1.2.0，Layer-2 ①）：草稿 <200 字时采集最近 ≤4 条/≤3000 字
 *   对话消息随请求发送，host 仅首轮拼入 prompt 辅助场景推断；长草稿自带场景信息，
 *   跳过采集（成本豁免）。采集失败静默降级为无上下文。
 *   数据来源为宿主 Chat 契约：槽位标准 props 的 useChat → s.nodes（稳定节点仓库），
 *   点击时读 values() 取当下最新节点；不再遍历宿主聊天 DOM。
 * - 引擎：optimizer-core.js（Node 自测单一事实来源）同源内联。
 * - 视觉：作用域 class + 组件内注入 <style>；颜色只用 var(--dsw-alias-*, fallback)；
 *   尺寸/圆角/stroke 已按宿主 asar 源码校准。
 * - v1.4.0 合规修复：
 *   · 设置面板 portal 到 document.body（slot purpose 要求 fixed overlays 走 portal；
 *     react-dom 不可用时降级为 composer 内绝对定位）。
 *   · UI 文案经宿主 Client locale service（namespace=prompt-optimizer，
 *     词典与 locale/zh.json 同步；查不到 key 时退回内置中文）。
 *   · 主题 token 收敛到线上 14 个 --dsw-alias-*（fallback 仅在 var() 内）。
 */
if (typeof window !== 'undefined' && window.__ModuleLoader__) {
  window.__ModuleLoader__.load({
    // 注册 id 必须等于 package.json 的 name：宿主按「包名」匹配客户端图行，
    // 对不上时整个客户端 bundle 不会加载（按钮也不出现）。
    id: 'dsh-prompt-improver',
    factory(require) {
      return registerPromptOptimizer(require);
    },
  });
}

/** 注册体（纯函数：入参 require，返回模块对象 {inject, apply}；Node/浏览器双侧可测）。 */
function registerPromptOptimizer(require) {
  const React = require('react');
  const { useState, useRef, useEffect } = React;
  const h = React.createElement;

  // Portal 能力：conversation.input.right 的 slot purpose 要求
  // 「fixed overlays must portal to the document body because the docked composer contains them」。
  // browser module table 若不提供 react-dom，则优雅降级为 composer 内绝对定位（不抛错、不白屏）。
  let ReactDOM = null;
  try {
    const mod = require('react-dom');
    ReactDOM = mod && typeof mod.createPortal === 'function'
      ? mod
      : (mod && mod.default && typeof mod.default.createPortal === 'function' ? mod.default : null);
  } catch (e) {
    ReactDOM = null;
  }

  const VERSION = 'v1.8.0';

  // ================================================================
  // PO_SETTINGS —— 与 settings-core.js 同源的纯函数副本（内联）。
  // 修改时须双文件同步：selftest-settings.mjs 对两份实现跑同一组用例并比对结果。
  // ================================================================
  // >>> INLINE:settings-core.js BEGIN（由 tools/sync-inline.mjs 生成，请勿手改） >>>
  const PO_SETTINGS = (() => {
    /**
     * 提示词增强器 · 设置纯逻辑（Node 自测单一事实来源）。
     *
     * client.js 内联同源副本（SETTINGS_CORE_INLINE_BEGIN/END 标记之间），
     * selftest-settings.mjs 对两份实现跑同一组用例并比对结果，保证行为一致。
     *
     * 纯函数 + 注入 storage：浏览器侧传 window.localStorage，Node 侧传内存 stub。
     */

    /** localStorage 键（设置） */
    const SETTINGS_KEY = 'prompt-optimizer.settings.v1';
    /** localStorage 键（首次右键提示已读标记） */
    const HINT_KEY = 'prompt-optimizer.hint.v1';

    const MIN_CTX_MESSAGES = 0;
    const MAX_CTX_MESSAGES = 10;
    const DEFAULT_CTX_MESSAGES = 4;
    const MAX_CUSTOM_MODELS = 20;

    /** 空串 = 跟随对话框当前模型 */
    const MODEL_FOLLOW = '';
    const HOST_MODEL_PREFIX = 'host:';
    const CUSTOM_MODEL_PREFIX = 'custom:';

    const DEFAULT_SETTINGS = Object.freeze({
      model: MODEL_FOLLOW,
      ctxMessages: DEFAULT_CTX_MESSAGES,
      customModels: [],
    });

    /** 钳位取整；非法值回 fallback。 */
    function clampInt(value, min, max, fallback) {
      const n = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
      if (!Number.isFinite(n)) return fallback;
      return Math.max(min, Math.min(max, Math.trunc(n)));
    }

    /** 上下文条数归一化：0–10 整数，非法值回 4。 */
    function normalizeCtxMessages(value) {
      return clampInt(value, MIN_CTX_MESSAGES, MAX_CTX_MESSAGES, DEFAULT_CTX_MESSAGES);
    }

    /**
     * Base URL 归一化：补 https、去尾斜杠、拆出 base 与是否为完整 endpoint。
     * @returns {{ok:boolean,error:string,url:string,base:string,isEndpoint:boolean}}
     */
    function normalizeBaseUrl(raw) {
      const s = String(raw ?? '').trim();
      if (!s) return { ok: false, error: 'Base URL 不能为空', url: '', base: '', isEndpoint: false };
      const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s) ? s : `https://${s}`;
      let parsed;
      try {
        parsed = new URL(withScheme);
      } catch {
        return { ok: false, error: 'Base URL 格式不合法', url: '', base: '', isEndpoint: false };
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return { ok: false, error: 'Base URL 只支持 http/https', url: '', base: '', isEndpoint: false };
      }
      const url = parsed.toString().replace(/\/+$/, '');
      const isEndpoint = /\/chat\/completions$/.test(url);
      const base = isEndpoint ? url.replace(/\/chat\/completions$/, '') : url;
      return { ok: true, error: '', url, base, isEndpoint };
    }

    /**
     * 自定义模型条目归一化。缺 baseUrl / 模型 ID → 不合法（阻止保存）。
     * @returns {{ok:boolean,error:string,value:{id,name,baseUrl,apiKey,model}|null}}
     */
    function normalizeCustomModel(input, { id } = {}) {
      const src = input && typeof input === 'object' ? input : {};
      const name = String(src.name ?? '').trim();
      const model = String(src.model ?? '').trim();
      const apiKey = String(src.apiKey ?? '').trim();
      const base = normalizeBaseUrl(src.baseUrl);
      if (!base.ok) return { ok: false, error: base.error, value: null };
      if (!model) return { ok: false, error: '模型 ID 不能为空', value: null };
      return {
        ok: true,
        error: '',
        value: {
          id: String(id || src.id || ''),
          name: name || model,
          baseUrl: base.base,
          apiKey,
          model,
        },
      };
    }

    /** 自定义模型列表归一化：丢弃非法项、去重、按上限截断。 */
    function normalizeCustomModels(list) {
      if (!Array.isArray(list)) return [];
      const out = [];
      const seen = new Set();
      for (const raw of list) {
        const r = normalizeCustomModel(raw, { id: raw && raw.id });
        if (!r.ok || !r.value) continue;
        if (!r.value.id || seen.has(r.value.id)) continue;
        seen.add(r.value.id);
        out.push(r.value);
        if (out.length >= MAX_CUSTOM_MODELS) break;
      }
      return out;
    }

    /** 整体设置归一化：未知字段丢弃，model 只接受 host:/custom: 前缀。 */
    function normalizeSettings(raw) {
      const src = raw && typeof raw === 'object' ? raw : {};
      const customModels = normalizeCustomModels(src.customModels);
      const model = String(src.model ?? '').trim();
      const validModel =
        model && (model.startsWith(HOST_MODEL_PREFIX) || model.startsWith(CUSTOM_MODEL_PREFIX)) ? model : MODEL_FOLLOW;
      return {
        model: validModel,
        ctxMessages: normalizeCtxMessages(src.ctxMessages),
        customModels,
      };
    }

    /** 读设置：storage 不可用 / JSON 损坏 → 回默认值（静默）。 */
    function readSettings(storage) {
      const fallback = { model: MODEL_FOLLOW, ctxMessages: DEFAULT_CTX_MESSAGES, customModels: [] };
      try {
        const raw = storage && storage.getItem ? storage.getItem(SETTINGS_KEY) : null;
        if (!raw) return fallback;
        return normalizeSettings(JSON.parse(raw));
      } catch {
        return fallback;
      }
    }

    /** 写设置：storage 不可用 → 返回 {ok:false}，不抛异常。 */
    function writeSettings(storage, settings) {
      const value = normalizeSettings(settings);
      try {
        if (!storage || !storage.setItem) return { ok: false, settings: value, error: '浏览器存储不可用，设置未保存' };
        storage.setItem(SETTINGS_KEY, JSON.stringify(value));
        return { ok: true, settings: value, error: '' };
      } catch {
        return { ok: false, settings: value, error: '设置保存失败（浏览器存储不可用）' };
      }
    }

    /** 宿主模型 id：`host:<provider>::<model>` */
    function hostModelId(provider, model) {
      return `${HOST_MODEL_PREFIX}${String(provider ?? '').trim()}::${String(model ?? '').trim()}`;
    }

    /** 解析宿主模型 id → {provider, model}；格式不符回 null。 */
    function parseHostModelId(id) {
      const s = String(id ?? '');
      if (!s.startsWith(HOST_MODEL_PREFIX)) return null;
      const rest = s.slice(HOST_MODEL_PREFIX.length);
      const idx = rest.indexOf('::');
      if (idx <= 0) return null;
      const provider = rest.slice(0, idx);
      const model = rest.slice(idx + 2);
      if (!provider || !model) return null;
      return { provider, model };
    }

    /** 自定义模型 id：`custom:<uuid>` */
    function customModelId(id) {
      return `${CUSTOM_MODEL_PREFIX}${String(id ?? '').trim()}`;
    }

    /** 生成自定义模型 id（uuid 优先，回退时间戳随机串）。 */
    function makeCustomId() {
      const c = globalThis.crypto;
      if (c && typeof c.randomUUID === 'function') return c.randomUUID();
      return `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    }

    /** API Key 掩码（只露尾 4 位）。 */
    function maskApiKey(key) {
      const s = String(key ?? '');
      if (!s) return '';
      if (s.length <= 4) return '****';
      return `****${s.slice(-4)}`;
    }

    /** 在自定义模型列表里按 id 查条目。 */
    function findCustomModel(customModels, id) {
      const target = String(id ?? '').replace(/^custom:/, '');
      if (!target) return null;
      const list = Array.isArray(customModels) ? customModels : [];
      return list.find((m) => m && m.id === target) || null;
    }

    /**
     * 解析当前选中的模型 → 调用目标。
     * - follow：跟随对话框（由宿主解析）
     * - host: 宿主已配置模型（清单里查不到 → 回落 follow）
     * - custom: 自定义模型（条目被删 → 回落 follow）
     * @returns {{kind:'follow'|'host'|'custom',provider:string,model:string,custom:object|null}}
     */
    function resolveSelection(settings, { hostModels = [] } = {}) {
      const s = normalizeSettings(settings);
      const id = s.model;
      if (!id) return { kind: 'follow', provider: '', model: '', custom: null };

      if (id.startsWith(HOST_MODEL_PREFIX)) {
        const parsed = parseHostModelId(id);
        if (!parsed) return { kind: 'follow', provider: '', model: '', custom: null };
        const known = Array.isArray(hostModels) ? hostModels : [];
        if (known.length && !known.some((m) => m && m.id === id)) {
          return { kind: 'follow', provider: '', model: '', custom: null };
        }
        return { kind: 'host', provider: parsed.provider, model: parsed.model, custom: null };
      }

      if (id.startsWith(CUSTOM_MODEL_PREFIX)) {
        const entry = findCustomModel(s.customModels, id);
        if (!entry) return { kind: 'follow', provider: '', model: '', custom: null };
        return { kind: 'custom', provider: '', model: entry.model, custom: entry };
      }

      return { kind: 'follow', provider: '', model: '', custom: null };
    }
    return { SETTINGS_KEY, HINT_KEY, MIN_CTX_MESSAGES, MAX_CTX_MESSAGES, DEFAULT_CTX_MESSAGES, MAX_CUSTOM_MODELS, MODEL_FOLLOW, HOST_MODEL_PREFIX, CUSTOM_MODEL_PREFIX, DEFAULT_SETTINGS, clampInt, normalizeCtxMessages, normalizeBaseUrl, normalizeCustomModel, normalizeCustomModels, normalizeSettings, readSettings, writeSettings, hostModelId, parseHostModelId, customModelId, makeCustomId, maskApiKey, findCustomModel, resolveSelection };
  })();
  // <<< INLINE:settings-core.js END <<<

  // ================================================================
  // 本地存储句柄（不可用时静默退回内存态）
  // ================================================================
  let PO_STORAGE = undefined; // undefined=未探测，null=不可用
  function getStorage() {
    if (PO_STORAGE !== undefined) return PO_STORAGE;
    try {
      const ls = globalThis.localStorage;
      if (!ls) { PO_STORAGE = null; return null; }
      const probe = '__po_probe__';
      ls.setItem(probe, '1');
      ls.removeItem(probe);
      PO_STORAGE = ls;
    } catch {
      PO_STORAGE = null;
    }
    return PO_STORAGE;
  }

  // ================================================================
  // 设置状态（模块级单例 + 订阅）与宿主模型缓存
  // ================================================================
  const settingsBus = {
    value: null,
    listeners: new Set(),
    /** 读一次并缓存（归一化后）。 */
    load() {
      if (!this.value) this.value = PO_SETTINGS.readSettings(getStorage());
      return this.value;
    },
    /** 写入并广播（写入失败仍返回归一化值，error 非空）。 */
    set(next) {
      const res = PO_SETTINGS.writeSettings(getStorage(), next);
      this.value = res.settings;
      this.listeners.forEach((fn) => fn(this.value, res));
      return res;
    },
    subscribe(fn) {
      this.listeners.add(fn);
      return () => { this.listeners.delete(fn); };
    },
  };

  /** 宿主模型清单缓存（面板打开时拉一次；失败为空数组，不影响主流程）。 */
  const hostModelsCache = { list: [], loaded: false, pending: null };
  function loadHostModels() {
    if (hostModelsCache.loaded) return Promise.resolve(hostModelsCache.list);
    if (!hostModelsCache.pending) {
      hostModelsCache.pending = fetchHostModels()
        .then((list) => {
          hostModelsCache.list = Array.isArray(list) ? list : [];
          hostModelsCache.loaded = true;
          hostModelsCache.pending = null;
          return hostModelsCache.list;
        })
        .catch(() => {
          hostModelsCache.loaded = true;
          hostModelsCache.pending = null;
          return [];
        });
    }
    return hostModelsCache.pending;
  }

  /** 首次使用提示（右键入口）：看过就不再打扰。 */
  function readHintSeen() {
    try {
      const ls = getStorage();
      return !!(ls && ls.getItem && ls.getItem(PO_SETTINGS.HINT_KEY));
    } catch {
      return true;
    }
  }
  function markHintSeen() {
    try {
      const ls = getStorage();
      if (ls && ls.setItem) ls.setItem(PO_SETTINGS.HINT_KEY, '1');
    } catch {
      /* 提示状态不影响主流程 */
    }
  }

  // >>> INLINE:optimizer-core.js BEGIN（由 tools/sync-inline.mjs 生成，请勿手改） >>>
  const PO_ENGINE = (() => {
    /**
     * 提示词优化器 · 纯函数引擎（V1 本地规则）。
     *
     * 设计约束：
     * - 零依赖、纯函数，Node 与浏览器同用（selftest 走 Node import）。
     * - 只做"安全改写"：结构骨架补全、虚词删除、长段拆分、模糊量词标注。
     *   语义级改写（猜内容）留给 V2 LLM 引擎，本文件不越权。
     * - optimize(text, options?) → { optimized, changes }，changes 供 UI diff 与日志。
     */

    /** V1 虚词表（保守：只删不替换；长短语先删避免残留；删到空壳由 length>=4 保底）。 */
    const FILLER_WORDS = ['差不多吧', '差不多', '基本上', '大概', '可能', '或许', '尽量', '吧', '呢', '哈'];

    /** 模糊量词：标注不改写（R3 advisory），提示用户补数字。 */
    const FUZZY_WORDS = ['一些', '几个', '很多', '大量', '适当', '合理'];

    /** 五要素骨架：缺哪节插哪节，只给引导句占位，不猜内容。
     *  文案为「如需…请在此补充」引导句 + ____ 填写位，读起来是可选的补全提示而非半成品模板。 */
    const SKELETON_SECTIONS = [
      { key: 'role',  probe: /(你(是|是一位|作为一个?))/u, section: '【角色】如需指定 AI 的角色，请在此补充：____（例：资深前端工程师 / 资深 DBA）' },
      { key: 'task',  probe: /(任务|目标|需求|要求|帮我|请)/u, section: null }, // task 几乎必中，缺失罕见
      { key: 'ctx',   probe: /(背景|上下文|目前|现有|前提)/u, section: '【背景】如需说明当前情况，请在此补充：____（例：输入条件、已有约束、现状）' },
      { key: 'cons',  probe: /(约束|限制|必须|不能|不得|禁止|不超过|符合)/u, section: '【约束】如有硬性限制，请在此补充：____（例：技术栈、兼容性、字数、合规）' },
      { key: 'out',   probe: /(输出|格式|返回|给出|生成|写成|列为|以(表格|列表|代码))/u, section: '【输出】如需指定输出形式，请在此补充：____（例：分步骤 / 表格 / 代码 / Markdown）' },
    ];

    const MAX_PARAGRAPH_CHARS = 200;

    function trimSpace(s) {
      return s.replace(/\s+$/u, '');
    }

    /** 删除虚词（保守：每次替换后保留长度≥4 字，避免删到只剩空壳）。 */
    function removeFillers(text) {
      let out = text;
      const words = [];
      for (const word of FILLER_WORDS) {
        const esc = word.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
        const re = new RegExp(esc, 'g');
        let m;
        while ((m = re.exec(out)) !== null) {
          const after = out.slice(0, m.index) + out.slice(m.index + word.length);
          if (after.length >= 4) {
            words.push(word);
            out = after;
            re.lastIndex = 0;
          } else {
            break;
          }
        }
      }
      return { text: out, count: words.length, words };
    }

    /** 长段拆分：仅对多句段落生效（>200 字且句子数≥3）；单段/单句不动。 */
    function splitLongParagraphs(text) {
      let count = 0;
      const out = text
        .split(/\n{2,}/u)
        .map((para) => {
          const trimmed = para.replace(/\n{3,}/gu, '\n\n');
          if (trimmed.length <= MAX_PARAGRAPH_CHARS) return trimmed;
          const sentences = trimmed.split(/(?<=[。；！？])/u).filter((s) => s.length);
          if (sentences.length < 3) return trimmed; // 句子太少，拆分无意义
          const groupSize = Math.ceil(sentences.length / 3);
          const groups = [];
          for (let i = 0; i < sentences.length; i += groupSize) {
            groups.push(sentences.slice(i, i + groupSize).join(''));
          }
          count += 1;
          return groups.join('\n\n');
        })
        .join('\n\n');
      return { text: out, count };
    }

    /** 结构补全：检查五要素，缺失插骨架到文末（不动原文顺序）。
     *  幂等保障：某节"已存在" = probe 命中，或该节标题标记（【角色】等）已在文中；
     *  两者任一成立即不重复追加，优化两遍结果相同。 */
    function completeStructure(text) {
      const missing = [];
      for (const item of SKELETON_SECTIONS) {
        if (!item.section) continue;
        const marker = item.section.slice(0, item.section.indexOf('】') + 1); // 【角色】等
        const present = item.probe.test(text) || text.includes(marker);
        if (!present) missing.push(item);
      }
      if (!missing.length) return { text, count: 0, added: [] };
      const block = missing.map((item) => item.section).join('\n');
      const joined = text.replace(/\n*$/u, '') + '\n\n' + block;
      return { text: joined, count: missing.length, added: missing.map((item) => item.key) };
    }

    /** 模糊量词标注：只报告，不改写。 */
    function flagFuzzy(text) {
      const found = [];
      for (const word of FUZZY_WORDS) {
        const re = new RegExp(word, 'g');
        const matches = text.match(re);
        if (matches) found.push(word);
      }
      return found;
    }

    /**
     * 主入口。
     * @param {string} text 原始草稿
     * @param {object} [options]
     * @param {boolean} [options.structure=true]  启用结构补全
     * @param {boolean} [options.fillers=true]    启用虚词删除
     * @param {boolean} [options.split=true]      启用长段拆分
     * @param {boolean} [options.advisory=true]   启用模糊量词标注（不改写）
     * @param {boolean} [options.verbs=true]      启用动词强化（R7 改写）
     * @param {boolean} [options.delimiters=true] 启用分隔符归一（R8 改写）
     * @param {boolean} [options.examples=true]   启用示例检测（R9 提示）
     * @param {boolean} [options.format=true]     启用输出格式检测（R10 提示）
     * @param {boolean} [options.length=true]     启用长度 advisory（R11）
     * @param {boolean} [options.dedup=true]      启用重复检测（R12 提示）
     * @param {boolean} [options.numbering=true]  启用列表编号 advisory（R13）
     * @returns {{ optimized: string, changes: Array<{rule:string,before:string,after:string,why:string}> }}
     */
    function optimize(text, options = {}) {
      const source = String(text ?? '').trim();
      if (!source) return { optimized: '', changes: [] };
      const opts = {
        structure: options.structure !== false,
        fillers: options.fillers !== false,
        split: options.split !== false,
        advisory: options.advisory !== false,
        verbs: options.verbs !== false,
        delimiters: options.delimiters !== false,
        examples: options.examples !== false,
        format: options.format !== false,
        length: options.length !== false,
        dedup: options.dedup !== false,
        numbering: options.numbering !== false,
      };
      const changes = [];
      let current = source;

      // R2 虚词
      if (opts.fillers && FILLER_WORDS.some((w) => current.includes(w))) {
        const r = removeFillers(current);
        if (r.count > 0) {
          changes.push({
            rule: 'fillers',
            before: current,
            after: r.text,
            why: `删除 ${r.count} 处虚词：${[...new Set(r.words)].join('、')}`,
          });
          current = r.text;
        }
      }

      // R6 拆段
      if (opts.split) {
        const r = splitLongParagraphs(current);
        if (r.count > 0) {
          changes.push({
            rule: 'split',
            before: current,
            after: r.text,
            why: `拆分 ${r.count} 个超 ${MAX_PARAGRAPH_CHARS} 字段落`,
          });
          current = r.text;
        }
      }

      // R1 结构
      if (opts.structure) {
        const r = completeStructure(current);
        if (r.count > 0) {
          changes.push({
            rule: 'structure',
            before: current,
            after: r.text,
            why: `补全 ${r.count} 节缺失骨架：${r.added.map((k) => SKELETON_SECTIONS.find((s) => s.key === k)?.section?.split('】')[0] + '】').join('、')}`,
          });
          current = r.text;
        }
      }

      // R3 advisory（不改写）
      if (opts.advisory) {
        const fuzzy = flagFuzzy(current);
        if (fuzzy.length) {
          changes.push({
            rule: 'advisory',
            before: current,
            after: current,
            why: `含模糊量词 ${[...new Set(fuzzy)].join('、')}，建议补具体数字`,
          });
        }
      }

      // R7 动词强化（改写）
      if (opts.verbs) {
        const r = strengthenVerbs(current);
        if (r.count > 0) {
          changes.push({
            rule: 'R7',
            before: current,
            after: r.text,
            why: `替换 ${r.count} 处弱动词：${[...new Set(r.replaced)].join('、')}`,
          });
          current = r.text;
        }
      }

      // R8 分隔符归一（改写）
      if (opts.delimiters) {
        const r = normalizeDelimiters(current);
        if (r.count > 0) {
          changes.push({
            rule: 'R8',
            before: current,
            after: r.text,
            why: `插入 ${r.count} 个「### 部分N」分隔标题`,
          });
          current = r.text;
        }
      }

      // R9 示例检测（提示）
      if (opts.examples) {
        const r = checkExamples(current);
        if (r.triggered) {
          changes.push({
            rule: 'R9',
            before: null,
            after: null,
            why: r.why,
          });
        }
      }

      // R10 输出格式检测（提示）
      if (opts.format) {
        const r = checkOutputFormat(current);
        if (r.triggered) {
          changes.push({
            rule: 'R10',
            before: null,
            after: null,
            why: r.why,
          });
        }
      }

      // R11 长度 advisory（提示）
      if (opts.length) {
        const r = checkLength(current);
        if (r.triggered) {
          changes.push({
            rule: 'R11',
            before: null,
            after: null,
            why: r.why,
          });
        }
      }

      // R12 重复检测（提示）
      if (opts.dedup) {
        const r = detectRepetition(current);
        if (r.triggered) {
          changes.push({
            rule: 'R12',
            before: null,
            after: null,
            why: r.why,
          });
        }
      }

      // R13 列表编号 advisory（提示）
      if (opts.numbering) {
        const r = checkListNumbering(current);
        if (r.triggered) {
          changes.push({
            rule: 'R13',
            before: null,
            after: null,
            why: r.why,
          });
        }
      }

      return { optimized: current, changes };
    }

    /** R7 动词强化：弱动词 → 强动词。 */
    const WEAK_VERBS = {
      '看看': '分析',
      '弄一下': '执行',
      '搞一下': '执行',
      '弄': '执行',
      '做下': '执行',
      '处理下': '处理',
      '整理下': '整理',
      '写写': '撰写',
      '搞': '执行',
    };

    /** R7：检测并替换弱动词。幂等：替换后文本不再包含弱动词。 */
    function strengthenVerbs(text) {
      let out = text;
      let count = 0;
      const replaced = [];
      // 长短语先替换，避免短词误伤（如「弄一下」先于「弄」）
      const sorted = Object.keys(WEAK_VERBS).sort((a, b) => b.length - a.length);
      for (const weak of sorted) {
        const strong = WEAK_VERBS[weak];
        const re = new RegExp(weak, 'g');
        let m;
        while ((m = re.exec(out)) !== null) {
          out = out.slice(0, m.index) + strong + out.slice(m.index + weak.length);
          replaced.push(`${weak}→${strong}`);
          count += 1;
          re.lastIndex = 0;
        }
      }
      return { text: out, count, replaced };
    }

    /** R8：≥3 段且无已有分隔符时插入 ### 部分N。 */
    function normalizeDelimiters(text) {
      const paragraphs = text.split('\n\n').filter((p) => p.trim());
      if (paragraphs.length < 3) return { text, count: 0 };
      const hasExisting = /^#{1,6}\s|^---+|\d+\.\s|\-\s/gm;
      if (hasExisting.test(text)) return { text, count: 0 };
      // 插入分隔标题：段落1 前不动，段落2/3/... 前插入
      const out = paragraphs.map((p, i) => {
        return i === 0 ? p : `### 部分${i + 1}\n${p}`;
      });
      return { text: out.join('\n\n'), count: paragraphs.length - 1 };
    }

    /** R9：文本无"示例"类词但含"任务"类词时追加提示。 */
    function checkExamples(text) {
      const hasExample = /示例|例子|e\.g\.|Example|样例/u.test(text);
      const hasTask = /任务|要求|需求/u.test(text);
      if (!hasExample && hasTask) {
        return {
          triggered: true,
          why: '检测到任务/要求描述但缺少示例，建议补充示例（追加「【示例】如需提供示例，请在此补充：____」）',
        };
      }
      return { triggered: false };
    }

    /** R10：无任何输出格式关键词时追加提示。 */
    function checkOutputFormat(text) {
      const hasFormat = /输出|格式|JSON|表格|代码块|分步骤|Markdown/iu.test(text);
      if (!hasFormat) {
        return {
          triggered: true,
          why: '未检测到输出格式说明，建议指定输出形式（追加「【输出格式】请指定输出形式（如：分步骤 / 表格 / 代码 / Markdown）」）',
        };
      }
      return { triggered: false };
    }

    /** R11：文本长度 >4000 字时 advisory。 */
    function checkLength(text) {
      if (text.length > 4000) {
        return {
          triggered: true,
          why: `内容较长（${text.length} 字），建议拆分多个提示词或启用上下文管理`,
        };
      }
      return { triggered: false };
    }

    /** R12：相邻句子 bigram Jaccard >0.6 时 advisory。 */
    function detectRepetition(text) {
      const sentences = text.split(/(?<=[。；！？])/u).filter((s) => s.trim());
      if (sentences.length < 2) return { triggered: false };

      function bigrams(s) {
        const set = new Set();
        for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
        return set;
      }

      for (let i = 0; i < sentences.length - 1; i++) {
        const a = bigrams(sentences[i].trim());
        const b = bigrams(sentences[i + 1].trim());
        if (!a.size || !b.size) continue;
        let inter = 0;
        a.forEach((bg) => { if (b.has(bg)) inter += 1; });
        const union = a.size + b.size - inter;
        const jaccard = union === 0 ? 0 : inter / union;
        if (jaccard > 0.6) {
          return {
            triggered: true,
            why: `检测到疑似重复（句 ${i + 1} 与句 ${i + 2} Jaccard=${jaccard.toFixed(2)}），建议合并`,
          };
        }
      }
      return { triggered: false };
    }

    /** R13：≥3 行以 -/•/* 开头且无编号行时 advisory。 */
    function checkListNumbering(text) {
      const lines = text.split('\n');
      let listLines = 0;
      let hasNumbered = false;
      for (const line of lines) {
        if (/^\s*[-•*]\s/u.test(line)) listLines += 1;
        if (/^\d+\.\s/u.test(line)) hasNumbered = true;
      }
      if (listLines >= 3 && !hasNumbered) {
        return {
          triggered: true,
          why: '检测到未编号列表项，建议为列表项添加编号以增强可解析性',
        };
      }
      return { triggered: false };
    }

    /** 规则掩码校验（V2 预留：设置页可传 mask 关单条规则）。 */
    const RULE_KEYS = ['structure', 'fillers', 'split', 'advisory', 'verbs', 'delimiters', 'examples', 'format', 'length', 'dedup', 'numbering'];
    return { optimize, RULE_KEYS };
  })();
  // <<< INLINE:optimizer-core.js END <<<

  // >>> INLINE:evaluator.js BEGIN（由 tools/sync-inline.mjs 生成，请勿手改） >>>
  const PO_EVALUATOR = (() => {
    // evaluator.js — 纯本地提示词质量评估（V2 Chunk 2）
    // 零依赖，ESM，Node + 浏览器均可加载。
    // 5 metric × 权重 → total (0-1, 4dp)

    const METRIC_WEIGHTS = {
      structure: 0.30,
      redundancy: 0.20,
      clarity: 0.20,
      format: 0.15,
      length: 0.15,
    };

    const STRUCTURE_PROBES = [
      /你(是|是一位|作为一个?)/,
      /背景|上下文|目前|现有|前提/,
      /任务|要求|需求|目标|实现|完成/,
      /约束|限制|必须|不能|不得|禁止|不超过|符合/,
      /输出|格式|返回|给出|生成|写成|列为|以(表格|列表|代码)/,
    ];

    const STRONG_VERBS = ['分析','执行','实现','生成','计算','对比','总结','列出','检查','验证','设计','编写','优化','确认'];
    const WEAK_VERBS = ['看看','弄一下','搞一下','弄','做下','处理下','整理下','写写','搞','一些','大概','尽量'];

    const FORMAT_RE = /输出格式|输出|JSON|表格|代码块|分步骤|Markdown/i;

    function clamp01(x) {
      return Math.max(0, Math.min(1, x));
    }

    function metricStructure(text) {
      let hits = 0;
      for (const re of STRUCTURE_PROBES) {
        if (re.test(text)) hits++;
      }
      return hits / STRUCTURE_PROBES.length;
    }

    function metricRedundancy(text) {
      if (text.length < 4) return 1;
      // 2-char bigrams
      const bigramCount = new Map();
      for (let i = 0; i < text.length - 1; i++) {
        const bg = text.slice(i, i + 2);
        bigramCount.set(bg, (bigramCount.get(bg) || 0) + 1);
      }
      let total = 0;
      let repeated = 0;
      for (const count of bigramCount.values()) {
        total += count;
        if (count > 1) repeated += count;
      }
      if (total === 0) return 1;
      return clamp01(1 - repeated / total);
    }

    function metricClarity(text) {
      let strong = 0;
      let weak = 0;
      for (const v of STRONG_VERBS) {
        // count non-overlapping occurrences
        const re = new RegExp(v, 'g');
        const m = text.match(re);
        if (m) strong += m.length;
      }
      for (const v of WEAK_VERBS) {
        const re = new RegExp(v, 'g');
        const m = text.match(re);
        if (m) weak += m.length;
      }
      const total = strong + weak;
      if (total === 0) return 0.8; // neutral
      return strong / total;
    }

    function metricFormat(text) {
      return FORMAT_RE.test(text) ? 1 : 0;
    }

    function metricLength(optimized, original) {
      if (!original || original.length === 0) return 1.0;
      const overRatio = Math.max(0, (optimized.length - original.length * 1.5) / original.length);
      return clamp01(1 - overRatio);
    }

    function evaluatePrompt(optimized, original = '') {
      const m = {
        structure: metricStructure(optimized),
        redundancy: metricRedundancy(optimized),
        clarity: metricClarity(optimized),
        format: metricFormat(optimized),
        length: metricLength(optimized, original),
      };
      let total = 0;
      for (const key of Object.keys(METRIC_WEIGHTS)) {
        total += m[key] * METRIC_WEIGHTS[key];
      }
      total = clamp01(total);
      return {
        total: Math.round(total * 10000) / 10000,
        metrics: m,
      };
    }

    /**
     * 评分噪声容差：0.01 以内的分差视为「打平」。
     *
     * 为什么需要容差：评分的输入是文本，LLM 改写一个标点就可能带来 ±0.005 的抖动；
     * 没有容差的话「等价改写」会被随机判成劣化，用户的原稿被无谓地丢掉。
     */
    const SCORE_TOLERANCE = 0.01;

    /**
     * 择优的唯一事实来源：候选稿与原文基线比，判定「值不值得写回」。
     *
     * 为什么要统一到一处：宿主迭代引擎（index.js）、直连 LLM 引擎（llm-engine.js）
     * 与客户端兜底路径三处各写一份阈值/基线逻辑，早晚会出现口径漂移
     * （一个说「不劣于原文」，另一个说「必须严格更高」）。
     *
     * 基线取「原文自评」：evaluatePrompt(original, original)。total。
     * 这是自洽的 —— 用同一把尺子量原文和候选稿。
     *
     * @param {string} candidateText 候选稿
     * @param {string} original 用户原文
     * @param {number} [tolerance] 容差，默认 SCORE_TOLERANCE
     * @returns {{base: number, score: number, delta: number, acceptable: boolean}}
     */
    function compareToBaseline(candidateText, originalText, tolerance = SCORE_TOLERANCE) {
      const base = evaluatePrompt(originalText, originalText).total;
      const score = evaluatePrompt(candidateText, originalText).total;
      const delta = Math.round((score - base) * 10000) / 10000;
      const tol = Number.isFinite(tolerance) ? tolerance : SCORE_TOLERANCE;
      return {
        base,
        score,
        delta,
        acceptable: score >= base - tol,
      };
    }
    return { METRIC_WEIGHTS, evaluatePrompt, SCORE_TOLERANCE, compareToBaseline };
  })();
  // <<< INLINE:evaluator.js END <<<

  // ---- 本地规则兜底引擎所需常量见 templates.js；宿主 meta-prompt 在 index.js ----

  // ---- 宿主 LLM 通道（同源 HTTP：模型/凭据全部来自宿主，浏览器端零 key、零 CORS）----
  // ---- 尾部窗口上下文（Layer-2 ①）：草稿短时抓最近几条消息辅助场景推断 ----
  const CTX_MAX_MESSAGES = PO_SETTINGS.MAX_CTX_MESSAGES; // 硬上限（设置面板可调 0..10）
  const CTX_MAX_CHARS = 3000;
  const CTX_MSG_CHARS = 800;
  const CTX_DRAFT_MIN = 200;
  /** 最近一次采集的诊断信息（随请求上报，便于定位选择器问题）。 */
  let CTX_DEBUG = null;

  // >>> INLINE:chat-context.js BEGIN（由 tools/sync-inline.mjs 生成，请勿手改） >>>
  const PO_CHATCTX = (() => {
    // 尾部窗口上下文的会话数据抽取（纯函数，零 DOM、零宿主依赖）。
    //
    // 为什么不再扫 DOM：宿主聊天 DOM 属于宿主实现（class 名带哈希、会随版本变），
    // 插件去遍历它既脆又越界。宿主通过 slot 标准 props 把会话数据递出来，
    // 这里只消费那份契约：
    //
    //   节点（ChatConversationViewNode）
    //     { key, kind, id, target, data, anchorSeq, location, visibility }
    //
    //   文本字段（按 Chat 契约取，字段名以宿主为准）
    //     kind 'user' / 'steering'   → data.content: ContentBlock[]  → type==='text' 的 text
    //     kind 'assistant-step'       → data.blocks:  AssistantBlock[] → kind==='text' 的 text
    //     其它 kind（context / turn-trigger / tool / command …）不是对话正文，跳过
    //
    // 宿主自带的导航预览只留 50（问）/120（答）字，够画侧栏、不够做场景推断，
    // 所以这里取全文，再按尾部窗口预算截断。

    /** 上下文条数硬上限（与设置面板 0..10 对齐）。 */
    const CHAT_CTX_MAX_MESSAGES = 10;
    /** 上下文总长上限（字）。 */
    const CHAT_CTX_MAX_CHARS = 3000;
    /** 单条消息上限（字）。 */
    const CHAT_CTX_MSG_CHARS = 800;

    /** 条目的角色标记（写进上下文，让模型知道谁说的）。 */
    const ROLE_LABEL = { user: '用户：', assistant: '助手：' };

    /**
     * 取一条用户消息的纯文本。
     * @param {any} data 节点 data（UserMessageNode / SteeringMessageNode 形状）
     * @returns {string} 拼接后的文本；无文本返回 ''
     */
    function extractUserText(data) {
      const content = data && Array.isArray(data.content) ? data.content : [];
      return content
        .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text)
        .join('\n')
        .trim();
    }

    /**
     * 取一条助手回复的纯文本（只取 text 块，reasoning / tool-call 不进上下文）。
     * @param {any} data 节点 data（AssistantChatData 形状）
     * @returns {string} 拼接后的文本；无文本返回 ''
     */
    function extractAssistantText(data) {
      const blocks = data && Array.isArray(data.blocks) ? data.blocks : [];
      return blocks
        .filter((b) => b && b.kind === 'text' && typeof b.text === 'string')
        .map((b) => b.text)
        .join('\n')
        .trim();
    }

    /**
     * 把宿主节点数组转成按时间排序的对话条目。
     * 隐藏节点（visibility==='hidden'）与空文本节点都会被丢掉。
     * @param {readonly any[]} nodes 宿主会话节点数组
     * @returns {{role: 'user'|'assistant', text: string}[]}
     */
    function collectChatEntries(nodes) {
      if (!Array.isArray(nodes)) return [];
      const picked = [];
      for (const node of nodes) {
        if (!node || typeof node !== 'object') continue;
        if (node.visibility === 'hidden') continue;
        let role = '';
        let text = '';
        if (node.kind === 'user' || node.kind === 'steering') {
          role = 'user';
          text = extractUserText(node.data);
        } else if (node.kind === 'assistant-step') {
          role = 'assistant';
          text = extractAssistantText(node.data);
        } else {
          continue;
        }
        text = text.trim();
        if (!text) continue;
        const seq = Number.isFinite(node.anchorSeq)
          ? node.anchorSeq
          : (node.data && Number.isFinite(node.data.seq) ? node.data.seq : picked.length);
        picked.push({ role, text, seq });
      }
      picked.sort((a, b) => a.seq - b.seq);
      return picked.map((e) => ({ role: e.role, text: e.text }));
    }

    /**
     * 组装尾部窗口文本：从最近一条往回装，直到条数或总长预算用尽。
     * @param {readonly {role: string, text: string}[]} entries 对话条目
     * @param {{maxMessages?: number, maxChars?: number, msgChars?: number}} [options]
     * @returns {{text: string, kept: number, total: number, partsLens: number[]}}
     */
    function buildTailWindow(entries, options) {
      const opts = options || {};
      const maxMessages = Number.isFinite(opts.maxMessages)
        ? Math.max(0, Math.min(CHAT_CTX_MAX_MESSAGES, Math.trunc(opts.maxMessages)))
        : CHAT_CTX_MAX_MESSAGES;
      const maxChars = Number.isFinite(opts.maxChars) && opts.maxChars > 0 ? opts.maxChars : CHAT_CTX_MAX_CHARS;
      const msgChars = Number.isFinite(opts.msgChars) && opts.msgChars > 0 ? opts.msgChars : CHAT_CTX_MSG_CHARS;
      const empty = { text: '', kept: 0, total: 0, partsLens: [] };
      if (!Array.isArray(entries) || !entries.length || maxMessages <= 0) return empty;
      const recent = entries.slice(-maxMessages);
      const parts = [];
      const partsLens = [];
      let total = 0;
      for (let i = recent.length - 1; i >= 0; i -= 1) {
        const entry = recent[i];
        const label = ROLE_LABEL[entry.role] || '';
        // 单条上限含角色标记：正文可用长度 = 上限 - 标记长度
        const bodyBudget = Math.max(0, msgChars - label.length);
        const body = entry.text.length > bodyBudget ? entry.text.slice(0, bodyBudget) : entry.text;
        const line = label + body;
        if (total + line.length > maxChars) break;
        parts.unshift(line);
        partsLens.unshift(line.length);
        total += line.length;
      }
      return { text: parts.join('\n---\n'), kept: parts.length, total, partsLens };
    }
    return { CHAT_CTX_MAX_MESSAGES, CHAT_CTX_MAX_CHARS, CHAT_CTX_MSG_CHARS, extractUserText, extractAssistantText, collectChatEntries, buildTailWindow };
  })();
  // <<< INLINE:chat-context.js END <<<

  /**
   * 从宿主会话节点采集对话尾部窗口。
   *
   * 数据来自宿主 Chat 契约（slot 标准 props 递进来的 useChat 快照里的 nodes），
   * 不再扫宿主 DOM：聊天气泡 class 带哈希、随宿主版本变，扫它既脆又越界。
   * 只读、失败静默返回 ''（上下文只是增强，不该拖垮主流程）；过程写 CTX_DEBUG。
   * @param {object|null} nodeStore 宿主 Chat 节点仓库（ChatNodeStore）
   * @param {number} limit 本次允许携带的消息条数（0 = 不采集；超上限按上限截断）
   */
  function collectRecentContext(nodeStore, limit) {
    const maxMessages = Number.isFinite(limit)
      ? Math.max(0, Math.min(CTX_MAX_MESSAGES, Math.trunc(limit)))
      : CTX_MAX_MESSAGES;
    const dbg = {
      source: 'contract',
      scopeFound: true,
      nodesTotal: 0,
      nodesKept: 0,
      partsLens: [],
      error: '',
      ctxMessages: maxMessages,
    };
    CTX_DEBUG = dbg;
    try {
      if (maxMessages <= 0) { dbg.error = 'ctx disabled by settings'; return ''; }
      if (!nodeStore || typeof nodeStore.values !== 'function') {
        dbg.error = 'no chat node store (host chat module unavailable)';
        return '';
      }
      const nodes = nodeStore.values();
      dbg.nodesTotal = Array.isArray(nodes) ? nodes.length : 0;
      const entries = PO_CHATCTX.collectChatEntries(nodes);
      const win = PO_CHATCTX.buildTailWindow(entries, {
        maxMessages,
        maxChars: CTX_MAX_CHARS,
        msgChars: CTX_MSG_CHARS,
      });
      dbg.nodesKept = win.kept;
      dbg.partsLens = win.partsLens;
      if (!win.text) { dbg.error = 'no conversation text in chat nodes'; return ''; }
      return win.text;
    } catch (e) {
      dbg.error = e?.message || String(e);
      return '';
    }
  }

  /** 增强请求的客户端上限（宿主 90s 自己会放弃，这里留 30s 渲染余量）。 */
  const ENHANCE_TIMEOUT_MS = 120000;
  /**
   * 在途请求仲裁：seq 单调递增，回来时若已不是最新一次点击，结果整包丢弃；
   * activeController 保证新点击立刻取消旧请求（不再出现两个 6s 请求互相覆盖）。
   */
  let enhanceSeq = 0;
  let enhanceController = null;

  /** 组合外部取消信号与超时；环境不支持 AbortSignal.any 时退化为纯超时。 */
  function sigWithTimeout(signal, ms) {
    try {
      const anyOf = typeof AbortSignal !== 'undefined' ? AbortSignal.any : null;
      const timeout = typeof AbortSignal !== 'undefined' ? AbortSignal.timeout : null;
      if (typeof anyOf === 'function' && typeof timeout === 'function') {
        return anyOf([signal, timeout(ms)].filter(Boolean));
      }
      if (typeof timeout === 'function') return timeout(ms);
    } catch (e) { /* 老环境：不加客户端超时，靠宿主 90s 兜底 */ }
    return signal;
  }

  /**
   * 调用宿主同源通道。
   * @param {string} text 草稿原文
   * @param {string} context 尾部窗口上下文（可空）
   * @param {{kind:'follow'|'host'|'custom', provider?:string, model?:string, custom?:object}} selection 模型选择
   * @param {AbortSignal} [signal] 外部取消信号（超时/新请求抢占）
   */
  async function enhanceViaHost(text, context, selection, signal) {
    const sel = selection || { kind: 'follow' };
    const body = { text, context: context || undefined };
    // ctxDebug 记录本次生效的模型与上下文条数（不含密钥）
    const dbg = { ...(CTX_DEBUG || {}), model: describeSelection(sel) };
    body.ctxDebug = dbg;
    if (sel.kind === 'host' && sel.provider && sel.model) {
      body.model = `host:${sel.provider}::${sel.model}`;
    } else if (sel.kind === 'custom' && sel.custom) {
      body.model = `custom:${sel.custom.id}`;
      body.custom = { baseUrl: sel.custom.baseUrl, apiKey: sel.custom.apiKey, model: sel.custom.model };
    }
    // 客户端侧兜底超时：宿主 90s 就放弃，浏览器不至于无限转圈
    const sig = sigWithTimeout(signal, ENHANCE_TIMEOUT_MS);
    const res = await fetch('/prompt-optimizer/enhance', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: sig,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || `host enhance ${res.status}`);
    return data;
  }

  /** 选择项的可读标签（不含密钥）。 */
  function describeSelection(sel) {
    if (!sel || sel.kind === 'follow') return 'follow';
    if (sel.kind === 'host') return `host:${sel.provider}/${sel.model}`;
    return `custom:${sel.custom?.model || '?'}`;
  }

  /** 拉取宿主模型清单（供设置面板选择）。失败静默返回空数组。 */
  async function fetchHostModels() {
    try {
      const res = await fetch('/prompt-optimizer/models', { method: 'GET' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) return [];
      return Array.isArray(data.models) ? data.models : [];
    } catch {
      return [];
    }
  }

  /** 自定义模型连通性测试（真实发一次最小请求，由宿主代跑）。 */
  async function testCustomModel(custom) {
    try {
      const res = await fetch('/prompt-optimizer/test-model', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ custom: { baseUrl: custom.baseUrl, apiKey: custom.apiKey, model: custom.model } }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) return { ok: false, error: data.error || `测试失败（HTTP ${res.status}）` };
      return { ok: true, error: '' };
    } catch (e) {
      return { ok: false, error: String(e?.message || e) };
    }
  }

  // ================================================================
  // 双态状态机（按编辑器实例隔离，WeakMap 不泄漏）
  //
  // 为什么不是模块级单例：同一页面可能有多个会话/多个输入框。单例会让 A 会话的
  // original 被 B 会话的「撤销」按钮写回去，直接覆盖用户正在编辑的 B 草稿。
  // 状态必须绑定「哪个输入框」；baseline 记录我们实际写入的优化稿，撤销前比对，
  // 内容已变则拒绝覆盖（与 input 监听互为双保险）。
  // ================================================================
  const poStores = new WeakMap();
  /** 全局相位变更广播（组件订阅重渲染；编辑器各自的状态不互相污染）。 */
  const poStateListeners = new Set();

  function poNotify() {
    poStateListeners.forEach((fn) => {
      try { fn(); } catch (e) { /* 单个 listener 异常不影响其它 */ }
    });
  }

  /** 取（或建）某个编辑器的状态槽；editor 为空时返回一次性空槽。 */
  function storeFor(editor) {
    if (!editor) {
      return {
        phase: 'idle',
        original: null,
        baseline: null,
        setPhase() {},
      };
    }
    let st = poStores.get(editor);
    if (!st) {
      st = {
        phase: 'idle',
        original: null,
        baseline: null,
        /** @param {'idle'|'optimized'} next @param {string|null} original 原文 @param {string|null} written 实际写入的优化稿 */
        setPhase(next, original, written) {
          st.phase = next;
          st.original = next === 'optimized' ? original : null;
          st.baseline = next === 'optimized' ? (written ?? null) : null;
          poNotify();
        },
      };
      poStores.set(editor, st);
    }
    return st;
  }

  // ---- 草稿读写 ----
  function findEditor(root) {
    const scope = root && root.closest ? root.closest('[data-dsw-composer-root],[class*="composer"]') || document.body : document.body;
    const editable = scope.querySelector('[contenteditable="true"], [contenteditable]:not([contenteditable="false"]), textarea[data-composer-input], textarea');
    return editable || null;
  }
  function readDraft(editor) {
    if (!editor) return { ok: false };
    const text = editor.tagName === 'TEXTAREA' ? editor.value : (editor.textContent || '');
    return { ok: true, text };
  }
  let poProgrammaticWrites = 0;
  function armProgrammaticWrite() {
    poProgrammaticWrites += 1;
    setTimeout(() => { poProgrammaticWrites = 0; }, 250);
  }
  function isProgrammaticInput() {
    if (poProgrammaticWrites > 0) { poProgrammaticWrites -= 1; return true; }
    return false;
  }

  function ensureEditorFocus(editor) {
    return new Promise((resolve) => {
      if (document.activeElement === editor) return resolve(true);
      editor.focus();
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          resolve(document.activeElement === editor || document.activeElement === editor.querySelector('[contenteditable="true"]'));
        });
      });
    });
  }

  /**
   * 草稿「语义签名」：剥掉零宽字符与全部空白后比较。
   * 为什么不比逐字节：Lexical 会把换行拆成多个 <p>、把空段渲染成 <p><br></p>，
   * textContent 读回来时「第一行\n\n第三行」会变成「第一行第三行」，逐字节比必然误判。
   * 签名的语义是「用户看到的文字有没有变」——空白差异不算变化。
   */
  function draftSignature(s) {
    return String(s ?? '').replace(/[\s\u200b]+/g, '');
  }
  function sameDraftText(a, b) {
    return draftSignature(a) === draftSignature(b);
  }

  // ================================================================
  // 宿主草稿契约（useInput / inputActions）
  // ================================================================
  /**
   * 契约写入确认超时：宿主受理 setDraft 后，多久没在 InputState 里反映出来就算失败。
   * 宿主受理 ≠ 写成功（编辑器可能被冻结），所以必须回读校验。
   */
  const PO_CONTRACT_WRITE_TIMEOUT_MS = 4000;

  /**
   * 「用户改动了优化稿吗」的判定（纯函数）。
   *
   * 契约模式下没有 DOM input 事件可听，改动信号来自宿主草稿投影本身：
   * 当前草稿与优化基线不一致（忽略空白差异）就说明用户动过手，
   * 这时撤销通道必须关闭 —— 否则一次撤销就会把用户的新输入覆盖掉。
   */
  function shouldResetOptimizedPhase(st, draftValue) {
    if (!st || st.phase !== 'optimized') return false;
    if (draftValue == null) return false;
    return !sameDraftText(draftValue, st.baseline);
  }

  /**
   * 宿主草稿端口：读用 useInput(s => s.draft)，写用 inputActions.setDraft(text)。
   *
   * 为什么优先于 DOM：宿主 setDraft 会做占位符净化、换行切段、光标落点与历史合并，
   * 且不会被编辑器状态还原；DOM 直写（execCommand / innerHTML）都可能悄悄失败。
   *
   * 返回的 port 形状与 DOM 兜底一致（key / read / write），调用方不必知道走的是哪条路。
   */
  function useContractDraftPort(props) {
    const useInput = props && typeof props.useInput === 'function' ? props.useInput : null;
    const draft = useInput
      ? (useInput((s) => (s && typeof s.draft === 'string' ? s.draft : '')) || '')
      : '';
    const draftRef = useRef(draft);
    draftRef.current = draft;
    const keyRef = useRef({});
    const pendingRef = useRef(null);
    const portRef = useRef(null);
    // 闭包里要用到的宿主对象都走 ref：port 必须跨渲染稳定，否则 effect 依赖会抖动。
    const inputActionsRef = useRef(null);
    inputActionsRef.current = (props && props.inputActions) || null;
    const timeoutRef = useRef(PO_CONTRACT_WRITE_TIMEOUT_MS);
    const configured = Number(props && props.contractWriteTimeoutMs);
    timeoutRef.current = configured > 0 ? configured : PO_CONTRACT_WRITE_TIMEOUT_MS;

    useEffect(() => {
      const pending = pendingRef.current;
      if (!pending) return;
      // 宿主已把新草稿投影出来 → 写回成功
      if (sameDraftText(draft, pending.text)) {
        clearTimeout(pending.timer);
        pendingRef.current = null;
        pending.resolve(true);
      }
    }, [draft]);

    if (!portRef.current) {
      portRef.current = {
        key: () => keyRef.current,
        target: () => ({
          key: keyRef.current,
          read: () => draftRef.current,
          write: (text) => new Promise((resolve) => {
            const next = String(text ?? '');
            // 内容没变 → 不必再写宿主草稿（避免多余的历史记录）
            if (sameDraftText(next, draftRef.current)) { resolve(true); return; }
            const actions = inputActionsRef.current;
            if (!actions || typeof actions.setDraft !== 'function') { resolve(false); return; }
            const timer = setTimeout(() => {
              pendingRef.current = null;
              resolve(false);
            }, timeoutRef.current);
            pendingRef.current = { text: next, timer, resolve };
            try {
              actions.setDraft(next);
            } catch (e) {
              clearTimeout(timer);
              pendingRef.current = null;
              resolve(false);
            }
          }),
        }),
      };
    }
    return { port: portRef.current, draft };
  }

  /**
   * 把文本写回编辑器，返回「是否确实写进去了」。
   * 不能信任 execCommand 的返回值：它只表示命令被受理，Lexical 可能随后还原 DOM。
   * 因此两条路都必须回读校验；失败返回 false，让调用方如实提示，而不是假装成功。
   */
  async function writeBack(editor, text) {
    if (!editor) return false;
    armProgrammaticWrite();
    if (editor.tagName === 'TEXTAREA') {
      editor.focus();
      editor.select();
      editor.value = text;
      editor.dispatchEvent(new Event('input', { bubbles: true }));
      return editor.value === text;
    }
    const focused = await ensureEditorFocus(editor);
    // 聚焦失败时不要走 selectAll：那时它会选中整页文档（而不是输入框），反而更糟。
    if (focused) {
      document.execCommand('selectAll');
      const accepted = document.execCommand('insertText', false, text);
      if (accepted && sameDraftText(readDraft(editor).text, text)) return true;
    }
    // 兜底：DOM 直写（Lexical 可能还原，写完同样回读校验）
    const lines = text.split('\n');
    editor.innerHTML = '';
    lines.forEach((line) => {
      const p = document.createElement('p');
      p.textContent = line || '\u200b';
      editor.appendChild(p);
    });
    editor.dispatchEvent(new Event('beforeinput', { bubbles: true, data: text, inputType: 'insertText' }));
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    return sameDraftText(readDraft(editor).text, text);
  }

  // ---- 内联 SVG ----
  const PO_ICONS = {
    sparkle: ['M8 2.2l1.4 4.4 4.4 1.4-4.4 1.4L8 13.8l-1.4-4.4L2.2 8l4.4-1.4Z', 'M12.4 1.8l.55 1.7 1.7.55-1.7.55-.55 1.7-.55-1.7-1.7-.55 1.7-.55Z'],
    undo: ['M1.5 8c0 1.286.381 2.542 1.096 3.611.714 1.069 1.729 1.902 2.917 2.394 1.188.492 2.495.621 3.755.37 1.261-.251 2.419-.87 3.328-1.779.909-.909 1.528-2.067 1.779-3.328.251-1.26.122-2.568-.37-3.755-.492-1.188-1.325-2.203-2.394-2.917-1.069-.714-2.325-1.095-3.611-1.095-1.9 0-3.7.8-5 2.1L1.5 5.1', 'M1.5 1.5v3.6H5.1'],
  };
  const PoIcon = ({ name, size = 14 }) => h('svg', {
    width: size, height: size, viewBox: '0 0 16 16', fill: 'none',
    stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round',
    'aria-hidden': true, style: { flexShrink: 0 },
  }, (PO_ICONS[name] || []).map((d, i) => h('path', { key: i, d })));

  const CSS = `
.po-enhance-wrap{position:relative;display:inline-flex;align-items:center;gap:6px}
.po-btn{appearance:none;position:relative;width:28px;height:28px;padding:0;margin:0;border:none;border-radius:999px;flex:none;place-items:center;display:grid;background:transparent;color:var(--dsw-alias-label-primary,#1f2937);cursor:pointer;transition:background-color .1s ease,color .1s ease}
.po-btn:hover{background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.12))}
.po-btn:active{background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.18))}
.po-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#2563eb);outline-offset:2px}
.po-btn[data-phase="optimized"]{color:var(--dsw-alias-brand-primary,#2563eb)}
.po-tip{position:absolute;right:calc(100% + 8px);top:50%;transform:translateY(-50%);white-space:nowrap;padding:4px 10px;border-radius:6px;font-size:12px;line-height:1.4;color:var(--dsw-alias-label-primary,#1f2937);background:var(--dsw-alias-bg-overlay,rgba(17,24,39,.92));box-shadow:0 2px 8px rgba(0,0,0,.18);pointer-events:none;z-index:10}
.po-score{font-size:10px;color:var(--dsw-alias-label-secondary,#6b7280);margin-left:2px;font-variant-numeric:tabular-nums}
@media (prefers-reduced-motion:reduce){.po-btn{transition:none}}
.po-panel{position:absolute;bottom:calc(100% + 8px);right:0;z-index:60;width:300px;max-width:min(320px,calc(100vw - 32px));max-height:min(70vh,460px);overflow-y:auto;padding:12px;border-radius:12px;border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.10));background:var(--dsw-alias-bg-overlay,rgba(17,24,39,.92));box-shadow:0 8px 28px rgba(0,0,0,.22);color:var(--dsw-alias-label-primary,#1f2937);font-size:12px;line-height:1.5;text-align:left}
.po-panel.po-panel-flip{top:calc(100% + 8px);bottom:auto}
.po-panel-fixed{position:fixed;z-index:2147483000}
.po-panel-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:10px}
.po-panel-title{font-weight:600;font-size:12px}
.po-panel-x{appearance:none;border:none;background:transparent;color:inherit;cursor:pointer;font-size:14px;line-height:1;padding:2px 4px;border-radius:4px}
.po-panel-x:hover{background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.16))}
.po-panel-row{margin-bottom:10px}
.po-panel-label{display:block;margin-bottom:4px;font-weight:500}
.po-panel-select,.po-panel-input{width:100%;box-sizing:border-box;padding:5px 7px;border-radius:6px;border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.16));background:var(--dsw-alias-bg-layer-1,rgba(255,255,255,.92));color:var(--dsw-alias-label-primary,#1f2937);font-size:12px;font-family:inherit}
.po-panel-num{width:64px}
.po-panel-hint{margin-top:4px;font-size:11px;color:var(--dsw-alias-label-secondary,#6b7280);word-break:break-all}
.po-panel-error{margin-top:4px;font-size:11px;color:var(--dsw-alias-state-error-primary,#e5484d)}
.po-panel-btn{appearance:none;padding:4px 10px;border-radius:6px;border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.16));background:transparent;color:inherit;font-size:12px;font-family:inherit;cursor:pointer}
.po-panel-btn:hover{background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.16))}
.po-panel-btn:disabled{opacity:.5;cursor:default}
.po-panel-btn-primary{background:var(--dsw-alias-brand-primary,#2563eb);border-color:transparent;color:var(--dsw-alias-bg-base,#fff)}
.po-panel-btn-primary:hover{background:var(--dsw-alias-brand-primary,#2563eb);filter:brightness(1.08)}
.po-panel-list{display:flex;flex-direction:column;gap:6px;margin-top:6px}
.po-panel-item{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 7px;border-radius:6px;background:var(--dsw-alias-bg-layer-1,rgba(128,128,128,.10))}
.po-panel-item-name{font-weight:500}
.po-panel-item-meta{font-size:11px;color:var(--dsw-alias-label-secondary,#6b7280);word-break:break-all}
.po-panel-ops{display:flex;gap:6px;flex:none}
.po-panel-foot{display:flex;gap:8px;justify-content:flex-end;margin-top:12px;padding-top:10px;border-top:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.10))}
.po-panel-section{margin-bottom:10px}
.po-panel-section-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:2px}
.po-panel-x:focus-visible,.po-panel-select:focus-visible,.po-panel-input:focus-visible,.po-panel-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#2563eb);outline-offset:1px}
`;

  // 样式注入：幂等（同 id 只注入一次），挂 document.head，作用域全靠 po- 前缀。
  let stylesInjected = false;
  function ensureStyles() {
    if (stylesInjected) return;
    try {
      const doc = typeof document === 'undefined' ? null : document;
      if (!doc || !doc.head || doc.getElementById('po-optimizer-css')) {
        stylesInjected = true;
        return;
      }
      const el = doc.createElement('style');
      el.id = 'po-optimizer-css';
      el.setAttribute('data-source', 'prompt-optimizer');
      el.textContent = CSS;
      doc.head.appendChild(el);
      stylesInjected = true;
    } catch (e) {
      stylesInjected = false; // 严格 SSR/异常环境：下次挂载重试
    }
  }

  // ================================================================
  // UI 文案：按 DSH UI 规范经 Client locale service 取用
  //   namespace = prompt-optimizer；词典与 locale/zh.json 内容一致（改一处须同步另一处）。
  //   V1 仅中文：规则引擎与优化稿本身是中文文案，UI 随之固定为中文。
  // ================================================================
  const LOCALE_NS = 'prompt-optimizer';

  const DICT = {
    enhance: '增强提示词',
    undo: '撤销优化，恢复原稿',
    empty: '先写点内容',
    score: '评分',
    loading: '优化中…',
    writeFail: '写入失败，已保留原稿',
    undoConflict: '内容已被修改，原稿未覆盖',
    draftChanged: '等待期间草稿有改动，本次结果未写入',
    fallbackLocal: 'LLM 不可用，已用本地规则优化',
    fallbackNoChange: '本地规则没有改动你的草稿',
    fallbackWorse: '本地规则未产出更好的版本，已保留原文',
    hostError: '宿主返回错误',
    partialWarn: '部分轮次失败，已保留上一轮结果',
    cachedHit: '命中缓存（5 分钟内同一草稿）',
    hint: '右键或 Shift+F10 可打开设置（模型 / 上下文条数）',
    settings: '提示词优化器设置',
    close: '关闭设置',
    modelLabel: '优化模型',
    ctxLabel: '上下文条数',
    ctxHint: '短草稿时附带最近 {n} 条对话（0 = 不采集）',
    customModels: '自定义模型',
    add: '添加',
    edit: '编辑',
    test: '测试',
    remove: '删除',
    noCustom: '暂无自定义模型（填写 Base URL / API Key / 模型 ID）',
    editCustom: '编辑自定义模型',
    addCustom: '添加自定义模型',
    namePh: '显示名称（可留空，默认用模型 ID）',
    baseUrlPh: 'Base URL，如 https://api.openai.com/v1',
    apiKeyPh: 'API Key（明文保存在本机浏览器 localStorage）',
    apiKeyRisk: '安全提示：API Key 以明文保存在本机浏览器 localStorage，不会写入 DSH 配置、不上传服务器；共用设备请慎用。',
    modelIdPh: '模型 ID，如 gpt-4o-mini',
    save: '保存',
    cancel: '取消',
    restore: '恢复默认',
    done: '完成',
    followHost: '跟随宿主默认模型',
    hostModel: '宿主 · {provider} / {name}',
    customModel: '自定义 · {name}',
    modelsLoading: '正在读取宿主模型…',
    modelsEmpty: '未发现宿主模型（仅可用「跟随」或自定义）',
    modelsHint: '「跟随」= 使用宿主当前会话的模型',
    saved: '已保存：{name}',
    removed: '已删除自定义模型',
    testing: '正在测试连通性…',
    testOk: '连通性正常：{model}',
    testFail: '测试失败：{error}',
    restored: '已恢复默认设置',
    tooMany: '自定义模型最多 {n} 个',
    rightClick: '（右键或 Shift+F10 打开设置）',
    noImprovement: '未找到更好的版本，已保留原文',
  };

  /**
   * 是否值得把结果写回输入框。
   *
   * 宿主判定「没有比原文更好的版本」时 optimized 会等于原文 —— 这时写回等于
   * 假装增强了（用户看不出任何变化，却以为提示词被优化过）。如实告知即可。
   * 兜底路径（本地规则引擎）例外：它的产出必然与原文不同。
   *
   * @param {string} optimized - 宿主返回的优化文本
   * @param {string} draft - 用户原文
   * @param {boolean} usedFallback - 是否走了本地兜底
   * @returns {boolean}
   */
  function shouldWriteBack(optimized, draft, usedFallback) {
    if (usedFallback) return true;
    const next = String(optimized ?? '').trim();
    if (!next) return false;
    return next !== String(draft ?? '').trim();
  }

  /**
   * 本地兜底的结果裁决（纯函数）。
   *
   * 兜底也必须过「不劣于原文」这道门槛：本地规则引擎对本来就写得好的提示词
   * 反而会拉低评分（例：给完整提示词再补一段占位骨架，冗余与长度两项都掉分），
   * 这种改写写回用户输入框就是净损失。
   *
   * 口径与宿主迭代引擎（index.js selectBestText）、直连 LLM 引擎
   * （llm-engine.js optimize）完全一致：同一把尺子 = evaluatePrompt.compareToBaseline。
   *
   * @param {string} localOptimized 本地规则引擎产出的文本
   * @param {string} original 用户原文
   * @returns {{writeBack: boolean, score: number, reason: 'better'|'noChange'|'worse'}}
   */
  function decideFallback(localOptimized, original) {
    const cmp = PO_EVALUATOR.compareToBaseline(localOptimized, original);
    if (sameDraftText(localOptimized, original)) {
      return { writeBack: false, score: cmp.base, reason: 'noChange' };
    }
    if (!cmp.acceptable) {
      return { writeBack: false, score: cmp.base, reason: 'worse' };
    }
    return { writeBack: true, score: cmp.score, reason: 'better' };
  }

  /**
   * 选提示文案（优先级从高到低）：本地兜底 > 部分轮次失败 > 缓存命中。
   * @param {{usedFallback?:boolean, fallbackReason?:string, hostWarning?:string, cached?:boolean}} state
   * @returns {string|null} 无需提示时返回 null
   */
  function pickTip(state) {
    const s = state || {};
    if (s.usedFallback) {
      if (s.fallbackReason) return `${t('fallbackLocal')}：${s.fallbackReason}`;
      return t('fallbackLocal');
    }
    if (s.hostWarning) return `${t('partialWarn')}：${s.hostWarning}`;
    if (s.cached) return t('cachedHit');
    return null;
  }

  // 绑定到宿主 locale service 的翻译函数（未绑定时退化为内置字典）
  let boundTranslate = null;
  // locale service 句柄：组件订阅它以在语言切换/词典登记后重渲染
  let localeFace = null;

  /** 取文案：locale service 优先，查不到 key 时退回内置中文字典。 */
  const t = (key, vars) => {
    let raw = key;
    if (boundTranslate) {
      try {
        const v = boundTranslate(key);
        if (typeof v === 'string' && v && v !== key) raw = v;
      } catch (e) { /* 查不到就用内置字典 */ }
    }
    if (raw === key && Object.prototype.hasOwnProperty.call(DICT, key)) raw = DICT[key];
    if (!vars) return raw;
    return Object.keys(vars).reduce(
      (acc, k) => acc.split('{' + k + '}').join(String(vars[k])),
      raw,
    );
  };

  /** 把词典登记进宿主 locale service（按宿主已声明的中文 locale 登记）。 */
  function setupLocale(ctx) {
    let svc = null;
    try {
      svc = (typeof ctx.get === 'function' ? ctx.get('locale') : null) || ctx.locale || null;
    } catch (e) {
      svc = null;
    }
    if (!svc || typeof svc.register !== 'function') return false;
    localeFace = svc;
    const registerZh = () => {
      try {
        const snap = svc.getLocale();
        const all = (snap && snap.locales ? snap.locales : []).map((l) => l.id);
        all.filter((id) => /^zh/i.test(id)).forEach((id) => {
          try { svc.register(LOCALE_NS, id, DICT); } catch (e) { /* 已占用：忽略 */ }
        });
      } catch (e) { /* 取不到 locale 列表：保持内置字典 */ }
    };
    registerZh();
    try {
      const bound = svc.bind(LOCALE_NS);
      if (typeof bound === 'function') boundTranslate = bound;
    } catch (e) { /* bind 失败：保持内置字典 */ }
    if (typeof svc.subscribe === 'function') {
      svc.subscribe(() => {
        registerZh();
        // 词典登记会 bump revision，强制已渲染的 outlet 重渲染
        if (typeof bumpLocaleTick === 'function') bumpLocaleTick();
      });
    }
    return true;
  }

  // locale 变更 → 通知已挂载组件重渲染
  let localeTick = 0;
  const localeListeners = new Set();
  function bumpLocaleTick() {
    localeTick += 1;
    localeListeners.forEach((fn) => { try { fn(); } catch (e) { /* ignore */ } });
  }

  // ================================================================
  // 设置面板（右键按钮打开）
  // ================================================================
  function SettingsPanel({ onClose, flip, style }) {
    const [settings, setSettings] = useState(() => settingsBus.load());
    const [tick, setTick] = useState(0); // locale 变更重渲染计数
    const panelCloseRef = useRef(null); // 打开时聚焦目标（关闭按钮）
    const [hostModels, setHostModels] = useState([]);
    const [modelsState, setModelsState] = useState('loading'); // loading | ready | empty
    const [ctxDraft, setCtxDraft] = useState(String(settings.ctxMessages));
    const [formOpen, setFormOpen] = useState(false);
    const [editingId, setEditingId] = useState(null);
    const [form, setForm] = useState({ name: '', baseUrl: '', apiKey: '', model: '' });
    const [formError, setFormError] = useState('');
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState('');

    useEffect(() => {
      let alive = true;
      loadHostModels().then((list) => {
        if (!alive) return;
        setHostModels(list);
        setModelsState(list.length ? 'ready' : 'empty');
      });
      return () => { alive = false; };
    }, []);

    useEffect(() => settingsBus.subscribe((next) => setSettings(next)), []);

    // locale 词典登记/语言切换 → 重渲染（文案经 t() 现取）
    useEffect(() => {
      const listener = () => setTick((x) => x + 1);
      localeListeners.add(listener);
      return () => localeListeners.delete(listener);
    }, []);

    useEffect(() => {
      setCtxDraft(String(settings.ctxMessages));
    }, [settings.ctxMessages]);

    // 打开时把焦点移入面板（role=dialog 的键盘可达性要求）
    useEffect(() => {
      const id = setTimeout(() => {
        try { if (panelCloseRef.current && panelCloseRef.current.focus) panelCloseRef.current.focus(); } catch (e) { /* ignore */ }
      }, 0);
      return () => clearTimeout(id);
    }, []);

    const update = (patch) => {
      const res = settingsBus.set({ ...settings, ...patch });
      if (!res.ok) setNotice(res.error);
      return res;
    };

    const options = [{ value: PO_SETTINGS.MODEL_FOLLOW, label: t('followHost') }];
    for (const m of hostModels) {
      if (!m || !m.id) continue;
      options.push({ value: m.id, label: t('hostModel', { provider: m.provider || '?', name: m.name || m.id }) });
    }
    for (const c of settings.customModels) {
      options.push({ value: PO_SETTINGS.customModelId(c.id), label: t('customModel', { name: c.name || c.model }) });
    }

    const commitCtx = () => {
      const v = PO_SETTINGS.normalizeCtxMessages(ctxDraft);
      setCtxDraft(String(v));
      update({ ctxMessages: v });
    };

    const openForm = (entry) => {
      setEditingId(entry ? entry.id : null);
      setForm(entry
        ? { name: entry.name, baseUrl: entry.baseUrl, apiKey: entry.apiKey, model: entry.model }
        : { name: '', baseUrl: '', apiKey: '', model: '' });
      setFormError('');
      setNotice('');
      setFormOpen(true);
    };
    const closeForm = () => {
      setFormOpen(false);
      setEditingId(null);
      setFormError('');
    };

    const saveCustom = () => {
      const id = editingId || PO_SETTINGS.makeCustomId();
      const norm = PO_SETTINGS.normalizeCustomModel({ ...form, id }, { id });
      if (!norm.ok) { setFormError(norm.error); return; }
      const list = editingId
        ? settings.customModels.map((m) => (m.id === editingId ? norm.value : m))
        : settings.customModels.concat([norm.value]);
      if (list.length > PO_SETTINGS.MAX_CUSTOM_MODELS) {
        setFormError(t('tooMany', { n: PO_SETTINGS.MAX_CUSTOM_MODELS }));
        return;
      }
      const res = update({ customModels: list });
      if (!res.ok) { setFormError(res.error); return; }
      closeForm();
      setNotice(t('saved', { name: norm.value.name }));
    };

    const removeCustom = (id) => {
      const list = settings.customModels.filter((m) => m.id !== id);
      const patch = { customModels: list };
      if (settings.model === PO_SETTINGS.customModelId(id)) patch.model = PO_SETTINGS.MODEL_FOLLOW;
      update(patch);
      setNotice(t('removed'));
    };

    const runTest = async (entry) => {
      setBusy(true);
      setNotice(t('testing'));
      const res = await testCustomModel(entry);
      setBusy(false);
      setNotice(res.ok ? t('testOk', { model: entry.model }) : t('testFail', { error: res.error }));
    };

    const restoreDefaults = () => {
      const res = settingsBus.set(PO_SETTINGS.DEFAULT_SETTINGS);
      hostModelsCache.loaded = false;
      hostModelsCache.list = [];
      hostModelsCache.pending = null;
      setHostModels([]);
      setCtxDraft(String(PO_SETTINGS.DEFAULT_CTX_MESSAGES));
      setNotice(res.ok ? t('restored') : res.error);
    };

    const modelHint = modelsState === 'loading'
      ? t('modelsLoading')
      : modelsState === 'empty'
        ? t('modelsEmpty')
        : t('modelsHint');

    return h('div', {
      className: [flip ? 'po-panel po-panel-flip' : 'po-panel', style ? 'po-panel-fixed' : ''].filter(Boolean).join(' '),
      style: style || undefined,
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': t('settings'),
      onContextMenu: (e) => e.stopPropagation(),
    },
      h('div', { className: 'po-panel-head' },
        h('span', { className: 'po-panel-title' }, t('settings')),
        h('button', {
          className: 'po-panel-x',
          type: 'button',
          ref: panelCloseRef, // 打开时聚焦到关闭按钮（键盘/读屏用户感知面板已开）
          'aria-label': t('close'),
          onClick: onClose,
        }, '✕'),
      ),

      h('div', { className: 'po-panel-row' },
        h('label', { className: 'po-panel-label', htmlFor: 'po-sel-model' }, t('modelLabel')),
        h('select', {
          id: 'po-sel-model',
          className: 'po-panel-select',
          value: settings.model,
          onChange: (e) => update({ model: e.target.value }),
        }, options.map((o) => h('option', { key: o.value, value: o.value }, o.label))),
        h('div', { className: 'po-panel-hint' }, modelHint),
      ),

      h('div', { className: 'po-panel-row' },
        h('label', { className: 'po-panel-label', htmlFor: 'po-num-ctx' }, t('ctxLabel')),
        h('input', {
          id: 'po-num-ctx',
          className: 'po-panel-input po-panel-num',
          type: 'number',
          min: PO_SETTINGS.MIN_CTX_MESSAGES,
          max: PO_SETTINGS.MAX_CTX_MESSAGES,
          step: 1,
          value: ctxDraft,
          onChange: (e) => setCtxDraft(e.target.value),
          onBlur: commitCtx,
        }),
        h('div', { className: 'po-panel-hint' }, t('ctxHint', { n: settings.ctxMessages })),
      ),

      h('div', { className: 'po-panel-section' },
        h('div', { className: 'po-panel-section-head' },
          h('span', { className: 'po-panel-label' }, t('customModels')),
          h('button', { className: 'po-panel-btn', type: 'button', onClick: () => openForm(null) }, t('add')),
        ),
        settings.customModels.length
          ? h('div', { className: 'po-panel-list' }, settings.customModels.map((m) => h('div', { className: 'po-panel-item', key: m.id },
              h('div', null,
                h('div', { className: 'po-panel-item-name' }, m.name),
                h('div', { className: 'po-panel-item-meta' }, `${m.model} · ${m.baseUrl} · ${PO_SETTINGS.maskApiKey(m.apiKey)}`),
              ),
              h('div', { className: 'po-panel-ops' },
                h('button', { className: 'po-panel-btn', type: 'button', onClick: () => openForm(m) }, t('edit')),
                h('button', { className: 'po-panel-btn', type: 'button', disabled: busy, onClick: () => runTest(m) }, t('test')),
                h('button', { className: 'po-panel-btn', type: 'button', onClick: () => removeCustom(m.id) }, t('remove')),
              ),
            )))
          : h('div', { className: 'po-panel-hint' }, t('noCustom')),
      ),

      formOpen ? h('div', { className: 'po-panel-row' },
        h('div', { className: 'po-panel-label' }, editingId ? t('editCustom') : t('addCustom')),
        h('input', {
          className: 'po-panel-input',
          placeholder: t('namePh'),
          value: form.name,
          onChange: (e) => setForm({ ...form, name: e.target.value }),
        }),
        h('input', {
          className: 'po-panel-input',
          placeholder: t('baseUrlPh'),
          value: form.baseUrl,
          onChange: (e) => setForm({ ...form, baseUrl: e.target.value }),
        }),
        h('input', {
          className: 'po-panel-input',
          type: 'password',
          placeholder: t('apiKeyPh'),
          value: form.apiKey,
          onChange: (e) => setForm({ ...form, apiKey: e.target.value }),
        }),
        h('div', { className: 'po-panel-hint' }, t('apiKeyRisk')),
        h('input', {
          className: 'po-panel-input',
          placeholder: t('modelIdPh'),
          value: form.model,
          onChange: (e) => setForm({ ...form, model: e.target.value }),
        }),
        formError ? h('div', { className: 'po-panel-error' }, formError) : null,
        h('div', { className: 'po-panel-ops', style: { marginTop: '6px' } },
          h('button', { className: 'po-panel-btn po-panel-btn-primary', type: 'button', onClick: saveCustom }, t('save')),
          h('button', {
            className: 'po-panel-btn',
            type: 'button',
            disabled: busy,
            onClick: () => runTest({ baseUrl: form.baseUrl, apiKey: form.apiKey, model: form.model }),
          }, t('test')),
          h('button', { className: 'po-panel-btn', type: 'button', onClick: closeForm }, t('cancel')),
        ),
      ) : null,

      notice ? h('div', { className: 'po-panel-hint' }, notice) : null,

      h('div', { className: 'po-panel-foot' },
        h('button', { className: 'po-panel-btn', type: 'button', onClick: restoreDefaults }, t('restore')),
        h('button', { className: 'po-panel-btn po-panel-btn-primary', type: 'button', onClick: onClose }, t('done')),
      ),
    );
  }

  // ================================================================
  // 按钮组件
  // ================================================================
  /**
   * 会话节点仓库读取（宿主 Chat 契约）。
   *
   * 宿主把 Chat 快照通过槽位标准 props 递进来：useChat(selector) 是
   * SnapshotSelectorHook<ChatSnapshot>，s.nodes 是身份稳定的节点仓库；
   * 点击时再读 values() 拿当下最新节点 —— 不用为上下文触发任何重渲染。
   *
   * useChat 缺失只可能是宿主没装 chat 业务模块：那种情况走无上下文分支，
   * 不做 DOM 兜底（宿主聊天 DOM 不属于插件可依赖的范围）。
   */
  function EnhanceButtonLive(props) {
    const nodeStore = props.useChat((s) => s.nodes);
    return h(EnhanceButtonInner, { ...props, nodeStore });
  }

  /**
   * 只用宿主草稿契约（宿主没装 chat 业务模块时的形态）。
   */
  function EnhanceButtonContract(props) {
    const { port, draft } = useContractDraftPort(props);
    return h(EnhanceButtonInner, { ...props, nodeStore: null, contractPort: port, draftValue: draft });
  }

  /**
   * 宿主契约 + 会话节点仓库都齐备的完整形态。
   */
  function EnhanceButtonFull(props) {
    const nodeStore = props.useChat((s) => s.nodes);
    const { port, draft } = useContractDraftPort(props);
    return h(EnhanceButtonInner, { ...props, nodeStore, contractPort: port, draftValue: draft });
  }

  /**
   * 按钮变体选择（纯函数，便于自测）。
   *
   * 有无这些 hook 走不同组件类型：可用性在同一挂载周期内不会翻转，
   * 拆成多个组件也让各自的 hook 调用序列保持固定。
   * - full    ：宿主契约 + 会话节点仓库都有
   * - contract：只有宿主契约（useInput + inputActions）
   * - live    ：只有会话节点仓库（useChat），草稿走 DOM 兜底
   * - plain   ：都没有，纯 DOM 兜底
   */
  function pickButtonVariant(props) {
    const hasChat = !!(props && typeof props.useChat === 'function');
    // 宿主契约齐备：session scope 的 conversation.input.right 槽位必然提供 useInput + inputActions
    const hasContract = !!(props && typeof props.useInput === 'function' && props.inputActions);
    if (hasChat && hasContract) return 'full';
    if (hasContract) return 'contract';
    if (hasChat) return 'live';
    return 'plain';
  }

  /**
   * 槽位入口组件。
   * @param {object} props 宿主槽位 props（含标准 props useChat / useInput / inputActions / sessionId 等）
   */
  function EnhanceButton(props) {
    const variant = pickButtonVariant(props);
    if (variant === 'full') return h(EnhanceButtonFull, props);
    if (variant === 'contract') return h(EnhanceButtonContract, props);
    if (variant === 'live') return h(EnhanceButtonLive, props);
    return h(EnhanceButtonInner, { ...props, nodeStore: null });
  }

  function EnhanceButtonInner(props) {
    const nodeStore = (props && props.nodeStore) || null;
    // 宿主契约端口：有就走契约（useInput / inputActions），没有才退 DOM 兜底
    const contractPort = (props && props.contractPort) || null;
    const draftValue = props ? props.draftValue : undefined;
    const [tick, setTick] = useState(0);
    const [tipMsg, setTipMsg] = useState(null);
    const [tipVisible, setTipVisible] = useState(false);
    const [score, setScore] = useState(null);
    const [loading, setLoading] = useState(false);
    const [panelOpen, setPanelOpen] = useState(false);
    const [panelFlip, setPanelFlip] = useState(false);
    const [panelPos, setPanelPos] = useState(null);
    const btnRef = useRef(null);
    const editorRef = useRef(null);
    const tipTimer = useRef(null);
    const panelRef = useRef(null);

    // DOM 兜底端口：与契约端口同形（key / read / write），调用方不感知差异
    const domPortRef = useRef(null);
    if (!domPortRef.current) {
      domPortRef.current = {
        key: () => editorRef.current,
        target: () => {
          const ed = editorRef.current || findEditor(btnRef.current);
          return {
            key: ed,
            read: () => (ed ? (readDraft(ed).text || '') : ''),
            write: (text) => writeBack(ed, text),
          };
        },
      };
    }
    const draftPort = contractPort || domPortRef.current;

    // 相位来自「当前这个输入框（或契约挂载点）」的状态槽，不再共享全局单例
    const phase = storeFor(draftPort.key()).phase;

    useEffect(() => {
      const listener = () => setTick((t) => t + 1);
      poStateListeners.add(listener);
      return () => poStateListeners.delete(listener);
    }, []);

    // locale 词典登记/语言切换 → 重渲染（tooltip 文案经 t() 现取）
    useEffect(() => {
      const listener = () => setTick((t) => t + 1);
      localeListeners.add(listener);
      return () => localeListeners.delete(listener);
    }, []);

    useEffect(() => {
      // 契约模式不碰 DOM：草稿读写全走宿主契约，无需定位编辑器
      if (contractPort) return undefined;
      const locate = () => {
        const btn = btnRef.current;
        if (!btn) return;
        const next = findEditor(btn);
        if (next !== editorRef.current) {
          const prev = storeFor(editorRef.current);
          if (prev.phase === 'optimized') prev.setPhase('idle', null);
          editorRef.current = next;
          setScore(null); // 编辑器切换时旧评分一并清掉，避免误导
          setTick((t) => t + 1);
        }
      };
      locate();
      const timer = setInterval(locate, 1500);
      return () => { clearInterval(timer); };
    }, [contractPort]);

    // P0：样式注入（幂等，head 上单份）
    useEffect(() => { ensureStyles(); }, []);

    useEffect(() => {
      // 契约模式没有 DOM input 事件，改动信号由下面的草稿投影 effect 负责
      if (contractPort) return undefined;
      const editor = editorRef.current;
      if (!editor) return undefined;
      const onInput = () => {
        if (isProgrammaticInput()) return;
        const st = storeFor(editor);
        if (st.phase === 'optimized') {
          st.setPhase('idle', null);
          setScore(null);
        }
      };
      editor.addEventListener('input', onInput);
      return () => editor.removeEventListener('input', onInput);
    });

    // 契约模式：用户在优化稿上动笔 → 关闭撤销通道（与 DOM 模式的 input 事件等价）
    useEffect(() => {
      if (!contractPort) return;
      const st = storeFor(contractPort.key());
      if (shouldResetOptimizedPhase(st, draftValue)) {
        st.setPhase('idle', null);
        setScore(null);
      }
    }, [contractPort, draftValue]);

    const showTip = (message) => {
      setTipMsg(message);
      setTipVisible(true);
      if (tipTimer.current) clearTimeout(tipTimer.current);
      tipTimer.current = setTimeout(() => setTipVisible(false), 2000);
    };

    // 首次使用提示：告诉用户右键可打开设置面板（只提示一次）
    useEffect(() => {
      if (readHintSeen()) return undefined;
      markHintSeen();
      const timer = setTimeout(() => showTip(t('hint')), 1200);
      return () => clearTimeout(timer);
    }, []);

    // 计算浮层面板坐标（portal 到 document.body 时用 viewport 坐标）
    const computePanelPos = () => {
      const btn = btnRef.current;
      if (!btn || typeof btn.getBoundingClientRect !== 'function') return null;
      const r = btn.getBoundingClientRect();
      const vw = window.innerWidth || 0;
      const vh = window.innerHeight || 0;
      const width = Math.min(320, Math.max(240, vw - 32));
      // 翻转阈值用面板实测高度（未挂载时退回经验值 320）
      const panelH = (panelRef.current && typeof panelRef.current.getBoundingClientRect === 'function')
        ? panelRef.current.getBoundingClientRect().height
        : 320;
      if (r.top < panelH + 16) {
        // 上方空间不足 → 向下展开
        return {
          flip: true,
          style: {
            position: 'fixed', left: Math.round(Math.max(8, Math.min(r.left, vw - width - 8))),
            top: Math.round(r.bottom + 8), right: 'auto', bottom: 'auto', width: Math.round(width),
          },
        };
      }
      // 默认向上展开：面板底边贴按钮上沿、右边缘对齐按钮右边缘
      return {
        flip: false,
        style: {
          position: 'fixed', right: Math.round(Math.max(8, vw - r.right)),
          bottom: Math.round(vh - r.top + 8), left: 'auto', top: 'auto', width: Math.round(width),
        },
      };
    };

    // 右键按钮 → 打开/关闭设置面板（默认向上展开，顶部空间不足时向下）
    // 关闭时归还焦点到增强按钮（键盘/读屏用户感知面板已关）
    const closePanel = () => {
      setPanelOpen(false);
      try { if (btnRef.current && btnRef.current.focus) btnRef.current.focus(); } catch (e) { /* ignore */ }
    };
    const togglePanel = () => {
      if (!panelOpen) {
        const pos = computePanelPos();
        if (pos) {
          setPanelFlip(pos.flip);
          setPanelPos(pos.style);
        } else {
          const rect = btnRef.current && btnRef.current.getBoundingClientRect
            ? btnRef.current.getBoundingClientRect()
            : null;
          setPanelFlip(!!rect && rect.top < 320);
          setPanelPos(null);
        }
        setPanelOpen(true);
        // 面板挂载后实测高度再校一次翻转（首次打开时高度未知）
        setTimeout(() => {
          if (panelRef.current && panelRef.current.getBoundingClientRect) {
            const pos2 = computePanelPos();
            if (pos2) { setPanelFlip(pos2.flip); setPanelPos(pos2.style); }
          }
        }, 60);
      } else {
        closePanel();
      }
    };

    // 点击面板外部 → 关闭面板
    useEffect(() => {
      if (!panelOpen) return undefined;
      const onDocPointer = (e) => {
        const t = e.target;
        if (panelRef.current && panelRef.current.contains(t)) return;
        if (btnRef.current && btnRef.current.contains(t)) return;
        closePanel();
      };
      document.addEventListener('mousedown', onDocPointer, true);
      return () => document.removeEventListener('mousedown', onDocPointer, true);
    }, [panelOpen]);

    // 面板打开时：Esc 关闭；窗口尺寸/滚动变化时重算浮层坐标（portal 定位不随滚动漂移）
    useEffect(() => {
      if (!panelOpen) return undefined;
      const onKey = (e) => {
        if (e.key === 'Escape') closePanel();
      };
      const onReflow = () => {
        const pos = computePanelPos();
        if (pos) {
          setPanelFlip(pos.flip);
          setPanelPos(pos.style);
        }
      };
      document.addEventListener('keydown', onKey, true);
      window.addEventListener('resize', onReflow);
      window.addEventListener('scroll', onReflow, true);
      return () => {
        document.removeEventListener('keydown', onKey, true);
        window.removeEventListener('resize', onReflow);
        window.removeEventListener('scroll', onReflow, true);
      };
    }, [panelOpen]);

    // 模块级宿主通道缓存（每次点击直调，无引擎缓存需求）

    const onClick = async () => {
      const target = draftPort.target();
      const st = storeFor(target.key);
      if (st.phase === 'optimized') {
        const original = st.original ?? '';
        // 撤销前比对基线：用户或宿主已改过内容 → 拒绝覆盖，直接退回空闲态
        if (st.baseline == null || !sameDraftText(target.read(), st.baseline)) {
          st.setPhase('idle', null);
          setScore(null);
          showTip(t('undoConflict'));
          return;
        }
        const ok = await target.write(original);
        st.setPhase('idle', null);
        setScore(null);
        if (!ok) showTip(t('writeFail'));
        return;
      }
      const draftText = target.read();
      if (!draftText || !draftText.trim()) {
        showTip(t('empty'));
        return;
      }
      // 抢占：新点击立刻取消旧请求；旧结果回来时按 seq 整包丢弃
      const mySeq = ++enhanceSeq;
      if (enhanceController) enhanceController.abort();
      enhanceController = new AbortController();
      const myController = enhanceController;
      setLoading(true);
      // 设置：模型选择 + 上下文条数（0 = 不采集）
      const settings = settingsBus.load();
      const selection = PO_SETTINGS.resolveSelection(settings, { hostModels: hostModelsCache.list });
      // 尾部窗口：短草稿（< CTX_DRAFT_MIN）才采集最近对话辅助场景推断（成本豁免）
      const context =
        draftText.trim().length < CTX_DRAFT_MIN ? collectRecentContext(nodeStore, settings.ctxMessages) : '';
      let result;
      let usedFallback = false;
      let fallbackReason = '';
      let fallbackVerdict = '';
      let fallbackHint = '';
      let hostWarning = '';
      let cached = false;
      try {
        const host = await enhanceViaHost(draftText, context, selection, myController.signal);
        result = { optimized: host.optimized, score: host.score, iterations: host.iterations, errors: host.errors || [] };
        cached = Boolean(host.cached);
        if (!result.optimized || !result.optimized.trim()) throw new Error('LLM 返回空内容');
        // 宿主把失败原因放在 errors 里（HTTP 200，但没产出可用结果）——
        // 这种"谎报成功"以前被静默吞掉：原文被当成优化结果写回，用户毫无感知。
        if (result.errors.length) {
          const firstError = String(result.errors[0] || '').trim();
          if (result.optimized.trim() === draftText.trim()) {
            // 没有产出任何改进 → 走本地兜底，并把真实原因带给用户
            throw new Error(firstError || '宿主未返回优化结果');
          }
          // 有可用结果但部分轮次失败 → 保留结果，额外提示一行
          hostWarning = firstError;
        }
      } catch (e) {
        // 旧请求/用户中止：不降级、不写回，loading 交给最新那次请求管
        if (mySeq !== enhanceSeq || (e && e.name === 'AbortError')) return;
        // 宿主通道失败 → 本地规则兜底；把真实原因带到提示里，用户才知道为什么降级
        usedFallback = true;
        const msg = String((e && e.message) || e || '').trim();
        fallbackReason = msg.slice(0, 80);
        const local = PO_ENGINE.optimize(draftText);
        // 兜底也要过「不劣于原文」这道门槛：本地规则可能把好提示词改坏
        const decision = decideFallback(local.optimized, draftText);
        result = {
          optimized: decision.writeBack ? local.optimized : draftText,
          score: decision.score,
          iterations: 0,
          errors: [msg],
        };
        fallbackVerdict = decision.writeBack ? '' : decision.reason;
        // 纯提示型规则（before=null）的第一条：保留原文时告诉用户「差在哪」
        const hint = (local.changes || []).find((c) => c && c.before === null && c.why);
        fallbackHint = hint
          ? String(hint.why).replace(/\s+/g, ' ').slice(0, 28).replace(/[（(「【,，、:：]$/, '')
          : '';
      }
      if (mySeq !== enhanceSeq) return;
      if (myController === enhanceController) enhanceController = null;
      const sc = PO_EVALUATOR.evaluatePrompt(result.optimized, draftText).total;
      setLoading(false);
      if (!result.optimized) {
        showTip(t('empty'));
        return;
      }
      // 兜底没产出更好版本 → 保留原文，如实告知（不能把劣化稿写回输入框）
      if (fallbackVerdict === 'noChange') {
        showTip(fallbackHint ? `${t('fallbackNoChange')}：${fallbackHint}` : t('fallbackNoChange'));
        return;
      }
      if (fallbackVerdict === 'worse') {
        showTip(fallbackHint ? `${t('fallbackWorse')}：${fallbackHint}` : t('fallbackWorse'));
        return;
      }
      // 宿主判定「没有比原文更好的版本」→ 不写回（如实告知，别假装增强过）
      if (!shouldWriteBack(result.optimized, draftText, usedFallback)) {
        showTip(t('noImprovement'));
        return;
      }
      // 等待期间用户又改了草稿 → 绝不覆盖他的新输入
      if (!sameDraftText(target.read(), draftText)) {
        showTip(t('draftChanged'));
        return;
      }
      const ok = await target.write(result.optimized);
      if (!ok) {
        showTip(t('writeFail'));
        return;
      }
      st.setPhase('optimized', draftText, result.optimized);
      setScore(sc);
      const tipText = pickTip({ usedFallback, fallbackReason, hostWarning, cached });
      if (tipText) showTip(tipText);
    };

    const icon = phase === 'optimized' ? 'undo' : 'sparkle';
    const tipText = phase === 'optimized' ? t('undo') : t('enhance');
    const scoreLabel = score != null ? `${t('score')} ${Math.round(score * 100)}` : null;

    return h('span', {
      className: 'po-enhance-wrap',
      ref: btnRef,
      onContextMenu: (e) => {
        e.preventDefault();
        e.stopPropagation();
        togglePanel();
      },
    },
      h('button', {
        className: 'po-btn',
        type: 'button',
        'data-phase': phase,
        title: tipText + (scoreLabel ? `（${scoreLabel}）` : '') + t('rightClick'),
        'aria-label': tipText,
        // 键盘用户没有右键：Shift+F10 / 菜单键就是标准的「打开上下文菜单」
        'aria-keyshortcuts': 'Shift+F10',
        'aria-haspopup': 'dialog',
        'aria-expanded': panelOpen ? 'true' : 'false',
        disabled: loading,
        onClick,
        onKeyDown: (e) => {
          if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
            e.preventDefault();
            e.stopPropagation();
            togglePanel();
          }
        },
      }, h(PoIcon, { name: icon, size: 14 })),
      scoreLabel ? h('span', { className: 'po-score' }, scoreLabel) : null,
      loading ? h('span', { className: 'po-tip', role: 'status' }, t('loading')) : null,
      tipVisible ? h('span', { className: 'po-tip', role: 'status' }, tipMsg) : null,
      panelOpen
        ? (ReactDOM && typeof ReactDOM.createPortal === 'function'
            ? ReactDOM.createPortal(
                h('span', { ref: panelRef, className: 'po-panel-anchor' },
                  h(SettingsPanel, {
                    onClose: closePanel,
                    flip: panelFlip,
                    style: panelPos,
                  })),
                document.body)
            : h('span', { ref: panelRef, className: 'po-panel-anchor' },
                h(SettingsPanel, {
                  onClose: closePanel,
                  flip: panelFlip,
                  style: panelPos,
                })))
        : null,
    );
  }

  return {
    inject: ['slots'],
    apply(ctx) {
      // UI 文案接入宿主 locale service（失败则退回内置中文字典，功能不受影响）
      setupLocale(ctx);
      ctx.slots.inject('conversation.input.right', () => ctx.slots.register(
        {
          name: 'conversation.input.right',
          id: 'prompt-optimizer.button',
          order: 900,
          // thunk：宿主每次投影时重新取值，语言切换后文案自动跟随
          label: () => t('enhance'),
        },
        // 标准 props（useChat / sessionId …）由宿主按槽位 scope 递进来
        (props) => h(EnhanceButton, props),
      ));
    },
  };
}
