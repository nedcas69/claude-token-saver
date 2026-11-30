// @ts-check
// Reads context files straight from disk so their content never has to pass
// through Claude's context window — that is where most of the savings come from.
import fs from 'node:fs';
import path from 'node:path';
import { maskFileContent } from './secrets.js';

const MAX_FILE_BYTES = 400_000;
const MAX_TOTAL_CHARS = 2_000_000;

export function resolvePath(p, cwd = process.cwd()) {
  return path.resolve(cwd, String(p));
}

/**
 * @param {string[]} paths
 * @returns {{text:string, notes:string[], files:number}}
 */
export function buildFileContext(paths = [], cwd = process.cwd()) {
  const parts = [];
  const notes = [];
  let total = 0;
  for (const p of paths) {
    const abs = resolvePath(p, cwd);
    let st;
    try {
      st = fs.statSync(abs);
    } catch {
      notes.push(`not found: ${p}`);
      continue;
    }
    if (st.isDirectory()) {
      notes.push(`skipped directory (pass files): ${p}`);
      continue;
    }
    if (st.size > MAX_FILE_BYTES) {
      notes.push(`skipped, larger than ${MAX_FILE_BYTES} bytes: ${p}`);
      continue;
    }
    const buf = fs.readFileSync(abs);
    if (buf.includes(0)) {
      notes.push(`skipped binary file: ${p}`);
      continue;
    }
    const text = maskFileContent(abs, buf.toString('utf8'));
    if (total + text.length > MAX_TOTAL_CHARS) {
      notes.push(`skipped, total size cap reached: ${p}`);
      continue;
    }
    total += text.length;
    parts.push(`=== FILE: ${p} ===\n${text}\n=== END FILE: ${p} ===`);
  }
  return { text: parts.join('\n\n'), notes, files: parts.length };
}

/** Largest fenced code block, or the whole text if there is none. */
export function extractCode(text) {
  const blocks = [...String(text).matchAll(/```[^\n`]*\n([\s\S]*?)```/g)].map((m) => m[1]);
  if (!blocks.length) return String(text).trim() + '\n';
  return blocks.sort((a, b) => b.length - a.length)[0].replace(/\s+$/, '') + '\n';
}

export function saveOutput(target, content, { overwrite = false, cwd = process.cwd() } = {}) {
  const abs = resolvePath(target, cwd);
  if (!overwrite && fs.existsSync(abs)) {
    throw new Error(`save_to target exists: ${target} (pass overwrite: true to replace it)`);
  }
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
  return { path: abs, lines: content.split('\n').length - 1, chars: content.length };
}
