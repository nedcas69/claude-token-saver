// @ts-check
// Daily discovery: which free providers are configured, which models each one
// offers today, and what limits the keys report. Cached for the calendar day.
import { PROVIDERS, authHeaders } from './providers.js';
import { CATALOG_FILE, readJson, writeJson, today, loadUserConfig } from './config.js';
import { resetProviderCooldowns } from './stats.js';

// Model ids that are not text chat models (embeddings, audio, images, guards...).
export const NON_CHAT = /(embed|whisper|tts|audio|speech|transcri|guard|moderation|rerank|imagen|image-gen|image-preview|veo|dall-e|stable-diffusion|sdxl|flux|clip|retriev|reward|safety|lyria|aqa|bge-|e5-|parse|ocr|deplot|kosmos|paligemma|vila|neva|fuyu|cosmos|riva|orpheus|playai|-live|native-audio|computer-use|robotics|gemma-3n?-1b|tiny|-image|nano-banana|antigravity|deep-research|genie|decision|customtools|translate|omni)/i;

export async function fetchWithTimeout(url, init = {}, timeoutMs = 20_000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ac.signal });
  } finally {
    clearTimeout(t);
  }
}

async function fetchJson(url, headers) {
  const res = await fetchWithTimeout(url, { headers });
  const body = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${body.slice(0, 200)}`);
  try {
    return JSON.parse(body);
  } catch {
    throw new Error(`model list is not JSON (got "${body.slice(0, 40).trim()}") - a proxy/firewall may be intercepting ${new URL(url).host}`);
  }
}

export function configuredProviders() {
  const disabled = new Set(loadUserConfig().disabledProviders || []);
  return PROVIDERS.filter((p) => process.env[p.env] && !disabled.has(p.id));
}

function keysSignature() {
  return configuredProviders().map((p) => p.id).join(',');
}

async function discover(p) {
  const headers = authHeaders(p);
  try {
    const data = await fetchJson(p.modelsUrl || `${p.baseUrl}/models`, headers);
    const raw = Array.isArray(data) ? data : data.data || data.models || [];
    const exclude = (loadUserConfig().excludeModels || []).map((s) => String(s).toLowerCase());
    const models = raw
      .filter((m) => m && m.id && (!p.keep || p.keep(m)))
      .map((m) => (p.normalize ? p.normalize(m) : { id: String(m.id), ctx: Number(m.context_length || m.context_window) || null }))
      .filter((m) => !NON_CHAT.test(m.id))
      .filter((m) => !exclude.some((x) => m.id.toLowerCase().includes(x)));
    let limits = null;
    if (p.limitsUrl) {
      try {
        const l = await fetchJson(p.limitsUrl, headers);
        limits = l.data || l;
      } catch { /* optional */ }
    }
    return { configured: true, ok: true, count: models.length, models, limits };
  } catch (e) {
    return { configured: true, ok: false, error: String(e && e.message ? e.message : e), models: [] };
  }
}

export async function refreshCatalog() {
  const configured = configuredProviders();
  const entries = await Promise.all(
    PROVIDERS.map(async (p) => [p.id, configured.includes(p) ? await discover(p) : { configured: false, models: [] }]),
  );
  const catalog = {
    date: today(),
    updatedAt: new Date().toISOString(),
    keysSig: keysSignature(),
    providers: Object.fromEntries(entries),
  };
  writeJson(CATALOG_FILE, catalog);
  return catalog;
}

/** @type {Promise<any> | null} */
let inflight = null;

/**
 * Returns today's catalog, refreshing it on the first call of a new day,
 * or when API keys were added/removed since the last refresh.
 */
export async function getCatalog({ force = false } = {}) {
  const cached = readJson(CATALOG_FILE, null);
  const sig = keysSignature();
  if (!force && cached && cached.date === today() && cached.keysSig === sig) return cached;
  if (cached && cached.keysSig !== sig) resetProviderCooldowns();
  if (!inflight) inflight = refreshCatalog().finally(() => { inflight = null; });
  return inflight;
}
