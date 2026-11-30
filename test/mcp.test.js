import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

process.env.CTS_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cts-mcp-'));
for (const k of ['GEMINI_API_KEY', 'OPENROUTER_API_KEY', 'GROQ_API_KEY', 'CEREBRAS_API_KEY', 'MISTRAL_API_KEY', 'GITHUB_MODELS_TOKEN', 'NVIDIA_API_KEY', 'SAMBANOVA_API_KEY']) delete process.env[k];

const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
const { createServer } = await import('../src/server.js');

test('MCP server lists tools and answers free_models without keys', async () => {
  const server = createServer();
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(b);

  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ['delegate', 'delegate_checked', 'free_models', 'review']);

  const status = await client.callTool({ name: 'free_models', arguments: {} });
  assert.match(status.content[0].text, /no key \(GEMINI_API_KEY\)/);

  const d = await client.callTool({ name: 'delegate', arguments: { task: 'hi' } });
  assert.equal(d.isError, true);
  assert.match(d.content[0].text, /No free API keys configured/);

  await client.close();
});
