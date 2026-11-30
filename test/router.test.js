import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

// isolate stats/config from the real home dir
process.env.CTS_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cts-test-'));
const { scoreModel, rankCandidates, familyOf } = await import('../src/router.js');
const { extractCode } = await import('../src/files.js');

test('bigger/newer models score higher', () => {
  assert.ok(scoreModel('llama-3.3-70b-versatile') > scoreModel('llama-3.1-8b-instant'));
  assert.ok(scoreModel('gemini-2.5-pro') > scoreModel('gemini-2.5-flash'));
  assert.ok(scoreModel('gemini-2.5-flash') > scoreModel('gemini-2.5-flash-lite'));
  assert.ok(scoreModel('gemini-3-pro') > scoreModel('gemini-2.5-pro'));
});

test('coder models win code tasks', () => {
  assert.ok(scoreModel('qwen/qwen3-coder:free', 'code') > scoreModel('qwen/qwen3-coder:free', 'text'));
  assert.ok(scoreModel('qwen/qwen3-coder:free', 'code') > scoreModel('meta-llama/llama-3.3-70b-instruct:free', 'code'));
});

test('families', () => {
  assert.equal(familyOf('deepseek/deepseek-r1:free'), 'deepseek');
  assert.equal(familyOf('mistralai/devstral-small'), 'mistral');
  assert.equal(familyOf('gemini-2.5-pro'), 'gemini');
});

test('ranking respects context size and avoidFamily', () => {
  const catalog = {
    providers: {
      groq: { ok: true, models: [{ id: 'llama-3.3-70b-versatile', ctx: 131072 }, { id: 'qwen/qwen3-32b', ctx: 131072 }] },
      gemini: { ok: true, models: [{ id: 'gemini-2.5-flash', ctx: 1_000_000 }] },
      down: { ok: false, models: [{ id: 'x' }] },
    },
  };
  const big = rankCandidates(catalog, { kind: 'summarize', needTokens: 500_000 });
  assert.deepEqual(big.map((c) => c.model), ['gemini-2.5-flash']);
  const rev = rankCandidates(catalog, { kind: 'review', avoidFamily: 'gemini' });
  assert.notEqual(familyOf(rev[0].model), 'gemini');
});

test('extractCode takes the largest fenced block', () => {
  const t = 'Here:\n```js\nconst a = 1;\nconst b = 2;\n```\nand\n```\nx\n```';
  assert.equal(extractCode(t), 'const a = 1;\nconst b = 2;\n');
});
