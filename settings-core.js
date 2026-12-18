/**
 * 提示词增强器 · 设置纯逻辑（Node 自测单一事实来源）。
 *
 * client.js 内联同源副本（SETTINGS_CORE_INLINE_BEGIN/END 标记之间），
 * selftest-settings.mjs 对两份实现跑同一组用例并比对结果，保证行为一致。
 *
 * 纯函数 + 注入 storage：浏览器侧传 window.localStorage，Node 侧传内存 stub。
 */

/** localStorage 键（设置） */
export const SETTINGS_KEY = 'prompt-optimizer.settings.v1';
/** localStorage 键（首次右键提示已读标记） */
export const HINT_KEY = 'prompt-optimizer.hint.v1';

export const MIN_CTX_MESSAGES = 0;
export const MAX_CTX_MESSAGES = 10;
export const DEFAULT_CTX_MESSAGES = 4;
export const MAX_CUSTOM_MODELS = 20;

/** 空串 = 跟随对话框当前模型 */
export const MODEL_FOLLOW = '';
export const HOST_MODEL_PREFIX = 'host:';
export const CUSTOM_MODEL_PREFIX = 'custom:';

export const DEFAULT_SETTINGS = Object.freeze({
  model: MODEL_FOLLOW,
  ctxMessages: DEFAULT_CTX_MESSAGES,
  customModels: [],
});

/** 钳位取整；非法值回 fallback。 */
export function clampInt(value, min, max, fallback) {
  const n = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

/** 上下文条数归一化：0–10 整数，非法值回 4。 */
export function normalizeCtxMessages(value) {
  return clampInt(value, MIN_CTX_MESSAGES, MAX_CTX_MESSAGES, DEFAULT_CTX_MESSAGES);
}

/**
 * Base URL 归一化：补 https、去尾斜杠、拆出 base 与是否为完整 endpoint。
 * @returns {{ok:boolean,error:string,url:string,base:string,isEndpoint:boolean}}
 */
export function normalizeBaseUrl(raw) {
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
export function normalizeCustomModel(input, { id } = {}) {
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
export function normalizeCustomModels(list) {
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
export function normalizeSettings(raw) {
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
export function readSettings(storage) {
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
export function writeSettings(storage, settings) {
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
export function hostModelId(provider, model) {
  return `${HOST_MODEL_PREFIX}${String(provider ?? '').trim()}::${String(model ?? '').trim()}`;
}

/** 解析宿主模型 id → {provider, model}；格式不符回 null。 */
export function parseHostModelId(id) {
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
export function customModelId(id) {
  return `${CUSTOM_MODEL_PREFIX}${String(id ?? '').trim()}`;
}

/** 生成自定义模型 id（uuid 优先，回退时间戳随机串）。 */
export function makeCustomId() {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

/** API Key 掩码（只露尾 4 位）。 */
export function maskApiKey(key) {
  const s = String(key ?? '');
  if (!s) return '';
  if (s.length <= 4) return '****';
  return `****${s.slice(-4)}`;
}

/** 在自定义模型列表里按 id 查条目。 */
export function findCustomModel(customModels, id) {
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
export function resolveSelection(settings, { hostModels = [] } = {}) {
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
