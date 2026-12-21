/**
 * 提示词增强器 · Host 半区（LLM 迭代收敛引擎 + Agent 工具 + 同源 HTTP 通道）。
 *
 * ② 浮层 LLM 通道（Client → Host，正式方案）：
 *   宿主经 webServer.register 注册同源前缀路由 `/prompt-optimizer`，
 *   client.js 以 `fetch('/prompt-optimizer/enhance')` 同源直调（无 CORS、无 key）。
 *   LLM 调用走 ctx.llm.prepareCall + call.stream（与 dsh-warm 同一已验证形态），
 *   模型取 ctx.agentDefaultModel.currentSelection() —— 自动跟随对话框当前模型，
 *   凭据用 DSH 设置里已配置的（浏览器端零 key）。
 *   鉴权：connection.requestRejection 同源校验，拒绝跨站请求。
 *
 * 零依赖约束：profile 安装的 bundle 解析不到 Harness 自带包，因此不进行任何
 * 裸导入；全部经 ctx 注入服务完成。
 */

export const name = 'prompt-optimizer';

/** 运行所需服务：工具注册 + LLM 调用 + 模型选择 + HTTP 路由 + 同源鉴权。 */
export const inject = ['tools', 'llm', 'agentDefaultModel', 'webServer', 'connection'];

// ================================================================
// HTTP 基础设施（HttpError / json / readJson，与 dsh-warm 同型）
// ================================================================

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(body);
}

async function readJson(req, maxBytes = 64 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new HttpError(413, '请求体过大');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) throw new HttpError(400, '请求体为空');
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, '请求不是有效的 JSON');
  }
}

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

// ================================================================
// LLM meta-prompt（与 llm-engine.js 同源）
// ================================================================

// ================================================================
// 尾部窗口上下文（Layer-2 场景推断，① 尾部窗口方案）
// ================================================================

/** 上下文总长上限（host 侧硬顶，client 侧另发更小的窗口）。 */
export const MAX_CONTEXT_CHARS = 6000;
/** 草稿达到该长度时自带场景信息，client 不再采集上下文（成本豁免线）。 */
export const DRAFT_AUTO_CONTEXT_MIN = 200;

/**
 * 纯函数：把尾部窗口上下文拼进首轮优化输入（selftest-context.mjs 校验）。
 * 上下文为空/空白时原样返回文本。
 * @param {string} text - 待优化指令
 * @param {string} [context] - 最近几条对话消息（client 已截断）
 * @returns {string}
 */
export function buildContextPrompt(text, context) {
  const ctxText = String(context ?? '').trim();
  const body = String(text ?? '');
  if (!ctxText) return body;
  return (
    '以下是本轮对话最近几条消息，仅用于推断该指令的使用场景与背景；' +
    '若与本指令无关请忽略：\n' + ctxText + '\n\n待优化指令：\n' + body
  );
}

// >>> INLINE:meta-prompt.js BEGIN（由 tools/sync-inline.mjs 生成，请勿手改） >>>
const PO_META = (() => {
  /**
   * 提示词优化器 · Meta-prompt（唯一事实来源）。
   *
   * 之前这里有两份：index.js 内联的一份（生产在用）与 llm-engine.js 里一份
   * 早期 V2 版本——两者内容互相矛盾（V2 要求「用【角色】等标签分节」，
   * 生产版明令「禁止使用【角色】等标签分节」）。同一产品两套相反指令，
   * 谁跑到就用谁的规矩。现在只有这一份，index.js 与 llm-engine.js 都从这里取。
   */

  /** 生产 meta-prompt：让模型把简短指令扩写成自然、可直接执行的高质量提示词。 */
  const LLM_META_PROMPT =
    '你是一个提示词优化专家。把用户给出的简短指令扩写为一段自然流畅、可直接执行的高质量提示词：' +
    '1. 先根据指令内容推断它的使用场景（如编程开发、文档写作、数据分析、通用问答等），再按该场景的专业惯例补全执行要素——例如编程任务应关注现有代码结构、接口兼容、测试与验证结果；写作任务应关注受众、风格与篇幅。增强结果必须体现场景判断，而不是对所有输入套同一个模板' +
    '2. 不改变用户的本意和目标，只补全执行所需的关键要素（如何做、注意什么、期望什么结果）' +
    '3. 用自然中文整段表述，像人写的指令，禁止使用【角色】等标签分节、禁止使用任何 Markdown 符号（如 **、#、*、-）、禁止使用____占位符' +
    '4. 如果原指令信息不足，把「需要先确认什么」写成指令的一部分（如：信息不足时先确认目标和验收标准），而不是留空' +
    '5. 长度控制在 2-5 句话，简短精炼，不啰嗦、不添加用户未提及的具体业务内容 ' +
    '直接输出优化后的提示词，不要解释。';
  return { LLM_META_PROMPT };
})();
// <<< INLINE:meta-prompt.js END <<<

// ================================================================
// 迭代收敛引擎（Host 侧，经 ctx.llm.prepareCall + call.stream）
// ================================================================

const MAX_ITERATIONS = 3;
const THRESHOLD = 0.85;
const MAX_TOKENS = 2048;
const CALL_TIMEOUT_MS = 90_000;
/**
 * 整条增强链路的总时间预算（含全部迭代轮次）。
 *
 * 原来只有单轮 90s 超时，没有总量约束：长草稿 3 轮最坏 270s，
 * 而 Agent 工具通道 timeoutMs 只有 60s —— 工具先被宿主掐断，
 * 后台的 LLM 调用还在空转烧 token。现在给总量封顶 100s，
 * 工具超时抬到 110s、客户端等待 120s，三级对齐（总量 < 工具 < 客户端）。
 */
const TOTAL_TIMEOUT_MS = 100_000;
/**
 * 评分容差：候选与原文的评分差小于该值视为「噪声级差异」。
 * 评估器只有 5 个粗粒度指标，1 分以内的差距不足以判定「改坏了」。
 * 取值来自评估器本身（唯一事实来源），三处择优逻辑共用同一把尺子。
 */
const SCORE_TOLERANCE = PO_EVALUATOR.SCORE_TOLERANCE;
/** 自定义模型直连超时（与宿主模型同量级）。 */
const CUSTOM_TIMEOUT_MS = 90_000;
/** 连通性测试超时（10s，够短、够用）。 */
const TEST_TIMEOUT_MS = 10_000;

// ------------------------------------------------------------
// 轮次预算：按草稿长度分级（#6 性能大动脉）
//
// 原来无论多短都跑满 3 轮 → 短草稿 P50 ~6s、成本 3 倍浪费。
// 现在按输入长度给预算：短指令 1 轮就够（单轮 LLM 产出已可用），
// 中等 2 轮，只有长文本才配 3 轮收敛。
// 上限仍是 MAX_ITERATIONS，长草稿的收敛质量不受影响。
// ------------------------------------------------------------
const ITER_BUDGET_SHORT = 1; // text.length < 80
const ITER_BUDGET_MEDIUM = 2; // 80 <= text.length < 200
const ITER_BUDGET_LONG = MAX_ITERATIONS; // >= 200

/**
 * 按草稿长度决定迭代轮次预算。
 * @param {string} text - 待优化文本
 * @returns {number} 1..MAX_ITERATIONS
 */
export function iterationBudget(text) {
  const len = String(text ?? '').length;
  if (len < 80) return ITER_BUDGET_SHORT;
  if (len < 200) return ITER_BUDGET_MEDIUM;
  return ITER_BUDGET_LONG;
}

// ------------------------------------------------------------
// 草稿缓存：同一草稿 5 分钟内重复增强直接返回，不产生 LLM 调用
//
// 场景：用户连点按钮、或在几轮对话里反复打磨同一句草稿。
// 原来每次都是完整 3 轮 LLM 调用（≈3 倍成本 + 3 倍延迟）。
// 缓存放在 Host 侧 → Agent 工具通道与 HTTP 通道一起受益。
// ------------------------------------------------------------
const CACHE_TTL_MS = 300_000; // 5 分钟
const CACHE_MAX_ENTRIES = 100;

/** key -> { at, result } */
const enhanceCache = new Map();

/**
 * 纯 JS FNV-1a 双 32 位哈希（不引 node:crypto，零依赖、不阻塞）。
 * @param {string} str
 * @returns {string} 16 位十六进制
 */
export function hashString(str) {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  const s = String(str ?? '');
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 = (h2 + c) >>> 0;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

/**
 * 计算缓存键：文本 + 上下文 + 目标模型（含自定义端点与 key 指纹）。
 *
 * @param {string} text
 * @param {string} context
 * @param {object|null} selection
 * @param {string} [fingerprint] - 已解析的模型指纹；缺省时按 selection 推导
 * @returns {string}
 */
export function cacheKeyFor(text, context, selection, fingerprint) {
  const modelPart = fingerprint || modelFingerprintForSelection(selection);
  return hashString(`${text}\u0000${context}\u0000${modelPart}`);
}

/**
 * 仅按 selection 推导模型指纹（不查宿主）。
 * selection 为 null、或 follow 但未解析时指纹不完整 —— 调用方应改用 modelFingerprint。
 * @param {object|null} selection
 * @returns {string}
 */
function modelFingerprintForSelection(selection) {
  const sel = selection || {};
  if (sel.kind === 'custom' && sel.custom) {
    return `custom:${sel.custom.baseUrl || ''}|${sel.custom.model || ''}|${hashString(sel.custom.apiKey || '')}`;
  }
  return `host:${sel.provider || ''}|${sel.model || ''}`;
}

/**
 * 解析本次实际使用的模型指纹（用于缓存隔离）。
 *
 * 为什么需要：原来缓存键只由 selection 推导，而
 * - Agent 工具通道与 Cordis service 通道传的是 selection=null → 指纹恒为 `host:||`；
 * - kind='follow'（跟随对话框当前模型）也没解析出真实 provider/model。
 * 结果：换了模型，5 分钟内仍然命中旧模型的缓存。把真实模型纳入指纹即可隔离。
 *
 * @param {object} ctx - 插件上下文（读 agentDefaultModel）
 * @param {object|null} selection
 * @returns {string}
 */
export function modelFingerprint(ctx, selection) {
  const sel = selection || {};
  if (sel.kind === 'custom' && sel.custom) return modelFingerprintForSelection(sel);
  if (sel.kind === 'host' && sel.provider && sel.model) return modelFingerprintForSelection(sel);
  const { provider, model } = resolveProviderModel(ctx, sel);
  return `host:${provider || ''}|${model || ''}`;
}

/**
 * 从各轮候选里挑出「值得写回」的那一版。
 *
 * 原来 bestScore 从 0 起算：只要 LLM 稿评分 > 0 就会被采纳，
 * 哪怕它比用户原文还差 —— 「优化」反而把提示词改坏了。
 * 现在以「原文自己的评分」为基线：明显更差的候选一律不采纳，
 * 噪声级差异（< 1 分）视为等价并采纳（评估器只有 5 个粗粒度指标）。
 *
 * @param {string} originalText - 用户原文（基线）
 * @param {string[]} candidates - 各轮 LLM 产出（按轮次顺序）
 * @returns {{ text: string, score: number, improved: boolean }}
 */
export function selectBestText(originalText, candidates) {
  const base = String(originalText ?? '');
  const baseScore = PO_EVALUATOR.evaluatePrompt(base, base).total;
  let bestText = base;
  let bestScore = baseScore;
  let adopted = false;
  for (const cand of candidates || []) {
    const text = String(cand ?? '');
    if (!text.trim()) continue;
    // 择优口径统一走评估器的 compareToBaseline（基线、容差只有一处定义）
    const cmp = PO_EVALUATOR.compareToBaseline(text, base, SCORE_TOLERANCE);
    // 明显劣于原文 → 不采纳（保护用户原稿）
    if (!cmp.acceptable) continue;
    if (!adopted || cmp.score > bestScore) {
      adopted = true;
      bestScore = cmp.score;
      bestText = text;
    }
  }
  return { text: bestText, score: bestScore, improved: adopted && bestText.trim() !== base.trim() };
}

/**
 * 把「外部取消信号」与「超时信号」合成一个。
 *
 * 原来模型调用只带 AbortSignal.timeout(90s)：外部取消（工具被宿主掐断、
 * 页面关闭、用户改主意）传不进去，用户已经放弃后 LLM 还在后台烧满 90s。
 *
 * @param {AbortSignal|null|undefined} signal - 外部取消信号
 * @param {number} ms - 超时毫秒
 * @returns {AbortSignal|undefined}
 */
export function combineSignals(signal, ms) {
  const hasSignal = typeof AbortSignal !== 'undefined';
  const timeout = hasSignal && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(ms) : null;
  if (!signal) return timeout || undefined;
  if (hasSignal && typeof AbortSignal.any === 'function') {
    try {
      return AbortSignal.any([signal, timeout].filter(Boolean));
    } catch {
      /* 老实现异常 → 退回单信号 */
    }
  }
  return timeout || signal;
}

/**
 * 读缓存（过期即删）。
 * @param {string} key
 * @returns {object|null}
 */
export function readCache(key) {
  const hit = enhanceCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    enhanceCache.delete(key);
    return null;
  }
  return hit.result;
}

/**
 * 写缓存（超出容量时淘汰最旧的一条）。
 * @param {string} key
 * @param {object} result
 */
export function writeCache(key, result) {
  if (enhanceCache.size >= CACHE_MAX_ENTRIES) {
    const oldest = enhanceCache.keys().next();
    if (!oldest.done) enhanceCache.delete(oldest.value);
  }
  enhanceCache.set(key, { at: Date.now(), result });
}

/**
 * 解析本次调用要用的宿主 provider/model。
 * - follow（默认）：跟随对话框当前选择（agentDefaultModel.currentSelection）。
 * - host：用户在设置面板里挑的宿主模型（provider/model 显式给定）。
 * @returns {{provider:string,model:string}}
 */
function resolveProviderModel(ctx, selection) {
  if (selection && selection.kind === 'host' && selection.provider && selection.model) {
    return { provider: selection.provider, model: selection.model };
  }
  const current = (ctx.get?.('agentDefaultModel') || ctx.agentDefaultModel)?.currentSelection?.();
  return { provider: current?.provider || '', model: current?.model || '' };
}

/**
 * 单次 LLM 调用：prepareCall + call.stream（dsh-warm 已验证形态）。
 * 模型默认跟随 agentDefaultModel.currentSelection()，凭据来自宿主配置。
 * @returns {Promise<string>} 模型输出文本
 */
async function callLLM(ctx, prompt, signal, selection, budgetMs) {
  const llm = ctx.get?.('llm') || ctx.llm;
  const { provider, model } = resolveProviderModel(ctx, selection);
  if (!llm || !provider || !model) {
    throw new HttpError(502, '没有可用的文本模型（provider=' + String(provider || '无') + ' model=' + String(model || '无') + '）。请到「设置 → 模型」确认付费模型已配置。');
  }

  // 单轮超时不得超过剩余总预算；外部取消信号一并交给宿主模型管道
  const timeoutMs = Math.max(1000, Math.min(CALL_TIMEOUT_MS, budgetMs || CALL_TIMEOUT_MS));
  let call;
  try {
    call = await llm.prepareCall(
      { provider, model, maxTokens: MAX_TOKENS },
      combineSignals(signal, timeoutMs),
    );
  } catch (err) {
    if (signal?.aborted) throw new HttpError(499, '模型调用已取消');
    throw new HttpError(502, '模型准备失败：' + (err?.message || String(err)));
  }

  let text = '';
  try {
    for await (const chunk of call.stream({
      ...call.config,
      system: PO_META.LLM_META_PROMPT,
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }], source: { kind: 'prompt-optimizer' } }],
    })) {
      if (signal?.aborted) break;
      if (chunk.type === 'text-delta') text += chunk.text;
      else if (chunk.type === 'finish' && ['error', 'aborted'].includes(chunk.reason?.kind)) {
        throw new Error(chunk.reason?.failure?.message || '模型调用失败');
      }
    }
  } catch (err) {
    if (signal?.aborted) throw new HttpError(499, '模型调用已取消');
    throw new HttpError(502, '模型调用失败（' + provider + '/' + model + '）：' + (err?.message || String(err)));
  }
  if (!text.trim()) throw new HttpError(502, '模型返回空响应');
  return text;
}

// ================================================================
// 自定义模型（OpenAI 兼容端点）：宿主直连，浏览器零 key、零 CORS
// ================================================================

/** 拼出 chat/completions 端点：用户既可能填 base，也可能直接填完整 endpoint。 */
function customEndpoint(baseUrl) {
  const base = String(baseUrl ?? '').trim().replace(/\/+$/, '');
  if (!base) return '';
  if (/\/chat\/completions$/.test(base)) return base;
  return base + '/chat/completions';
}

/** 从 OpenAI 兼容响应里取文本（content 可能是字符串或分段数组）。 */
function extractCompletionText(data) {
  const choice = data?.choices?.[0];
  const content = choice?.message?.content ?? choice?.text ?? '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : part?.text || ''))
      .join('');
  }
  return '';
}

/** 统一超时 + 外部取消的 fetch 包装（宿主 Node/Electron 有全局 fetch）。 */
async function fetchWithTimeout(url, init, timeoutMs, outerSignal) {
  if (typeof globalThis.fetch !== 'function') {
    throw new HttpError(500, '当前宿主不支持 HTTP 代理（无 fetch），自定义模型不可用');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
  const onAbort = () => controller.abort(outerSignal?.reason);
  outerSignal?.addEventListener?.('abort', onAbort, { once: true });
  try {
    return await globalThis.fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    outerSignal?.removeEventListener?.('abort', onAbort);
  }
}

/** 读错误响应体（截断，避免把整页 HTML 灌进日志）。 */
async function readErrorSnippet(res) {
  try {
    const text = await res.text();
    return String(text || '').slice(0, 300);
  } catch {
    return '';
  }
}

/**
 * 自定义模型单次调用：OpenAI 兼容 chat/completions。
 * @param {{baseUrl:string,apiKey:string,model:string}} custom
 * @returns {Promise<string>} 模型输出文本
 */
async function callCustomLLM(custom, prompt, signal, budgetMs) {
  const endpoint = customEndpoint(custom?.baseUrl);
  if (!endpoint) throw new HttpError(400, '自定义模型缺少 Base URL');
  const model = String(custom?.model ?? '').trim();
  if (!model) throw new HttpError(400, '自定义模型缺少模型 ID');
  const apiKey = String(custom?.apiKey ?? '').trim();

  // 单轮超时不得超过剩余总预算
  const timeoutMs = Math.max(1000, Math.min(CUSTOM_TIMEOUT_MS, budgetMs || CUSTOM_TIMEOUT_MS));
  let res;
  try {
    res = await fetchWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: PO_META.LLM_META_PROMPT },
            { role: 'user', content: prompt },
          ],
          max_tokens: MAX_TOKENS,
          stream: false,
        }),
      },
      timeoutMs,
      signal,
    );
  } catch (err) {
    if (signal?.aborted) throw new HttpError(499, '自定义模型调用已取消');
    if (err?.name === 'AbortError') throw new HttpError(504, '自定义模型调用超时（' + timeoutMs / 1000 + 's）');
    throw new HttpError(502, '自定义模型连接失败：' + (err?.message || String(err)));
  }

  if (!res.ok) {
    const snippet = await readErrorSnippet(res);
    throw new HttpError(502, `自定义模型返回 ${res.status}${snippet ? '：' + snippet : ''}`);
  }

  let data;
  try {
    data = await res.json();
  } catch {
    throw new HttpError(502, '自定义模型返回的不是合法 JSON');
  }
  const text = extractCompletionText(data);
  if (!text.trim()) throw new HttpError(502, '自定义模型返回空响应');
  return text;
}

/**
 * 按 selection 分派到宿主模型或自定义模型。
 * @param {object|null} selection - {kind:'follow'|'host'|'custom', ...}
 */
async function callSelected(ctx, prompt, signal, selection, budgetMs) {
  if (selection && selection.kind === 'custom' && selection.custom) {
    return callCustomLLM(selection.custom, prompt, signal, budgetMs);
  }
  return callLLM(ctx, prompt, signal, selection, budgetMs);
}

/**
 * 迭代收敛优化：按草稿长度给轮次预算，score ≥ THRESHOLD 提前终止。
 * @param {object|null} [selection] - {kind:'follow'|'host'|'custom'}；缺省跟随对话框
 * @returns {{ optimized: string, score: number, iterations: number, errors: string[] }}
 */
async function iterativeOptimize(ctx, originalText, signal, context, selection) {
  const errors = [];
  const candidates = [];
  let current = originalText;
  let iterations = 0;

  // 尾部窗口上下文只在首轮参与场景推断；后续轮次是对草稿自身的收敛优化
  const firstInput = buildContextPrompt(originalText, context);
  const budget = iterationBudget(originalText);
  // 整体时间预算：多轮共享同一个 deadline，避免长草稿把工具/客户端超时先耗尽
  const deadline = Date.now() + TOTAL_TIMEOUT_MS;
  for (let i = 0; i < budget; i++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      errors.push('增强超时：整体时间预算 ' + TOTAL_TIMEOUT_MS / 1000 + 's 已用尽');
      break;
    }
    iterations += 1;
    try {
      current = await callSelected(ctx, i === 0 ? firstInput : current, signal, selection, remaining);
    } catch (e) {
      errors.push(String(e?.message || e));
      break;
    }
    candidates.push(current);
    const { total } = PO_EVALUATOR.evaluatePrompt(current, originalText);
    if (total >= THRESHOLD) break;
  }

  // 以「原文自己的评分」为基线择优：明显更差的稿不采纳（见 selectBestText）
  const best = selectBestText(originalText, candidates);
  return { optimized: best.text, score: best.score, iterations, errors, improved: best.improved };
}

/**
 * 带缓存的优化入口：5 分钟内同一草稿直接复用上次结果，不产生 LLM 调用。
 * HTTP 路由与 Agent 工具通道共用这一条路径。
 * @param {object} ctx
 * @param {string} text
 * @param {string} context
 * @param {object|null} selection
 * @param {AbortSignal} [signal]
 * @returns {Promise<{ optimized:string, score:number, iterations:number, errors:string[], cached:boolean }>}
 */
async function optimizeWithCache(ctx, text, context, selection, signal) {
  // 缓存键纳入「本次实际使用的模型」：换模型后不再命中旧模型的缓存
  const key = cacheKeyFor(text, context, selection, modelFingerprint(ctx, selection));
  const hit = readCache(key);
  if (hit) return { ...hit, cached: true };
  const result = await iterativeOptimize(ctx, text, signal, context, selection);
  // 只有成功产出才入缓存：带 errors 的失败结果不该被复用
  if (!result.errors.length) writeCache(key, result);
  return { ...result, cached: false };
}

// ================================================================
// 宿主模型清单 + 自定义模型连通性测试
// ================================================================

/**
 * 列宿主已注册 provider 的模型清单（供设置面板下拉）。
 * 单个 provider 取清单失败不影响其它 provider（跳过即可）。
 * @returns {Promise<Array<{id:string,provider:string,name:string}>>}
 */
async function listHostModels(ctx) {
  const llm = ctx.get?.('llm') || ctx.llm;
  if (!llm || typeof llm.listProviders !== 'function') return [];
  let providers = [];
  try {
    providers = llm.listProviders() || [];
  } catch {
    return [];
  }
  const out = [];
  for (const p of providers) {
    const providerId = typeof p === 'string' ? p : p?.id;
    if (!providerId || typeof llm.listModels !== 'function') continue;
    try {
      const models = await llm.listModels(providerId);
      for (const m of models || []) {
        const id = typeof m === 'string' ? m : m?.id;
        if (!id) continue;
        out.push({
          id: `host:${providerId}::${id}`,
          provider: providerId,
          name: (typeof m === 'object' && m?.name) || id,
        });
      }
    } catch {
      // 该 provider 取不到清单：跳过（面板会少几项，不整体失败）
    }
  }
  return out;
}

/**
 * 自定义模型连通性测试：发一个 max_tokens=1 的真实 chat/completions。
 * @returns {Promise<{ok:boolean,ms:number,error:string,status?:number}>}
 */
async function testCustomModel(custom, signal) {
  const endpoint = customEndpoint(custom?.baseUrl);
  const t0 = Date.now();
  if (!endpoint) return { ok: false, ms: 0, error: 'Base URL 不能为空' };
  const model = String(custom?.model ?? '').trim();
  if (!model) return { ok: false, ms: 0, error: '模型 ID 不能为空' };
  const apiKey = String(custom?.apiKey ?? '').trim();

  let res;
  try {
    res = await fetchWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: 'ping' }],
          max_tokens: 1,
          stream: false,
        }),
      },
      TEST_TIMEOUT_MS,
      signal,
    );
  } catch (err) {
    const timedOut = err?.name === 'AbortError';
    return {
      ok: false,
      ms: Date.now() - t0,
      error: timedOut
        ? `连接超时（${TEST_TIMEOUT_MS / 1000}s）：请检查 Base URL / 网络 / 代理`
        : '连接失败：' + (err?.message || String(err)),
    };
  }

  if (!res.ok) {
    const snippet = await readErrorSnippet(res);
    const hint = res.status === 401 || res.status === 403
      ? '（鉴权失败：检查 API Key）'
      : res.status === 404
        ? '（404：检查 Base URL 是否需要 /v1 后缀）'
        : '';
    return { ok: false, ms: Date.now() - t0, status: res.status, error: `HTTP ${res.status}${hint}${snippet ? '：' + snippet : ''}` };
  }

  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!data) return { ok: false, ms: Date.now() - t0, error: '返回不是合法 JSON' };
  return { ok: true, ms: Date.now() - t0, error: '' };
}

// ================================================================
// Cordis service + typertRemote marker（Gateway SRC fallback 自动发现）
// ================================================================

/**
 * 提示词优化器 Cordis service。
 * Gateway SRC fallback 反射 `typertRemote` marker 自动生成 InvocationDescriptor，
 * Client 经 ctx.remote.po.enhance(text, signal) 调用宿主 LLM 迭代收敛引擎。
 */
const PromptOptimizerService = class {
  constructor(ctx) {
    this.ctx = ctx;
  }

  /**
   * LLM 迭代收敛优化。
   * @param {string} text - 用户原始提示词
   * @param {AbortSignal} [signal] - 取消信号（可选，最后参数）
   * @returns {Promise<{optimized:string,score:number,iterations:number,errors:string[]}>}
   */
  async enhance(text, signal, context) {
    const trimmed = String(text ?? '').trim();
    if (!trimmed) throw new Error('text must be a non-empty string');
    if (signal?.aborted) throw new Error('aborted');
    const ctxText = String(context ?? '').trim().slice(0, MAX_CONTEXT_CHARS);
    const result = await optimizeWithCache(this.ctx, trimmed, ctxText, null, signal);
    return result;
  }

  /** typertRemote marker：Gateway SRC fallback 反射此字段自动发现方法。 */
  get typertRemote() {
    return {
      namespace: 'po',
      methods: [
        { exportName: 'enhance', invocation: { kind: 'direct' } },
      ],
    };
  }
};

// ================================================================
// 工具定义 + HTTP 路由 + apply
// ================================================================

/**
 * 构造远程工具定义（Agent 侧经 ctx.tools.register 调用）。
 * @param {import('cordis').Context} ctx
 */
function buildEnhanceTool(ctx) {
  return {
    name: 'prompt-optimizer.enhance',
    description:
      '提示词增强：接收用户原始提示词，经宿主 LLM 迭代收敛优化（补结构、去虚词、强化动词、指定输出格式），' +
      '返回优化后文本与质量评分。失败时由 Client 侧本地规则兜底。',
    parameters: {
      type: 'object',
      properties: {
        text: {
          type: 'string',
          description: '用户原始提示词文本（非空）',
        },
        context: {
          type: 'string',
          description: '可选：最近几条对话消息（尾部窗口），用于推断使用场景；无则省略',
        },
      },
      required: ['text'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          optimized: { type: 'string' },
          score: { type: 'number' },
          iterations: { type: 'integer' },
          errors: { type: 'array', items: { type: 'string' } },
          improved: { type: 'boolean', description: '是否真的产出了优于原文的版本；false = 保留原文' },
        },
        required: ['optimized', 'score', 'iterations', 'errors'],
      },
      render: (_args, value) => [
        {
          type: 'text',
          text:
            (value.improved === false
              ? '提示词优化完成，但没有找到优于原文的版本，已保留原文。\n'
              : `提示词优化完成（迭代 ${value.iterations} 轮，评分 ${Math.round(value.score * 100)}%）。\n`) +
            (value.errors.length ? `警告：${value.errors.join('；')}\n` : '') +
            '优化后文本：\n' + value.optimized,
        },
      ],
    },
    // 必须大于宿主侧总时间预算（100s），否则工具先被掐断、LLM 还在后台空转
    timeoutMs: 110_000,
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const text = String(args?.text ?? '').trim();
      if (!text) throw new Error('text must be a non-empty string');
      exec.signal.throwIfAborted();
      const context = String(args?.context ?? '').trim().slice(0, MAX_CONTEXT_CHARS);
      const result = await optimizeWithCache(ctx, text, context, null, exec.signal);
      return {
        optimized: result.optimized,
        score: result.score,
        iterations: result.iterations,
        errors: result.errors,
        improved: result.improved,
      };
    },
  };
}

/**
 * 解析请求里的模型选择。
 * - 空 / 'follow' → 跟随对话框
 * - 'host:<provider>::<model>' → 宿主已配置模型
 * - 'custom:<id>' + body.custom → 自定义模型（baseUrl/apiKey/model 由客户端带来）
 * @returns {{kind:'follow'|'host'|'custom', provider?:string, model?:string, custom?:object}}
 */
function parseSelection(body) {
  const raw = String(body?.model ?? '').trim();
  if (!raw || raw === 'follow') return { kind: 'follow' };
  if (raw.startsWith('host:')) {
    const rest = raw.slice('host:'.length);
    const idx = rest.indexOf('::');
    if (idx <= 0) return { kind: 'follow' };
    const provider = rest.slice(0, idx);
    const model = rest.slice(idx + 2);
    if (!provider || !model) return { kind: 'follow' };
    return { kind: 'host', provider, model };
  }
  if (raw.startsWith('custom:')) {
    const custom = body?.custom && typeof body.custom === 'object' ? body.custom : null;
    const baseUrl = String(custom?.baseUrl ?? '').trim();
    const model = String(custom?.model ?? '').trim();
    if (!baseUrl || !model) return { kind: 'follow' };
    return { kind: 'custom', custom: { baseUrl, apiKey: String(custom?.apiKey ?? ''), model } };
  }
  return { kind: 'follow' };
}

/**
 * 同源 HTTP 路由：
 * - GET  /prompt-optimizer/models       → 宿主模型清单
 * - POST /prompt-optimizer/test-model   → 自定义模型连通性测试
 * - POST /prompt-optimizer/enhance      → 优化结果（可指定模型）
 * 鉴权经 connection.requestRejection（同源校验，拒绝跨站）。
 */
export function buildRoute(ctx) {
  async function route(req, res) {
    const url = new URL(req.url || '/', 'http://local');
    // 兼容两种注入形态：handler 可能收到完整路径或前缀后的剩余路径
    const pathname = url.pathname.replace(/^\/prompt-optimizer/, '') || '/';

    // ---- 宿主模型清单 ----
    if (pathname === '/models') {
      if (req.method !== 'GET') throw new HttpError(405, '不支持的方法');
      const models = await listHostModels(ctx);
      return json(res, 200, { ok: true, models });
    }

    // ---- 自定义模型连通性测试 ----
    if (pathname === '/test-model') {
      if (req.method !== 'POST') throw new HttpError(405, '不支持的方法');
      const body = await readJson(req);
      const custom = body?.custom && typeof body.custom === 'object' ? body.custom : body;
      const result = await testCustomModel(custom, req.signal ?? undefined);
      return json(res, 200, result);
    }

    if (pathname !== '/enhance') throw new HttpError(404, '未知接口');
    if (req.method !== 'POST') throw new HttpError(405, '不支持的方法');
    const body = await readJson(req);
    const text = String(body?.text ?? '').trim();
    if (!text) throw new HttpError(400, '缺少 text 字段');
    if (text.length > 20000) throw new HttpError(413, '文本过长（上限 20000 字）');
    const context = String(body?.context ?? '').trim().slice(0, MAX_CONTEXT_CHARS);
    const selection = parseSelection(body);
    const result = await optimizeWithCache(ctx, text, context, selection, req.signal ?? undefined);
    return json(res, 200, { ok: true, ...result, contextUsed: Boolean(context), source: result.cached ? 'cache' : selection.kind === 'custom' ? 'custom' : 'llm' });
  }

  return route;
}

/**
 * 插件入口：
 * - 注册 Agent 工具 prompt-optimizer.enhance（ctx.tools.register）。
 * - 提供 PromptOptimizerService Cordis service（ctx.provide）+ typertRemote marker。
 * - 注册同源 HTTP 前缀路由 /prompt-optimizer（webServer.register），
 *   client.js 按钮经 fetch('/prompt-optimizer/enhance') 调宿主 LLM。
 * 全部登记在 ctx.effect 内，随插件卸载清理。
 */
export function apply(ctx) {
  const route = buildRoute(ctx);
  return ctx.effect(function* () {
    yield ctx.tools.register(buildEnhanceTool(ctx));
    // 提供 Cordis service（Gateway 反射 typertRemote 自动发现）
    const service = new PromptOptimizerService(ctx);
    yield ctx.provide('promptOptimizer', service);
    // 同源 HTTP 路由（浏览器按钮 → 宿主 LLM）
    yield ctx.effect(
      () =>
        ctx.webServer.register({
          kind: 'prefix',
          path: '/prompt-optimizer',
          handler: async (req, res) => {
            try {
              const connection = ctx.get?.('connection') || ctx.connection;
              if (typeof connection?.requestRejection === 'function') {
                const rejection = connection.requestRejection({ headers: req.headers });
                if (rejection) return json(res, rejection, { ok: false, error: '未授权' });
              }
              await route(req, res);
            } catch (error) {
              if (res.headersSent) return res.end();
              const status = error instanceof HttpError ? error.status : 500;
              json(res, status, { ok: false, error: error?.message || String(error) });
            }
          },
        }),
      'prompt-optimizer: /prompt-optimizer routes',
    );
  }, 'prompt-optimizer');
}

export default { name, inject, apply };
