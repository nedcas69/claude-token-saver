// @ts-check
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const HOME_DIR = process.env.CTS_HOME || path.join(os.homedir(), '.claude-token-saver');
export const KEYS_FILE = path.join(HOME_DIR, 'keys.env');
export const CATALOG_FILE = path.join(HOME_DIR, 'catalog.json');
export const STATS_FILE = path.join(HOME_DIR, 'stats.json');
export const CONFIG_FILE = path.join(HOME_DIR, 'config.json');

export function ensureHome() {
  fs.mkdirSync(HOME_DIR, { recursive: true });
}

/** Load KEY=value lines from ~/.claude-token-saver/keys.env. Real env vars win. */
export function loadKeys() {
  let txt;
  try {
    txt = fs.readFileSync(KEYS_FILE, 'utf8');
  } catch {
    return;
  }
  for (const line of txt.split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    const value = m[2].replace(/^["']|["']$/g, '');
    if (value && !process.env[m[1]]) process.env[m[1]] = value;
  }
}

export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJson(file, data) {
  ensureHome();
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  try {
    fs.renameSync(tmp, file);
  } catch {
    fs.writeFileSync(file, JSON.stringify(data, null, 2));
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
  }
}

/** Local calendar date, e.g. 2026-11-30. The catalog is refreshed once per date. */
export function today() {
  return new Date().toLocaleDateString('en-CA');
}

/**
 * Optional user config (~/.claude-token-saver/config.json):
 * {
 *   "disabledProviders": ["nvidia"],
 *   "excludeModels": ["llama-3.1-8b"],        // substrings
 *   "pin": { "code": "groq/moonshotai/kimi-k2-instruct" },
 *   "timeoutMs": 120000
 * }
 */
export function loadUserConfig() {
  return readJson(CONFIG_FILE, {});
}
