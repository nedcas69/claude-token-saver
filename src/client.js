// @ts-check
// Calls a free model with automatic fallback: if one model is rate-limited,
// broken or too small for the prompt, the next best one is tried.
import { getProvider, authHeaders } from './providers.js';
import { getCatalog, fetchWithTimeout } from './catalog.js';
import { rankCandidates } from './router.js';
import { recordSuccess, recordFailure } from './stats.js';
import { loadUserConfig } from './config.js';

const MAX_ATTEMPTS = 7;

export class ProviderError extends Error {
  /** @param {string} message @param {'rate'|'daily'|'auth'|'model'|'size'|'server'} kind @param {number=} retryAfterMs */
  constructor(message, kind, retryAfterMs) {
    super(message);
    this.kind = kind;
    this.retryAfterMs = retryAfterMs;
  }
}

export const estimateTokens = (text) => Math.ceil(String(text).length / 3.6);

/** @returns {'rate'|'daily'|'auth'|'model'|'size'|'server'} */
function classify(status, body) {
  const b = body.toLowerCase();
  // Gemini answers 429 "limit: 0" for models that are not in the free tier at all.
  if (/limit:\s*0\b|not available (?:on|in) (?:the )?free tier/.test(b)) return 'model';
  if (status === 402) return 'auth'; // needs billing/subscription: skip provider for a while
  if (status === 413 || /context length|context_length|too many tokens|maximum context|request too large|reduce the length|tokens per minute|\btpm\b/.test(b)) {
    return 'size';
  }
  if (status === 429 || /rate limit|quota|resource_exhausted|too many requests/.test(b)) {
    return /per[- ]day|daily|requests per day|\brpd\b|free-models-per-day|exhausted your/.test(b) ? 'daily' : 'rate';
  }
  if (status === 401) return 'auth';
  if (status === 400 || status === 403 || status === 404 || status === 422) return 'model';
  return 'server';
}

function rateHeaders(headers) {
  const out = {};
  headers.forEach((v, k) => {
    if (/ratelimit|rate-limit/i.test(k)) out[k] = v;
  });
  return out;
}

function stripThinking(text) {
  return String(text || '').replace(/<think>[\s\S]*?<\/think>\s*/gi, '').trim();
}

/**
 * One request to one model.
 * @returns {Promise<{text:string, usage:{in:number,out:number}, ms:number}>}
 */
export async function chatOnce({ provider, model, messages, maxTokens = 8192, temperature = 0.2, timeoutMs }) {
  const p = getProvider(provider);
  if (!p) throw new ProviderError(`unknown provider ${provider}`, 'model');
  const cfg = loadUserConfig();
  const started = Date.now();
  const body = { model, messages, temperature, max_tokens: maxTokens };
  let res;
  try {
    res = await fetchWithTimeout(
      `${p.baseUrl}/chat/completions`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders(p) },
        body: JSON.stringify(body),
      },
      timeoutMs || cfg.timeoutMs || 180_000,
    );
  } catch (e) {
    throw new ProviderError(`network/timeout: ${e && e.message ? e.message : e}`, 'server');
  }
  const raw = await res.text();
  if (!res.ok) {
    const kind = classify(res.status, raw);
    const ra = Number(res.headers.get('retry-after'));
    const retryMs = Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 3600_000) : undefined;
    throw new ProviderError(`HTTP ${res.status}: ${raw.slice(0, 240)}`, kind, retryMs);
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new ProviderError(`invalid JSON: ${raw.slice(0, 120)}`, 'server');
  }
  if (data.error) {
    const msg = typeof data.error === 'string' ? data.error : JSON.stringify(data.error);
    throw new ProviderError(msg.slice(0, 240), classify(Number(data.error.code) || 500, msg));
  }
  const choice = data.choices && data.choices[0];
  const text = stripThinking(choice && choice.message ? choice.message.content : '');
  if (!text) throw new ProviderError('empty response', 'server');
  const ms = Date.now() - started;
  recordSuccess(provider, model, ms, rateHeaders(res.headers));
  return {
    text,
    usage: { in: data.usage?.prompt_tokens || 0, out: data.usage?.completion_tokens || 0 },
    ms,
  };
}

/**
 * Best free model for `kind`, with fallback across models and providers.
 * @param {{kind?:string, messages:any[], maxTokens?:number, temperature?:number, pin?:string, avoidFamily?:string, preferProvider?:string, exclude?:Set<string>}} opts
 */
export async function complete(opts) {
  const catalog = await getCatalog();
  const promptChars = opts.messages.map((m) => m.content).join('\n').length;
  const needTokens = Math.ceil(promptChars / 3.6) + (opts.maxTokens || 8192);
  const candidates = rankCandidates(catalog, {
    kind: opts.kind,
    needTokens,
    promptTokens: Math.ceil(promptChars / 3.6),
    pin: opts.pin,
    avoidFamily: opts.avoidFamily,
    preferProvider: opts.preferProvider,
    exclude: opts.exclude,
  });
  if (!candidates.length) throw new Error(noModelsMessage(catalog));

  const tried = [];
  for (const c of candidates.slice(0, MAX_ATTEMPTS)) {
    let maxTokens = opts.maxTokens || 8192;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await chatOnce({ provider: c.provider, model: c.model, messages: opts.messages, maxTokens, temperature: opts.temperature });
        return { ...r, provider: c.provider, model: c.model, tried };
      } catch (e) {
        const err = e instanceof ProviderError ? e : new ProviderError(String(e), 'server');
        // Some providers reject a large max_tokens: retry once with a smaller one.
        if (attempt === 0 && err.kind === 'model' && /max_tokens|max_completion_tokens|maximum.*tokens/i.test(err.message)) {
          maxTokens = 4096;
          continue;
        }
        recordFailure(c.provider, c.model, { kind: err.kind, retryAfterMs: err.retryAfterMs, message: err.message });
        tried.push(`${c.provider}/${c.model} → ${err.kind}: ${err.message.slice(0, 120)}`);
        break;
      }
    }
  }
  throw new Error(`All tried free models failed:\n- ${tried.join('\n- ')}`);
}

function noModelsMessage(catalog) {
  const configured = Object.entries(catalog.providers || {}).filter(([, v]) => v.configured);
  if (!configured.length) {
    return 'No free API keys configured. Run `npx -y github:nedcas69/claude-token-saver init` and add at least one key to ~/.claude-token-saver/keys.env.';
  }
  const errs = configured.filter(([, v]) => !v.ok).map(([k, v]) => `${k}: ${v.error}`);
  return `No free model is available right now (all rate-limited, too small for this prompt, or failing).${errs.length ? `\nProvider errors:\n- ${errs.join('\n- ')}` : ''}\nDo the task yourself, or retry later.`;
}
