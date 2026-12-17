import { afterEach, expect, it, vi } from 'vitest';

import { gemini } from '../src/index.js';

const request = { model: 'm', system: 's', prompt: 'p', schema: {}, files: [], options: {} };
const ok = (finishReason = 'STOP') =>
  Response.json({
    candidates: [
      { finishReason, content: { parts: [{ text: 'idea', thought: true }, { text: '{}' }] } },
    ],
    usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 1, thoughtsTokenCount: 2 },
  });
const mockFetch = (...responses: (Response | Error)[]) => {
  const mock = vi.fn(async (_url: string, _init: RequestInit) => {
    const next = responses.shift()!;
    if (next instanceof Error) throw next;
    return next;
  });
  vi.stubGlobal('fetch', mock);
  return mock;
};
const provider = () => gemini({ apiKey: 'changeme', retryDelaysMs: [0, 0] });
afterEach(() => vi.unstubAllGlobals());

it('reintenta 429 y red caída, ignora el razonamiento y cuenta sus tokens', async () => {
  const mock = mockFetch(new Response('', { status: 429 }), new Error('red'), ok());
  const result = await provider().generate({
    ...request,
    files: [{ mimeType: 'application/pdf', data: new Uint8Array([1, 2]) }],
    options: { temperature: 1 },
  });
  expect(result).toEqual({ text: '{}', usage: { inputTokens: 5, outputTokens: 3 } });
  expect(mock).toHaveBeenCalledTimes(3);
  const body = JSON.parse(mock.mock.calls[0]![1].body as string);
  expect(body.contents[0].parts[0].inlineData.data).toBe('AQI=');
  expect(body.generationConfig.temperature).toBe(1);
});

it('no reintenta un 400', async () => {
  const mock = mockFetch(new Response('malo', { status: 400 }));
  await expect(provider().generate(request)).rejects.toThrow('HTTP 400: malo');
  expect(mock).toHaveBeenCalledTimes(1);
});

it('rechaza respuestas cortadas y una clave vacía', async () => {
  mockFetch(ok('MAX_TOKENS'));
  await expect(provider().generate(request)).rejects.toThrow('MAX_TOKENS');
  expect(() => gemini({ apiKey: ' ' })).toThrow('Falta la API key');
});
