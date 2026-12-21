// llm-engine.js — LLM 增强引擎 + 迭代收敛（V2 Chunk 3）
// 零依赖（fetch 由调用方注入），ESM，Node + 浏览器均可加载。
// 设计：createLLMEngine({ fetchImpl, model, baseUrl, maxIterations, threshold })
//   - fetchImpl: 可注入的 fetch 函数（便于打桩自测）
//   - 每轮调用 LLM 改写 → evaluatePrompt 打分 → 达到 threshold 终止
//   - 错误降级：LLM 调用失败时返回原引擎结果 + 错误信息

import { evaluatePrompt, compareToBaseline, SCORE_TOLERANCE } from './evaluator.js';
import { LLM_META_PROMPT } from './meta-prompt.js';

// 评分容差来自评估器（唯一事实来源）：宿主引擎（index.js）、本引擎与客户端兜底
// 三处择优共用同一把尺子，避免口径漂移。

// Meta-prompt 来自 meta-prompt.js（唯一事实来源）。
// 早期这里有一份独立的 V2 版本，它要求「用【角色】等标签分节」，与生产版
// 「禁止使用【角色】等标签分节」正好相反——同一产品两套相反指令，谁跑到算谁的。
const META_PROMPT = LLM_META_PROMPT;

export class LLMEngineError extends Error {
  constructor(message, cause) {
    super(message);
    this.name = 'LLMEngineError';
    this.cause = cause;
  }
}

export function createLLMEngine(config = {}) {
  const {
    fetchImpl,
    model = 'deepseek-chat',
    baseUrl = 'https://api.deepseek.com/v1',
    maxIterations = 3,
    threshold = 0.85,
    temperature = 0.3,
  } = config;

  if (!fetchImpl) {
    throw new LLMEngineError('createLLMEngine: fetchImpl is required');
  }

  /**
   * 调用 LLM 改写提示词（单轮）
   * @param {string} userPrompt - 用户原始提示词
   * @returns {Promise<string>} LLM 返回的优化后文本
   */
  async function callLLM(userPrompt) {
    const res = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: META_PROMPT },
          { role: 'user', content: userPrompt },
        ],
        temperature,
        max_tokens: 2048,
      }),
    });
    if (!res.ok) {
      throw new LLMEngineError(`LLM API error: ${res.status} ${res.statusText}`);
    }
    const data = await res.json();
    const text = data?.choices?.[0]?.message?.content;
    // 严格守卫：content 必须是非空字符串（数组/空白/缺失都视为空响应，
    // 否则非字符串会流入 evaluatePrompt 的 text.match 崩溃）。
    if (typeof text !== 'string' || !text.trim()) {
      throw new LLMEngineError('LLM API returned empty response');
    }
    return text;
  }

  /**
   * 迭代收敛：每轮 LLM 改写 + 评估，达到阈值或最大轮数时终止
   * @param {string} originalText - 用户原始提示词
   * @returns {Promise<{ optimized: string, iterations: number, score: number, errors: string[] }>}
   */
  async function optimize(originalText) {
    const errors = [];
    let current = originalText;
    let bestText = originalText; // 历史最优文本：劣化轮不得覆盖更优轮
    // 基线是「原文自己的评分」：原来从 0 起算，只要 LLM 稿 > 0 分就会被采纳，
    // 哪怕它比原文还差 —— 与宿主引擎（index.js selectBestText）语义对齐。
    const baseScore = evaluatePrompt(originalText, originalText).total;
    let bestScore = baseScore;
    let improved = false;
    let iterations = 0;

    for (let i = 0; i < maxIterations; i++) {
      iterations++;
      try {
        current = await callLLM(current);
      } catch (err) {
        errors.push(String(err.message || err));
        break; // 降级：保留历史最优结果
      }

      const cmp = compareToBaseline(current, originalText, SCORE_TOLERANCE);
      const total = cmp.score;
      // 明显劣于原文 → 不采纳（保护用户原稿）；噪声级差异视为等价
      if (cmp.acceptable && (!improved || total > bestScore)) {
        bestScore = total;
        bestText = current;
        improved = true;
      }

      if (total >= threshold) {
        break; // 收敛
      }
    }

    return {
      optimized: bestText,
      iterations,
      score: bestScore,
      errors,
      improved,
    };
  }

  return { optimize, callLLM, model, baseUrl, maxIterations, threshold };
}

export default createLLMEngine;

// ===== 多策略并行（V2 Chunk 5）=====

/**
 * 变体引擎：并行生成 2 个不同温度的改写，各跑 1 轮迭代（控成本）
 * @param {object} config - 同 createLLMEngine + { temperatures?: number[] }
 * @returns {Promise<{ variants: Array<{ text: string, score: number, temperature: number, errors: string[] }> }>}
 */
export function createVariantEngine(config = {}) {
  const { fetchImpl, model, baseUrl, maxIterations = 1, threshold, temperatures = [0.2, 0.7] } = config;
  if (!fetchImpl) throw new LLMEngineError('createVariantEngine: fetchImpl is required');

  async function generateVariants(originalText) {
    const results = await Promise.all(
      temperatures.map(async (temp) => {
        const vEngine = createLLMEngine({ fetchImpl, model, baseUrl, maxIterations, threshold, temperature: temp });
        try {
          const r = await vEngine.optimize(originalText);
          const { total } = evaluatePrompt(r.optimized, originalText);
          return { text: r.optimized, score: total, temperature: temp, errors: r.errors };
        } catch (err) {
          return { text: originalText, score: 0, temperature: temp, errors: [String(err.message || err)] };
        }
      })
    );
    return { variants: results };
  }

  return { generateVariants, temperatures };
}

