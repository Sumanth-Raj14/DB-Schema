import { Router } from 'express';
import { PROVIDERS, isValidProvider, buildRequest, parseResponse, parseError } from '../aiProviders.js';

const router = Router();

router.post('/chat', async (req, res) => {
  try {
    const { provider = 'anthropic', apiKey: clientKey, model, system, messages } = req.body;

    if (!isValidProvider(provider)) {
      return res.status(400).json({ success: false, error: `Unsupported AI provider: ${provider}. Use one of: ${Object.keys(PROVIDERS).join(', ')}` });
    }
    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ success: false, error: 'messages array is required' });
    }

    // Prefer a server-side key (env) so the secret never lives in the client; fall back
    // to a client-supplied key (BYO-key desktop case). Each provider has its own env var.
    const apiKey = process.env[PROVIDERS[provider].envKey] || clientKey;
    if (!apiKey) {
      return res.status(400).json({ success: false, error: `An API key for ${PROVIDERS[provider].label} is required. Set ${PROVIDERS[provider].envKey} on the server, or add a key in AI settings.` });
    }

    const chosenModel = model || PROVIDERS[provider].defaultModel;
    const { url, headers, body } = buildRequest(provider, {
      apiKey, model: chosenModel,
      system: system || 'You are a helpful assistant for the BBF Database Workbench, a universal database tool.',
      messages,
    });

    const upstream = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
    const json = await upstream.json().catch(() => ({}));

    if (!upstream.ok) {
      const message = upstream.status === 401 ? `Invalid ${PROVIDERS[provider].label} API key.` : parseError(provider, json, upstream.status);
      return res.status(upstream.status).json({ success: false, error: message });
    }

    const text = parseResponse(provider, json) || 'I’m not able to help with that request.';
    res.json({ success: true, text, model: chosenModel, provider });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || 'AI request failed' });
  }
});

export default router;
