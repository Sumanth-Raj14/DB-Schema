/**
 * aiProvider.js — shared client-side AI provider configuration.
 *
 * The AI Assistant modal stores the user's provider, per-provider API key, and
 * model in localStorage. This module exposes those keys + a loader so other
 * AI features (e.g. the live-DB NL→SQL panel) reuse the same configuration
 * instead of asking the user to set a key twice.
 */

export const AI_PROVIDER_LS = 'bbf_ai_provider';
export const aiKeyLS = (p) => `bbf_ai_key_${p}`;
export const aiModelLS = (p) => `bbf_ai_model_${p}`;

export const AI_PROVIDERS = {
  anthropic:  { label: 'Anthropic (Claude)', placeholder: 'sk-ant-...', models: ['claude-opus-4-8', 'claude-sonnet-4-6', 'claude-haiku-4-5'] },
  openai:     { label: 'OpenAI (ChatGPT)',   placeholder: 'sk-...',     models: ['gpt-4o', 'gpt-4o-mini', 'o3-mini'] },
  gemini:     { label: 'Google Gemini',      placeholder: 'AIza...',    models: ['gemini-1.5-pro', 'gemini-1.5-flash', 'gemini-2.0-flash'] },
  openrouter: { label: 'OpenRouter',         placeholder: 'sk-or-...',  models: ['openai/gpt-4o', 'anthropic/claude-3.5-sonnet', 'google/gemini-pro-1.5', 'meta-llama/llama-3.1-70b-instruct'] },
};

const read = (k, d = '') => { try { return localStorage.getItem(k) || d; } catch { return d; } };

/** Resolve the currently configured provider/key/model. */
export function loadAiConfig() {
  const provider = AI_PROVIDERS[read(AI_PROVIDER_LS)] ? read(AI_PROVIDER_LS) : 'anthropic';
  const apiKey = read(aiKeyLS(provider));
  const model = read(aiModelLS(provider)) || AI_PROVIDERS[provider].models[0];
  return { provider, apiKey, model };
}
