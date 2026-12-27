// ─────────────────────────────────────────────────────────────
//  Multi-provider AI adapter. Pure request-builder + response-parser
//  for Anthropic, OpenAI (ChatGPT), Google Gemini, and OpenRouter.
//  Network call lives in routes/ai.js; these functions are unit-tested.
// ─────────────────────────────────────────────────────────────

export const PROVIDERS = {
  anthropic:  { label: 'Anthropic (Claude)', defaultModel: 'claude-opus-4-8',  envKey: 'ANTHROPIC_API_KEY' },
  openai:     { label: 'OpenAI (ChatGPT)',   defaultModel: 'gpt-4o',           envKey: 'OPENAI_API_KEY' },
  gemini:     { label: 'Google Gemini',      defaultModel: 'gemini-1.5-pro',   envKey: 'GEMINI_API_KEY' },
  openrouter: { label: 'OpenRouter',         defaultModel: 'openai/gpt-4o',    envKey: 'OPENROUTER_API_KEY' },
};

export function isValidProvider(p) {
  return Object.prototype.hasOwnProperty.call(PROVIDERS, p);
}

// Build { url, headers, body } for a provider's chat endpoint.
export function buildRequest(provider, { apiKey, model, system, messages, maxTokens = 4096 }) {
  const msgs = Array.isArray(messages) ? messages : [];
  switch (provider) {
    case 'openai':
    case 'openrouter': {
      const url = provider === 'openai'
        ? 'https://api.openai.com/v1/chat/completions'
        : 'https://openrouter.ai/api/v1/chat/completions';
      const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` };
      if (provider === 'openrouter') headers['X-Title'] = 'BBF Database Workbench';
      return {
        url, headers,
        body: {
          model,
          max_tokens: maxTokens,
          messages: [...(system ? [{ role: 'system', content: system }] : []), ...msgs],
        },
      };
    }
    case 'gemini': {
      // Key goes in the query string; roles map user/assistant → user/model.
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      return {
        url,
        headers: { 'Content-Type': 'application/json' },
        body: {
          ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
          contents: msgs.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: String(m.content || '') }] })),
          generationConfig: { maxOutputTokens: maxTokens },
        },
      };
    }
    case 'anthropic':
    default: {
      return {
        url: 'https://api.anthropic.com/v1/messages',
        headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
        body: { model, max_tokens: maxTokens, ...(system ? { system } : {}), messages: msgs },
      };
    }
  }
}

// Extract assistant text from a provider's JSON response.
export function parseResponse(provider, json) {
  if (!json) return '';
  switch (provider) {
    case 'openai':
    case 'openrouter':
      return json.choices?.[0]?.message?.content || '';
    case 'gemini':
      return (json.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
    case 'anthropic':
    default:
      return (json.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  }
}

// Best-effort extraction of a provider error message from a non-2xx body.
export function parseError(provider, json, status) {
  return (
    json?.error?.message ||
    json?.error ||
    json?.message ||
    (provider === 'gemini' && json?.error?.status) ||
    `Request failed (HTTP ${status})`
  );
}
