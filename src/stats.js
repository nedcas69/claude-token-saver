// @ts-check
// Per-model health: successes, failures, cooldowns after rate limits, and the
// last rate-limit headers each provider sent. Used to rank and skip models.
import { STATS_FILE, readJson, writeJson, today } from './config.js';

/** @type {{models: Record<string, any>, providers: Record<string, any>} | null} */
let cache = null;

function load() {
  if (!cache) cache = readJson(STATS_FILE, { models: {}, providers: {} });
  cache.models ||= {};
  cache.providers ||= {};
  return cache;
}

function save() {
  if (cache) writeJson(STATS_FILE, cache);
}

const key = (provider, model) => `${provider}/${model}`;

export function modelStats(provider, model) {
  return load().models[key(provider, model)] || null;
}

export function providerStats(provider) {
  return load().providers[provider] || null;
}

/** True if the model (or its whole provider) should be skipped right now. */
export function isBlocked(provider, model, now = Date.now()) {
  const s = load();
  const p = s.providers[provider];
  if (p && p.cooldownUntil && p.cooldownUntil > now) return true;
  const m = s.models[key(provider, model)];
  if (!m) return false;
  if (m.cooldownUntil && m.cooldownUntil > now) return true;
  if (m.brokenOn === today()) return true;
  return false;
}

export function recordSuccess(provider, model, ms, rateHeaders) {
  const s = load();
  const m = (s.models[key(provider, model)] ||= { ok: 0, fail: 0 });
  m.ok += 1;
  m.avgMs = m.avgMs ? Math.round(m.avgMs * 0.7 + ms * 0.3) : ms;
  m.lastOkAt = new Date().toISOString();
  delete m.cooldownUntil;
  if (rateHeaders && Object.keys(rateHeaders).length) {
    const p = (s.providers[provider] ||= {});
    p.rateLimits = { ...rateHeaders, seenAt: new Date().toISOString(), model };
  }
  save();
}

/**
 * @param {string} provider
 * @param {string} model
 * @param {{kind:'rate'|'daily'|'auth'|'model'|'size'|'server', retryAfterMs?:number, message:string}} err
 */
export function recordFailure(provider, model, err) {
  const s = load();
  const m = (s.models[key(provider, model)] ||= { ok: 0, fail: 0 });
  const now = Date.now();
  m.lastError = err.message.slice(0, 300);
  m.lastErrorAt = new Date().toISOString();
  switch (err.kind) {
    case 'size':
      break; // prompt too big for this model: not the model's fault
    case 'rate':
      m.cooldownUntil = now + (err.retryAfterMs || 60_000);
      break;
    case 'daily': {
      const p = (s.providers[provider] ||= {});
      m.cooldownUntil = endOfDay();
      if (provider === 'openrouter') p.cooldownUntil = endOfDay(); // shared free cap
      break;
    }
    case 'auth': {
      const p = (s.providers[provider] ||= {});
      p.cooldownUntil = now + 6 * 3600_000;
      p.lastError = m.lastError;
      break;
    }
    case 'model':
      m.fail += 1;
      m.brokenOn = today();
      break;
    default:
      m.fail += 1;
      m.cooldownUntil = now + 5 * 60_000;
  }
  save();
}

/** Clear provider-level cooldowns (used when the key set changes). */
export function resetProviderCooldowns() {
  const s = load();
  for (const p of Object.values(s.providers)) delete p.cooldownUntil;
  save();
}

const EMPTY_USAGE = () => ({ calls: 0, freeIn: 0, freeOut: 0, filesTok: 0, genTok: 0, taskTok: 0, returnTok: 0, saved: 0 });

function addUsage(into, e) {
  for (const k of Object.keys(e)) into[k] = (into[k] || 0) + e[k];
}

/**
 * Record one tool call's token accounting.
 * freeIn/freeOut: what the free models actually used (from their API).
 * filesTok: context files the server read instead of Claude.
 * genTok: text the free model wrote that Claude would otherwise have written.
 * taskTok + returnTok: what the call still cost Claude (its prompt + the result it reads).
 * @param {string} tool
 * @param {{freeIn:number, freeOut:number, filesTok:number, genTok:number, taskTok:number, returnTok:number}} e
 */
export function recordUsage(tool, e) {
  const s = /** @type {any} */ (load());
  const u = (s.usage ||= { total: EMPTY_USAGE(), days: {}, tools: {} });
  const entry = { calls: 1, ...e, saved: Math.max(0, e.filesTok + e.genTok - e.taskTok - e.returnTok) };
  addUsage(u.total, entry);
  addUsage((u.days[today()] ||= EMPTY_USAGE()), entry);
  addUsage((u.tools[tool] ||= EMPTY_USAGE()), entry);
  // keep the last 60 days
  const days = Object.keys(u.days).sort();
  for (const d of days.slice(0, Math.max(0, days.length - 60))) delete u.days[d];
  save();
  return { saved: entry.saved, today: u.days[today()].saved, total: u.total.saved };
}

/** @returns {{total:any, days:Record<string,any>, tools:Record<string,any>}} */
export function usageStats() {
  const s = /** @type {any} */ (load());
  return s.usage || { total: EMPTY_USAGE(), days: {}, tools: {} };
}

function endOfDay() {
  const d = new Date();
  d.setHours(24, 5, 0, 0);
  return d.getTime();
}
