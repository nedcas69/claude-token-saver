// @ts-check
// The four operations exposed to Claude (via MCP) and to the CLI.
import { complete, estimateTokens } from './client.js';
import { getCatalog } from './catalog.js';
import { rankCandidates, familyOf, KINDS } from './router.js';
import { buildFileContext, extractCode, saveOutput } from './files.js';
import { maskSecrets } from './secrets.js';
import { PROVIDERS } from './providers.js';
import { providerStats, recordUsage, usageStats } from './stats.js';

const COMMON = 'Your answer will be read by another AI agent, not a human: be dense and precise, no greetings, no filler, no restating the task.';

const SYSTEM = {
  code: 'You are a senior software engineer. Write correct, complete, idiomatic code that follows the conventions of the provided files. Never leave placeholders, TODOs or "rest of code here" gaps. Handle edge cases and errors.',
  text: 'You are a skilled writer and translator. Follow the instructions exactly and output only the requested text.',
  summarize: 'Summarize precisely and compactly. Keep concrete facts: names, numbers, file paths, function names, line references, decisions. Drop filler.',
  review: 'You are a strict senior reviewer. Find real, concrete problems only.',
  reasoning: 'Think carefully step by step internally, then give a concise final answer with the key justification.',
  general: 'Be accurate and concise.',
};

const SAVE_RULE = 'Return ONLY the complete content of the file, inside a single fenced code block. No explanations before or after.';
const SAVE_RULE_PROSE = 'Return ONLY the complete content of the document itself. No explanations or comments before or after it.';

const REVIEW_FORMAT = `Reply in exactly this format:
VERDICT: PASS or FAIL
ISSUES:
1. <concrete problem and where; how to fix>
...
Rules: list only real problems (bugs, wrong facts, missed requirements, security holes, broken edge cases), at most 8, most important first. No style nitpicks. If PASS, write "ISSUES: none".`;

function buildMessages({ task, files, system, kind = 'general', saveTo }) {
  const ctx = buildFileContext(files || []);
  const saveRule = !saveTo ? '' : /\.(md|markdown|txt|rst|adoc|html?)$/i.test(saveTo) ? SAVE_RULE_PROSE : SAVE_RULE;
  const sys = [system || SYSTEM[kind] || SYSTEM.general, COMMON, saveRule].filter(Boolean).join('\n\n');
  const user = [maskSecrets(task), ctx.text ? `\n\nCONTEXT FILES:\n\n${ctx.text}` : ''].join('');
  return { messages: [{ role: 'system', content: sys }, { role: 'user', content: user }], notes: ctx.notes, contextText: ctx.text };
}

const fmt = (n) => n.toLocaleString('en-US');

function header(r, label = 'via') {
  return `[${label} ${r.provider}/${r.model} · ${fmt(r.usage.in)}→${fmt(r.usage.out)} tok · ${(r.ms / 1000).toFixed(1)}s${r.tried.length ? ` · ${r.tried.length} fallback(s)` : ''}]`;
}

/** Append token accounting to a tool result and store it in stats.json. */
function account(tool, result, { calls, filesText = '', genText = '', taskText = '' }) {
  const lineCost = 20; // the savings line itself
  const u = recordUsage(tool, {
    freeIn: calls.reduce((a, r) => a + (r.usage?.in || 0), 0),
    freeOut: calls.reduce((a, r) => a + (r.usage?.out || 0), 0),
    filesTok: estimateTokens(filesText),
    genTok: estimateTokens(genText),
    taskTok: estimateTokens(taskText),
    returnTok: estimateTokens(result) + lineCost,
  });
  return `${result}\n[saved ~${fmt(u.saved)} Claude tok · today ~${fmt(u.today)} · all-time ~${fmt(u.total)}]`;
}

/** If the whole answer is wrapped in one ```markdown fence, drop just that outer fence. */
function unwrapWholeFence(text) {
  const m = String(text).trim().match(/^```[a-z]*\n([\s\S]*)\n```$/i);
  return (m ? m[1] : String(text).trim()) + '\n';
}

function finish(text,{ saveTo, overwrite, kind }) {
  if (!saveTo) return { body: text };
  // Prose files keep the whole answer (their own code fences included); code files get the code block only.
  const prose = /\.(md|markdown|txt|rst|adoc|html?)$/i.test(saveTo);
  const content = !prose && (kind === 'code' || /\.[a-z0-9]+$/i.test(saveTo)) ? extractCode(text) : unwrapWholeFence(text);
  const s = saveOutput(saveTo, content, { overwrite });
  return { body: `Saved ${s.lines} lines (${fmt(s.chars)} chars) to ${s.path}. Read or diff it before relying on it.` };
}

function parseReview(text) {
  const verdict = /VERDICT:\s*PASS/i.test(text) ? 'PASS' : /VERDICT:\s*FAIL/i.test(text) ? 'FAIL' : 'UNCLEAR';
  const issues = (text.split(/ISSUES:/i)[1] || '').trim();
  return { verdict, issues: /^none\b/i.test(issues) ? '' : issues };
}

/** delegate: one free model does the task. */
export async function delegate(args) {
  const kind = KINDS.includes(args.kind) ? args.kind : 'general';
  const { messages, notes, contextText } = buildMessages({ ...args, kind, saveTo: args.save_to });
  const r = await complete({ kind, messages, maxTokens: args.max_tokens, pin: args.model, temperature: kind === 'text' ? 0.6 : 0.2 });
  const out = finish(r.text, { saveTo: args.save_to, overwrite: args.overwrite, kind });
  const result = [header(r), notes.length ? `[files: ${notes.join('; ')}]` : '', '', out.body].filter((x) => x !== '').join('\n');
  return account('delegate', result, { calls: [r], filesText: contextText, genText: r.text, taskText: args.task });
}

async function reviewOnce({ task, contextText, answer, avoidFamily, exclude }) {
  const user = `TASK:\n${maskSecrets(task)}\n\n${contextText ? `CONTEXT FILES:\n${contextText}\n\n` : ''}ANSWER TO REVIEW:\n${maskSecrets(answer)}\n\n${REVIEW_FORMAT}`;
  const r = await complete({
    kind: 'review',
    messages: [{ role: 'system', content: `${SYSTEM.review}\n\n${COMMON}` }, { role: 'user', content: user }],
    maxTokens: 2048,
    avoidFamily,
    exclude,
  });
  return { r, ...parseReview(r.text) };
}

/**
 * delegate_checked: model A does the task, model B (different family) reviews,
 * A fixes what B found, B re-checks. Claude only reads the final result.
 */
export async function delegateChecked(args) {
  const kind = KINDS.includes(args.kind) ? args.kind : 'general';
  const rounds = Math.max(0, Math.min(3, args.rounds ?? 2));
  const { messages, notes, contextText } = buildMessages({ ...args, kind, saveTo: args.save_to });
  const log = [];

  let gen = await complete({ kind, messages, maxTokens: args.max_tokens, pin: args.model });
  const calls = [gen];
  log.push(header(gen, 'draft by'));
  let answer = gen.text;
  const fam = familyOf(gen.model);
  let review = null;

  for (let i = 0; i <= rounds; i++) {
    try {
      review = await reviewOnce({ task: args.task, contextText, answer, avoidFamily: fam });
    } catch (e) {
      log.push(`[review unavailable: ${String(e.message || e).split('\n')[0]}]`);
      review = null;
      break;
    }
    calls.push(review.r);
    log.push(`${header(review.r, 'review by')} → ${review.verdict}`);
    if (review.verdict === 'PASS' || i === rounds) break;
    const fixMessages = [
      ...messages,
      { role: 'assistant', content: answer },
      { role: 'user', content: `An independent reviewer found these issues:\n${review.issues}\n\nFix every valid issue (ignore any that are wrong) and return the complete corrected answer in the same format as before.` },
    ];
    gen = await complete({ kind, messages: fixMessages, maxTokens: args.max_tokens, pin: `${gen.provider}/${gen.model}` });
    calls.push(gen);
    log.push(header(gen, 'fix by'));
    answer = gen.text;
  }

  const out = finish(answer, { saveTo: args.save_to, overwrite: args.overwrite, kind });
  const status = !review ? 'UNREVIEWED' : review.verdict;
  const remaining = review && review.verdict !== 'PASS' && review.issues ? `\nOPEN ISSUES (reviewer still not satisfied - check these yourself):\n${review.issues}` : '';
  const result = [`FINAL STATUS: ${status}`, ...log, notes.length ? `[files: ${notes.join('; ')}]` : '', remaining, '', out.body].filter((x) => x !== '').join('\n');
  return account('delegate_checked', result, { calls, filesText: contextText, genText: answer, taskText: args.task });
}

/** review: 1-3 free models from different families review files or text. */
export async function review(args) {
  const n = Math.max(1, Math.min(3, args.reviewers ?? 2));
  const ctx = buildFileContext(args.files || []);
  const subject = [args.text ? maskSecrets(args.text) : '', ctx.text].filter(Boolean).join('\n\n');
  if (!subject) throw new Error('review needs `files` or `text`.');
  const task = args.focus || 'Review this for correctness bugs, security problems and missed edge cases.';
  const families = [];
  const used = new Set();
  const out = [];
  const calls = [];
  let genText = '';
  for (let i = 0; i < n; i++) {
    try {
      const res = await reviewOnce({ task, contextText: '', answer: subject, avoidFamily: families[families.length - 1], exclude: used });
      used.add(`${res.r.provider}/${res.r.model}`);
      calls.push(res.r);
      genText += res.issues;
      families.push(familyOf(res.r.model));
      out.push(`${header(res.r, 'reviewer')} → ${res.verdict}\n${res.issues || 'no issues'}`);
    } catch (e) {
      out.push(`[reviewer ${i + 1} unavailable: ${String(e.message || e).split('\n')[0]}]`);
      break;
    }
  }
  const result = [ctx.notes.length ? `[files: ${ctx.notes.join('; ')}]` : '', ...out].filter(Boolean).join('\n\n');
  if (!calls.length) return result;
  return account('review', result, { calls, filesText: ctx.text, genText, taskText: `${args.focus || ''}${args.text || ''}` });
}

/** free_models: today's providers, models, limits and routing. */
export async function status(args = {}) {
  const cat = await getCatalog({ force: Boolean(args.refresh) });
  const lines = [`Free model catalog for ${cat.date} (refreshed ${cat.updatedAt}).`, ''];
  lines.push('PROVIDERS');
  for (const p of PROVIDERS) {
    const info = cat.providers[p.id] || {};
    if (!info.configured) {
      lines.push(`- ${p.id}: no key (${p.env}) · get one free: ${p.signup}`);
      continue;
    }
    if (!info.ok) {
      lines.push(`- ${p.id}: ERROR ${info.error}`);
      continue;
    }
    let lim = '';
    if (info.limits) {
      const l = info.limits;
      const bits = [];
      if (l.is_free_tier !== undefined) bits.push(l.is_free_tier ? 'free tier' : 'has credits');
      if (l.rate_limit && l.rate_limit.requests > 0) bits.push(`${l.rate_limit.requests} req/${l.rate_limit.interval}`);
      if (l.limit_remaining !== undefined && l.limit_remaining !== null) bits.push(`credit left ${l.limit_remaining}`);
      if (bits.length) lim = ` · ${bits.join(', ')}`;
    }
    const ps = providerStats(p.id);
    if (ps && ps.rateLimits) {
      const rl = Object.entries(ps.rateLimits).filter(([k]) => /remaining|limit/.test(k) && k !== 'seenAt' && k !== 'model').map(([k, v]) => `${k.replace(/^x-ratelimit-/, '')}=${v}`);
      if (rl.length) lim += ` · last seen: ${rl.slice(0, 6).join(' ')}`;
    }
    if (ps && ps.cooldownUntil && ps.cooldownUntil > Date.now()) lim += ` · PAUSED until ${new Date(ps.cooldownUntil).toLocaleTimeString()}`;
    lines.push(`- ${p.id}: ${info.count} free chat models${lim}`);
  }
  lines.push('', 'ROUTING TODAY (best first, fallbacks after)');
  for (const kind of KINDS) {
    const top = rankCandidates(cat, { kind }).slice(0, 3).map((c) => `${c.provider}/${c.model}`);
    lines.push(`- ${kind}: ${top.length ? top.join('  >  ') : '(none available)'}`);
  }
  lines.push('', savingsReport());
  return lines.join('\n');
}

/** Token savings: today, last 7 days, all time, per tool. Estimates (chars / 3.6). */
export function savingsReport() {
  const u = usageStats();
  const row = (label, x) =>
    `- ${label}: ${fmt(x.calls || 0)} calls · saved ~${fmt(x.saved || 0)} Claude tok ` +
    `(files read ${fmt(x.filesTok || 0)} + written ${fmt(x.genTok || 0)} − prompts ${fmt(x.taskTok || 0)} − results ${fmt(x.returnTok || 0)})` +
    ` · free models used ${fmt(x.freeIn || 0)}→${fmt(x.freeOut || 0)}`;
  const week = { calls: 0, saved: 0, filesTok: 0, genTok: 0, taskTok: 0, returnTok: 0, freeIn: 0, freeOut: 0 };
  const day = (ms) => new Date(ms).toLocaleDateString('en-CA');
  const cutoff = day(Date.now() - 6 * 86400_000);
  for (const [d, x] of Object.entries(u.days)) if (d >= cutoff) for (const k of Object.keys(week)) week[k] += x[k] || 0;
  const lines = ['TOKEN SAVINGS (estimates; tokens you spend re-reading saved files are not counted)'];
  lines.push(row('today', u.days[day(Date.now())] || {}));
  lines.push(row('last 7 days', week));
  lines.push(row('all time', u.total));
  for (const [t, x] of Object.entries(u.tools)) lines.push(row(`  ${t}`, x));
  return lines.join('\n');
}
