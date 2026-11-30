// @ts-check
// Every provider here exposes an OpenAI-compatible /chat/completions endpoint
// and has a free tier. Limits change often, so the notes are a guide only:
// the tool discovers the real model list every day and reads live limits
// from API responses.

const num = (v) => (v === undefined || v === null || v === '' ? NaN : Number(v));

/**
 * @typedef {Object} Provider
 * @property {string} id
 * @property {string} name
 * @property {string} env          env var holding the API key
 * @property {string} baseUrl      OpenAI-compatible base (…/chat/completions is appended)
 * @property {string} signup       where to get a free key
 * @property {string} notes        human description of the free tier
 * @property {string=} modelsUrl   override for the model list endpoint
 * @property {string=} limitsUrl   endpoint that reports key limits
 * @property {Record<string,string>=} headers
 * @property {(m:any)=>boolean=} keep          extra filter on raw model entries
 * @property {(m:any)=>{id:string, ctx:number|null}=} normalize
 */

/** @type {Provider[]} */
export const PROVIDERS = [
  {
    id: 'gemini',
    name: 'Google AI Studio (Gemini)',
    env: 'GEMINI_API_KEY',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    signup: 'https://aistudio.google.com/apikey',
    notes: 'Free tier with per-model requests/minute and requests/day. Huge context windows - best for reading big files. Free-tier prompts may be used by Google to improve products.',
    // The OpenAI-compatible list has no context size; Gemini models take ~1M tokens.
    normalize: (m) => {
      const id = String(m.id).replace(/^models\//, '');
      return { id, ctx: /^gemini/.test(id) ? 1_000_000 : null };
    },
  },
  {
    id: 'openrouter',
    name: 'OpenRouter (":free" models)',
    env: 'OPENROUTER_API_KEY',
    baseUrl: 'https://openrouter.ai/api/v1',
    signup: 'https://openrouter.ai/keys',
    notes: 'Models ending in ":free" cost $0 (DeepSeek, Qwen, Kimi, GLM, Llama...). Shared daily cap on free requests; a one-time $10 credit raises it a lot.',
    limitsUrl: 'https://openrouter.ai/api/v1/key',
    headers: {
      'HTTP-Referer': 'https://github.com/nedcas69/claude-token-saver',
      'X-Title': 'claude-token-saver',
    },
    keep: (m) => {
      const free = String(m.id).endsWith(':free') ||
        (m.pricing && num(m.pricing.prompt) === 0 && num(m.pricing.completion) === 0);
      const out = m.architecture && m.architecture.output_modalities;
      return Boolean(free) && (!out || out.includes('text'));
    },
    normalize: (m) => ({ id: m.id, ctx: num(m.context_length) || null }),
  },
  {
    id: 'groq',
    name: 'Groq',
    env: 'GROQ_API_KEY',
    baseUrl: 'https://api.groq.com/openai/v1',
    signup: 'https://console.groq.com/keys',
    notes: 'Free tier, extremely fast. Per-model requests/day and tokens/minute limits (big prompts can hit the TPM cap).',
    keep: (m) => m.active !== false,
    normalize: (m) => ({ id: m.id, ctx: num(m.context_window) || null }),
  },
  {
    id: 'cerebras',
    name: 'Cerebras',
    env: 'CEREBRAS_API_KEY',
    baseUrl: 'https://api.cerebras.ai/v1',
    signup: 'https://cloud.cerebras.ai',
    notes: 'Optional. Extremely fast, but (Nov 2026) asks for a payment card to unlock a one-time $5 credit.',
  },
  {
    id: 'mistral',
    name: 'Mistral (La Plateforme)',
    env: 'MISTRAL_API_KEY',
    baseUrl: 'https://api.mistral.ai/v1',
    signup: 'https://console.mistral.ai/api-keys',
    notes: 'Optional. (Nov 2026) API on the Free plan needs pay-as-you-go billing; a key alone gets HTTP 402 and is auto-paused.',
    keep: (m) => !m.capabilities || m.capabilities.completion_chat !== false,
    normalize: (m) => ({ id: m.id, ctx: num(m.max_context_length) || null }),
  },
  {
    id: 'github',
    name: 'GitHub Models',
    env: 'GITHUB_MODELS_TOKEN',
    baseUrl: 'https://models.github.ai/inference',
    modelsUrl: 'https://models.github.ai/catalog/models',
    signup: 'https://github.com/settings/personal-access-tokens/new',
    notes: 'Optional. Free for GitHub accounts (fine-grained token with "Models: read"), but (Nov 2026) the endpoint answers plain "OK" instead of JSON, so it is skipped.',
    headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
    keep: (m) => {
      const out = m.supported_output_modalities;
      return !out || (out.includes('text') && !out.includes('embeddings'));
    },
    normalize: (m) => ({ id: m.id, ctx: num(m.limits && m.limits.max_input_tokens) || null }),
  },
  {
    id: 'nvidia',
    name: 'NVIDIA NIM (build.nvidia.com)',
    env: 'NVIDIA_API_KEY',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    signup: 'https://build.nvidia.com',
    notes: 'Optional. Free developer access to many open models (~40 requests/minute); sign-up is not available in every country.',
  },
  {
    id: 'sambanova',
    name: 'SambaNova Cloud',
    env: 'SAMBANOVA_API_KEY',
    baseUrl: 'https://api.sambanova.ai/v1',
    signup: 'https://cloud.sambanova.ai/apis',
    notes: 'Optional. (Nov 2026) most models return PAYMENT_METHOD_REQUIRED without a card on file; auto-paused when that happens.',
    normalize: (m) => ({ id: m.id, ctx: num(m.context_length) || null }),
  },
];

export function getProvider(id) {
  return PROVIDERS.find((p) => p.id === id);
}

export function authHeaders(p) {
  return {
    Authorization: `Bearer ${process.env[p.env]}`,
    ...(p.headers || {}),
  };
}
