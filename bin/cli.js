#!/usr/bin/env node
// @ts-check
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadKeys, ensureHome, KEYS_FILE, HOME_DIR } from '../src/config.js';
import { PROVIDERS } from '../src/providers.js';
import { VERSION } from '../src/version.js';

loadKeys();

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [cmd = 'serve', ...rest] = process.argv.slice(2);

const flag = (name) => rest.includes(`--${name}`);
const opt = (name, def) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 && rest[i + 1] ? rest[i + 1] : def;
};
const positional = () => {
  const out = [];
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--kind') { i++; continue; }
    if (!rest[i].startsWith('--')) out.push(rest[i]);
  }
  return out.join(' ');
};

async function main() {
  switch (cmd) {
    case 'serve': {
      const { startServer } = await import('../src/server.js');
      await startServer();
      return;
    }
    case 'init':
      return init();
    case 'status': {
      const { status } = await import('../src/tools.js');
      console.log(await status({ refresh: flag('refresh') }));
      return;
    }
    case 'savings': {
      const { savingsReport } = await import('../src/tools.js');
      console.log(savingsReport());
      return;
    }
    case 'refresh': {
      const { status } = await import('../src/tools.js');
      console.log(await status({ refresh: true }));
      return;
    }
    case 'ask': {
      const task = positional();
      if (!task) throw new Error('Usage: claude-token-saver ask "your prompt" [--kind code] [--checked]');
      const tools = await import('../src/tools.js');
      const fn = flag('checked') ? tools.delegateChecked : tools.delegate;
      console.log(await fn({ task, kind: opt('kind', 'general') }));
      return;
    }
    case 'test':
      return testKeys();
    case 'version':
    case '--version':
      console.log(VERSION);
      return;
    default:
      return help();
  }
}

function help() {
  console.log(`claude-token-saver ${VERSION}
Let Claude Code delegate heavy work to free LLM APIs and spend its own tokens only on checking.

Usage:
  claude-token-saver                 start the MCP server (what Claude Code runs)
  claude-token-saver init            create ${KEYS_FILE}, install the Claude skill, print setup command
  claude-token-saver test            check every configured key with a tiny request
  claude-token-saver status          today's free models, limits and routing
  claude-token-saver savings         how many Claude tokens delegation saved (today, 7 days, all time)
  claude-token-saver refresh         force today's discovery now
  claude-token-saver ask "prompt"    try it from the terminal  [--kind code|text|summarize|review|reasoning] [--checked]
`);
}

function init() {
  ensureHome();
  if (!fs.existsSync(KEYS_FILE)) {
    const lines = [
      '# claude-token-saver - free API keys. Add at least one; more keys = more free capacity.',
      '# This file stays on your machine. Values are never sent to other models.',
      '',
      ...PROVIDERS.flatMap((p) => [`# ${p.name}: ${p.signup}`, `${p.env}=`, '']),
    ];
    fs.writeFileSync(KEYS_FILE, lines.join(os.EOL));
    console.log(`Created ${KEYS_FILE}`);
  } else {
    console.log(`Keys file already exists: ${KEYS_FILE}`);
  }

  const skillSrc = path.join(ROOT, 'skill', 'SKILL.md');
  const skillDir = path.join(os.homedir(), '.claude', 'skills', 'token-saver');
  fs.mkdirSync(skillDir, { recursive: true });
  fs.copyFileSync(skillSrc, path.join(skillDir, 'SKILL.md'));
  console.log(`Installed Claude skill: ${path.join(skillDir, 'SKILL.md')}`);

  const win = process.platform === 'win32';
  const local = flag('local');
  const runner = local
    ? `node "${path.join(ROOT, 'bin', 'cli.js')}"`
    : `${win ? 'cmd /c ' : ''}npx -y github:nedcas69/claude-token-saver`;
  console.log(`
Next steps:
  1. Open ${KEYS_FILE} and paste your free API keys.
  2. Register the MCP server with Claude Code (once, for all projects):

     claude mcp add token-saver --scope user -- ${runner}

  3. Restart Claude Code, then ask it: "use free_models to show what's available today".
`);
}

async function testKeys() {
  const { getCatalog } = await import('../src/catalog.js');
  const { rankCandidates } = await import('../src/router.js');
  const { chatOnce } = await import('../src/client.js');
  const { recordFailure } = await import('../src/stats.js');
  const cat = await getCatalog({ force: true });
  let any = false;
  for (const p of PROVIDERS) {
    const info = cat.providers[p.id];
    if (!info || !info.configured) continue;
    any = true;
    if (!info.ok) {
      console.log(`✗ ${p.id}: ${info.error}`);
      continue;
    }
    const top = rankCandidates({ providers: { [p.id]: info } }, { kind: 'general' }).slice(0, 5);
    if (!top.length) {
      console.log(`? ${p.id}: key works, but no usable free model right now`);
      continue;
    }
    const errors = [];
    let ok = false;
    for (const c of top) {
      try {
        // 256 tokens: reasoning models spend some on thinking before "OK"
        const r = await chatOnce({ provider: p.id, model: c.model, messages: [{ role: 'user', content: 'Reply with just: OK' }], maxTokens: 256, timeoutMs: 30_000 });
        console.log(`✓ ${p.id}: ${info.count} models · ${c.model} answered "${r.text.slice(0, 20)}" in ${(r.ms / 1000).toFixed(1)}s`);
        ok = true;
        break;
      } catch (e) {
        recordFailure(p.id, c.model, { kind: e.kind || 'server', retryAfterMs: e.retryAfterMs, message: e.message });
        errors.push(`${c.model} → ${e.message.split('\n')[0].slice(0, 140)}`);
      }
    }
    if (!ok) console.log(`✗ ${p.id}:\n    ${errors.join('\n    ')}`);
  }
  if (!any) console.log(`No keys configured. Run "claude-token-saver init" and edit ${KEYS_FILE}.`);
  console.log(`\nData dir: ${HOME_DIR}`);
}

main().catch((e) => {
  console.error(e && e.message ? e.message : e);
  process.exit(1);
});
