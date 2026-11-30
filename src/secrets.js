// @ts-check
// Everything sent to a free API passes through here first. Code, data and
// file contents are sent as-is; only secret VALUES are replaced by
// placeholders, so a model can still write code that uses them by name.
import path from 'node:path';

/** @type {[RegExp, string][]} */
const PATTERNS = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '<PRIVATE_KEY_REDACTED>'],
  [/\bsk-(?:ant-|or-|proj-|live-|test-)?[A-Za-z0-9_-]{20,}/g, '<API_KEY_REDACTED>'],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/g, '<GITHUB_TOKEN_REDACTED>'],
  [/\bgithub_pat_[A-Za-z0-9_]{30,}\b/g, '<GITHUB_TOKEN_REDACTED>'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, '<GOOGLE_KEY_REDACTED>'],
  [/\bgsk_[A-Za-z0-9]{30,}\b/g, '<GROQ_KEY_REDACTED>'],
  [/\bcsk-[A-Za-z0-9]{30,}\b/g, '<CEREBRAS_KEY_REDACTED>'],
  [/\bnvapi-[A-Za-z0-9_-]{30,}\b/g, '<NVIDIA_KEY_REDACTED>'],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, '<SLACK_TOKEN_REDACTED>'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '<AWS_KEY_REDACTED>'],
  [/\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g, '<STRIPE_KEY_REDACTED>'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '<JWT_REDACTED>'],
  [/\b\d{8,10}:AA[A-Za-z0-9_-]{30,}\b/g, '<TELEGRAM_BOT_TOKEN_REDACTED>'],
  [/\b((?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?):\/\/[^:/\s@]+:)[^@\s]+@/gi, '$1<PASSWORD_REDACTED>@'],
];

// password = "hunter22", "apiKey": "abc123..." — value must have no spaces,
// so UI strings like "Password must be 8 characters" are left alone.
const ASSIGN = /(\b[A-Za-z0-9_.-]*(?:api[_-]?key|apikey|secret|token|passw(?:or)?d|pwd|private[_-]?key|access[_-]?key|client[_-]?secret)[A-Za-z0-9_.-]*["']?\s*[:=]\s*["'])([^"'\s]{6,})(["'])/gi;

/** Replace known secret formats in any text. */
export function maskSecrets(text) {
  let out = String(text ?? '');
  for (const [re, rep] of PATTERNS) out = out.replace(re, rep);
  out = out.replace(ASSIGN, (m, a, v, c) => (/^<.*>$/.test(v) ? m : `${a}<REDACTED>${c}`));
  return out;
}

export function isEnvFile(p) {
  const b = path.basename(p).toLowerCase();
  if (/\.(example|sample|template|dist)$/.test(b)) return false;
  return b === '.env' || b.startsWith('.env.') || b.endsWith('.env') || b === '.dev.vars' || b === '.npmrc' || b === '.pypirc';
}

export function isKeyFile(p) {
  return /\.(pem|key|p12|pfx|jks|keystore|ppk)$/i.test(p) || /(^|[\\/])id_(rsa|ed25519|ecdsa|dsa)$/i.test(p);
}

/** Mask a file's content based on its name, then apply the generic patterns. */
export function maskFileContent(p, text) {
  if (isKeyFile(p)) return '<KEY_FILE_CONTENT_REDACTED>';
  let out = String(text);
  if (isEnvFile(p)) {
    // KEY=value  ->  KEY=<KEY>   (names stay, values go)
    out = out.replace(
      /^([ \t]*(?:export[ \t]+)?)([A-Za-z_][A-Za-z0-9_.-]*)([ \t]*[=:][ \t]*)(.*)$/gm,
      (m, pre, name, eq, value) => (value.trim() === '' ? m : `${pre}${name}${eq}<${name}>`),
    );
  }
  return maskSecrets(out);
}
