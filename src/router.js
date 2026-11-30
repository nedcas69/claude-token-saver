// @ts-check
// Picks the best free model for a kind of task. Model names change all the
// time, so instead of a fixed list this scores names by family, version,
// size and specialty, then adjusts by live health stats.
import { isBlocked, modelStats, providerStats } from './stats.js';
import { loadUserConfig } from './config.js';

export const KINDS = ['code', 'text', 'summarize', 'review', 'reasoning', 'general'];

/** [pattern, score(match)] — higher is stronger. Version numbers push newer models up. */
const FAMILIES = [
  [/gemini-(\d+(?:\.\d+)?)-pro/, (m) => 34 + Number(m[1]) * 5],
  [/gemini-(\d+(?:\.\d+)?)-flash-lite/, (m) => 10 + Number(m[1]) * 4],
  [/gemini-(\d+(?:\.\d+)?)-flash/, (m) => 22 + Number(m[1]) * 5],
  [/deepseek[-_/.]?(?:r\d|v\d|chat|reasoner)/, () => 40],
  [/kimi-k\d|moonshot/, () => 40],
  [/qwen-?(\d+(?:\.\d+)?)/, (m) => 20 + Number(m[1]) * 4],
  [/qwq/, () => 30],
  [/gpt-oss-120b/, () => 34],
  [/gpt-oss-20b/, () => 20],
  [/gpt-(\d+(?:\.\d+)?)/, (m) => 18 + Number(m[1]) * 4],
  [/(?:^|[/-])o[34](?:-|$)/, () => 32],
  [/glm-?(\d+(?:\.\d+)?)/, (m) => 18 + Number(m[1]) * 4],
  [/minimax-?m\d/, () => 34],
  [/llama-?(\d+(?:\.\d+)?)/, (m) => 8 + Number(m[1]) * 4],
  [/mistral-large|mistral-medium|magistral-medium|devstral|codestral/, () => 28],
  [/grok-(\d+)/, (m) => 20 + Number(m[1]) * 4],
  [/nemotron/, () => 24],
  [/gemma-?(\d+)/, (m) => 4 + Number(m[1]) * 3],
  [/phi-?(\d+)/, (m) => 4 + Number(m[1]) * 2],
];

const KIND_BONUS = {
  code: [[/coder|codestral|devstral/, 18], [/kimi|deepseek|glm|qwen-?3|gpt-oss|minimax|gpt-[45]|grok/, 8]],
  reasoning: [[/r1|reasoner|think|magistral|qwq|(?:^|[/-])o[34](?:-|$)|gpt-oss/, 12], [/deepseek|kimi|gpt-5|gemini-\d+(?:\.\d+)?-pro/, 6]],
  review: [[/r1|reasoner|think|gpt-oss|gemini-\d+(?:\.\d+)?-pro|kimi|deepseek/, 8], [/coder/, 4]],
  summarize: [[/gemini/, 10]],
  text: [[/gemini|gpt-[45]|kimi|deepseek|qwen-?3|mistral-(large|medium)/, 6]],
  general: [],
};

const FRONTIER = /gemini-\d|gpt-\d|kimi|deepseek|glm-\d|minimax|claude|grok-\d|mistral-(large|medium)|magistral-medium/;

const SMALL =/(?:^|[-_/:])(mini|nano|lite|tiny|small|instant|micro)(?:$|[-_/:])|[-_](?:0\.5|1|1\.5|2|3|4|7|8|9)b\b/;

/** Family name used to make sure a reviewer is a *different* model family. */
export function familyOf(model) {
  const s = model.toLowerCase();
  const m = s.match(/(gemini|gemma|deepseek|kimi|qwen|qwq|gpt|glm|minimax|llama|mistral|codestral|devstral|magistral|grok|nemotron|phi|claude)/);
  if (!m) return s.split(/[/:-]/).filter(Boolean).slice(-1)[0] || s;
  const f = m[1];
  if (f === 'qwq') return 'qwen';
  if (['codestral', 'devstral', 'magistral'].includes(f)) return 'mistral';
  return f;
}

export function scoreModel(modelId, kind = 'general', ctx = null) {
  const s = modelId.toLowerCase();
  let score = 10;
  for (const [re, fn] of FAMILIES) {
    const m = s.match(re);
    if (m) score = Math.max(score, fn(m));
  }
  const sizes = [...s.matchAll(/(\d+(?:\.\d+)?)b(?![a-z])/g)].map((m) => Number(m[1])).filter((n) => n > 0 && n < 5000);
  if (sizes.length) score += Math.min(20, Math.log2(Math.max(...sizes)) * 3);
  // Hosted frontier models don't put their size in the name; don't punish them for it.
  else if (FRONTIER.test(s)) score += 14;
  if (SMALL.test(s)) score -= 12;
  if (/preview|exp(?:erimental)?\b/.test(s)) score -= 2;
  for (const [re, bonus] of KIND_BONUS[kind] || []) if (re.test(s)) score += bonus;
  if (ctx) {
    const ctxBonus = Math.max(0, Math.log2(ctx / 32_000) * 3);
    score += kind === 'summarize' ? Math.min(15, ctxBonus * 1.5) : Math.min(8, ctxBonus);
  }
  return Math.round(score * 10) / 10;
}

/**
 * Ranked [{provider, model, ctx, score}] for a task.
 * @param {any} catalog
 * @param {{kind?:string, needTokens?:number, promptTokens?:number, pin?:string, avoidFamily?:string, preferProvider?:string, exclude?:Set<string>}} opts
 */
export function rankCandidates(catalog, opts = {}) {
  const kind = opts.kind || 'general';
  const cfg = loadUserConfig();
  const pin = opts.pin || (cfg.pin && cfg.pin[kind]) || '';
  const out = [];
  for (const [provider, info] of Object.entries(catalog.providers || {})) {
    if (!info || !info.ok) continue;
    for (const m of info.models || []) {
      const full = `${provider}/${m.id}`;
      if (opts.exclude && opts.exclude.has(full)) continue;
      if (isBlocked(provider, m.id)) continue;
      if (opts.needTokens && m.ctx && m.ctx < opts.needTokens * 1.15) continue;
      // Skip providers whose tokens-per-minute cap is smaller than this prompt (e.g. Groq free: 6-12k TPM).
      const tpm = Number(providerStats(provider)?.rateLimits?.['x-ratelimit-limit-tokens']);
      if (opts.promptTokens && tpm > 0 && opts.promptTokens > tpm * 0.85) continue;
      let score = scoreModel(m.id, kind, m.ctx);
      const st = modelStats(provider, m.id);
      if (st) {
        const total = st.ok + st.fail;
        if (total >= 3) score -= 25 * (st.fail / total);
        if (st.ok > 0) score += 2; // proven to work with this key
        if (kind !== 'summarize' && st.avgMs && st.avgMs < 8000) score += 1;
      }
      if (opts.avoidFamily && familyOf(m.id) === opts.avoidFamily) score -= 30;
      if (opts.preferProvider === provider) score += 3;
      if (pin && full.toLowerCase().includes(pin.toLowerCase())) score += 1000;
      out.push({ provider, model: m.id, ctx: m.ctx, score });
    }
  }
  out.sort((a, b) => b.score - a.score);
  return spreadProviders(out);
}

/**
 * Keep the order mostly by score, but avoid trying 6 models of the same
 * provider in a row (if one is rate-limited, its siblings often are too).
 */
function spreadProviders(list) {
  const result = [];
  const pending = [...list];
  let lastProvider = '';
  let streak = 0;
  while (pending.length) {
    let idx = 0;
    if (streak >= 2) {
      const alt = pending.findIndex((c) => c.provider !== lastProvider && c.score > pending[0].score - 15);
      if (alt > 0) idx = alt;
    }
    const [c] = pending.splice(idx, 1);
    streak = c.provider === lastProvider ? streak + 1 : 1;
    lastProvider = c.provider;
    result.push(c);
  }
  return result;
}
