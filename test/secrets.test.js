import { test } from 'node:test';
import assert from 'node:assert/strict';
import { maskSecrets, maskFileContent, isEnvFile } from '../src/secrets.js';

test('masks common key formats', () => {
  const t = [
    'OPENAI=sk-proj-abcdefghijklmnopqrstuvwxyz123456',
    'gh: ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    'google AIzaSyA1234567890abcdefghijklmnopqrstuv',
    'groq gsk_abcdefghijklmnopqrstuvwxyz0123456789',
    'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
    'tg 1234567890:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawq',
    'db postgresql://user:SuperSecret1@db.example.com:5432/app',
  ].join('\n');
  const m = maskSecrets(t);
  assert.ok(!m.includes('abcdefghijklmnopqrstuvwxyz123456'));
  assert.ok(!m.includes('ghp_abc'));
  assert.ok(!m.includes('AIzaSy'));
  assert.ok(!m.includes('gsk_abc'));
  assert.ok(!m.includes('eyJhbGci'));
  assert.ok(!m.includes('AAHdqTcv'));
  assert.ok(!m.includes('SuperSecret1'));
  assert.ok(m.includes('postgresql://user:<PASSWORD_REDACTED>@db.example.com'));
});

test('masks assignments but keeps UI strings', () => {
  const code = `const apiKey = "abc123def456";\nconst msg = "Password must be at least 8 characters";`;
  const m = maskSecrets(code);
  assert.ok(m.includes('apiKey = "<REDACTED>"'));
  assert.ok(m.includes('Password must be at least 8 characters'));
});

test('env files keep names, drop values', () => {
  const env = 'SUPABASE_URL=https://x.supabase.co\nexport SECRET=hello\nEMPTY=\n# comment';
  const m = maskFileContent('/p/.env.local', env);
  assert.equal(m, 'SUPABASE_URL=<SUPABASE_URL>\nexport SECRET=<SECRET>\nEMPTY=\n# comment');
});

test('env detection', () => {
  assert.ok(isEnvFile('.env'));
  assert.ok(isEnvFile('a/.env.production'));
  assert.ok(isEnvFile('keys.env'));
  assert.ok(!isEnvFile('.env.example'));
  assert.ok(!isEnvFile('environment.ts'));
});

test('key files are fully redacted', () => {
  assert.equal(maskFileContent('server.pem', 'anything'), '<KEY_FILE_CONTENT_REDACTED>');
});
