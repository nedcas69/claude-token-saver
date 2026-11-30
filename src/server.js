// @ts-check
// MCP server (stdio). Claude Code starts it and sees four tools.
// All logging goes to stderr: stdout is the MCP channel.
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { delegate, delegateChecked, review, status } from './tools.js';
import { getCatalog } from './catalog.js';
import { KINDS } from './router.js';
import { VERSION } from './version.js';

const KIND = {
  type: 'string',
  enum: KINDS,
  description: 'code = write/modify code · text = prose, translation, marketing copy · summarize = digest big files/docs · review = find problems · reasoning = math/logic/planning · general = anything else. Picks the best free model for it.',
};
const FILES = {
  type: 'array',
  items: { type: 'string' },
  description: 'File paths (relative to the project or absolute) that the free model should see. They are read from disk by this server, so their content does NOT cost you tokens. Secret values (.env, keys, tokens, passwords) are masked automatically.',
};
const SAVE_TO = {
  type: 'string',
  description: 'Write the result to this file instead of returning it. Use for generated code/docs so you do not re-type them. You only get a one-line confirmation; Read or diff the file to verify.',
};

const TOOLS = [
  {
    name: 'delegate',
    description: 'Hand a self-contained, token-heavy task to the best FREE external LLM (Gemini, DeepSeek, Qwen, Kimi, GPT-OSS, Llama... via free API tiers) and get its result. Use it for bulk generation: new files/modules, boilerplate, tests, translations, long text, summaries of big files. Do NOT use it for tiny edits (cheaper to do yourself) or for decisions that need your full understanding of the repo. Always verify the result.',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'Complete, self-contained instructions. The free model sees nothing except this text and `files`. State language, framework, file conventions, exact output wanted.' },
        kind: KIND,
        files: FILES,
        save_to: SAVE_TO,
        overwrite: { type: 'boolean', description: 'Allow save_to to replace an existing file. Default false.' },
        system: { type: 'string', description: 'Optional custom system prompt.' },
        model: { type: 'string', description: 'Optional: prefer a model whose "provider/model" id contains this text, e.g. "gemini-2.5-pro" or "groq/". Falls back automatically.' },
        max_tokens: { type: 'number', description: 'Max output tokens (default 8192).' },
      },
      required: ['task'],
    },
  },
  {
    name: 'delegate_checked',
    description: 'Like `delegate`, but self-verifying: model A drafts, a model from a DIFFERENT family reviews it, A fixes the issues, the reviewer re-checks (up to `rounds` fix cycles). Returns the final answer plus FINAL STATUS (PASS/FAIL/UNREVIEWED) and any open issues. Use for important generated code or text, so you only spend tokens on a final check.',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'Complete, self-contained instructions (see `delegate`).' },
        kind: KIND,
        files: FILES,
        save_to: SAVE_TO,
        overwrite: { type: 'boolean' },
        rounds: { type: 'number', description: 'Max fix cycles after the first review (0-3, default 2).' },
        model: { type: 'string', description: 'Optional preferred drafting model (substring of provider/model).' },
        max_tokens: { type: 'number' },
      },
      required: ['task'],
    },
  },
  {
    name: 'review',
    description: 'Get 1-3 independent second opinions from free models (different families) on files or text — e.g. code you just wrote. Returns only VERDICT + a short issue list per reviewer, so it is cheap for you to read.',
    inputSchema: {
      type: 'object',
      properties: {
        files: FILES,
        text: { type: 'string', description: 'Text/diff to review (alternative or addition to files).' },
        focus: { type: 'string', description: 'What to check, e.g. "SQL injection and auth bugs" or "does this meet the spec: ...".' },
        reviewers: { type: 'number', description: '1-3, default 2.' },
      },
    },
  },
  {
    name: 'free_models',
    description: 'Show today\'s free providers, model counts, live rate limits and which model handles each kind of task. The catalog refreshes automatically once a day; pass refresh=true to force it.',
    inputSchema: { type: 'object', properties: { refresh: { type: 'boolean' } } },
  },
];

const HANDLERS = { delegate, delegate_checked: delegateChecked, review, free_models: status };

export function createServer() {
  const server = new Server({ name: 'claude-token-saver', version: VERSION }, { capabilities: { tools: {} } });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name, arguments: args = {} } = req.params;
    const fn = HANDLERS[name];
    if (!fn) return { isError: true, content: [{ type: 'text', text: `Unknown tool ${name}` }] };
    try {
      const text = await fn(args);
      return { content: [{ type: 'text', text }] };
    } catch (e) {
      return { isError: true, content: [{ type: 'text', text: `claude-token-saver: ${e && e.message ? e.message : e}` }] };
    }
  });

  return server;
}

export async function startServer() {
  const server = createServer();
  await server.connect(new StdioServerTransport());
  // Daily refresh in the background so the first real call is fast.
  getCatalog().catch((e) => console.error('[claude-token-saver] catalog refresh failed:', e?.message || e));
}
