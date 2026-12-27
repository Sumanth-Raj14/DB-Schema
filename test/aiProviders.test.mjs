import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROVIDERS, isValidProvider, buildRequest, parseResponse, parseError } from '../server/aiProviders.js';

const sample = { apiKey: 'KEY', model: 'M', system: 'SYS', messages: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'yo' }] };

test('isValidProvider recognizes the four providers', () => {
  for (const p of ['anthropic', 'openai', 'gemini', 'openrouter']) assert.ok(isValidProvider(p));
  assert.equal(isValidProvider('cohere'), false);
});

test('openai/openrouter: OpenAI-shaped chat completions with system message + bearer', () => {
  const oa = buildRequest('openai', sample);
  assert.match(oa.url, /api\.openai\.com/);
  assert.equal(oa.headers.Authorization, 'Bearer KEY');
  assert.equal(oa.body.messages[0].role, 'system');
  assert.equal(oa.body.messages.length, 3);
  const or = buildRequest('openrouter', sample);
  assert.match(or.url, /openrouter\.ai/);
  assert.equal(or.headers.Authorization, 'Bearer KEY');
});

test('gemini: key in query, role mapping, systemInstruction', () => {
  const g = buildRequest('gemini', sample);
  assert.match(g.url, /generativelanguage\.googleapis\.com.*key=KEY/);
  assert.deepEqual(g.body.systemInstruction.parts[0], { text: 'SYS' });
  assert.equal(g.body.contents[1].role, 'model'); // assistant -> model
});

test('anthropic: messages endpoint with x-api-key + version header', () => {
  const a = buildRequest('anthropic', sample);
  assert.match(a.url, /api\.anthropic\.com/);
  assert.equal(a.headers['x-api-key'], 'KEY');
  assert.ok(a.headers['anthropic-version']);
  assert.equal(a.body.system, 'SYS');
});

test('parseResponse extracts text per provider', () => {
  assert.equal(parseResponse('openai', { choices: [{ message: { content: 'A' } }] }), 'A');
  assert.equal(parseResponse('openrouter', { choices: [{ message: { content: 'B' } }] }), 'B');
  assert.equal(parseResponse('gemini', { candidates: [{ content: { parts: [{ text: 'C' }, { text: 'D' }] } }] }), 'CD');
  assert.equal(parseResponse('anthropic', { content: [{ type: 'text', text: 'E' }, { type: 'tool_use' }] }), 'E');
});

test('parseError surfaces provider message', () => {
  assert.match(parseError('openai', { error: { message: 'bad key' } }, 401), /bad key/);
  assert.match(parseError('anthropic', {}, 500), /HTTP 500/);
});

test('PROVIDERS carries env key names', () => {
  assert.equal(PROVIDERS.openai.envKey, 'OPENAI_API_KEY');
  assert.equal(PROVIDERS.gemini.envKey, 'GEMINI_API_KEY');
});
