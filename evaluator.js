// evaluator.js — 纯本地提示词质量评估（V2 Chunk 2）
// 零依赖，ESM，Node + 浏览器均可加载。
// 5 metric × 权重 → total (0-1, 4dp)

export const METRIC_WEIGHTS = {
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

export function evaluatePrompt(optimized, original = '') {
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
export const SCORE_TOLERANCE = 0.01;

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
export function compareToBaseline(candidateText, originalText, tolerance = SCORE_TOLERANCE) {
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

