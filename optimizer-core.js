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
export function optimize(text, options = {}) {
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
export const RULE_KEYS = ['structure', 'fillers', 'split', 'advisory', 'verbs', 'delimiters', 'examples', 'format', 'length', 'dedup', 'numbering'];

export default optimize;
