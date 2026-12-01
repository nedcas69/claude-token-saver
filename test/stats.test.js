import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Isolated home so the real ~/.claude-token-saver/stats.json is untouched.
process.env.CTS_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cts-stats-'));
const { recordUsage, usageStats } = await import('../src/stats.js');
const { savingsReport } = await import('../src/tools.js');

test('recordUsage sums savings per day, per tool and in total', () => {
  const a = recordUsage('delegate', { freeIn: 1000, freeOut: 2000, filesTok: 3000, genTok: 2000, taskTok: 200, returnTok: 300 });
  assert.equal(a.saved, 4500);
  const b = recordUsage('review', { freeIn: 500, freeOut: 100, filesTok: 1000, genTok: 100, taskTok: 50, returnTok: 150 });
  assert.equal(b.saved, 900);
  assert.equal(b.total, 5400);
  assert.equal(b.today, 5400);
  const u = usageStats();
  assert.equal(u.total.calls, 2);
  assert.equal(u.tools.delegate.saved, 4500);
  assert.equal(u.tools.review.freeIn, 500);
});

test('a call that costs more than it saves counts as zero, not negative', () => {
  const r = recordUsage('delegate', { freeIn: 10, freeOut: 10, filesTok: 0, genTok: 10, taskTok: 500, returnTok: 500 });
  assert.equal(r.saved, 0);
});

test('savingsReport shows today, week, total and tools', () => {
  const txt = savingsReport();
  assert.match(txt, /TOKEN SAVINGS/);
  assert.match(txt, /today: 3 calls · saved ~5,400/);
  assert.match(txt, /all time: 3 calls/);
  assert.match(txt, /review: 1 calls/);
});
