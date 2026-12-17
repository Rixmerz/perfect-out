import type { Provider } from '../types.js';

const BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

export interface GeminiConfig {
  apiKey: string;
  timeoutMs?: number;
  /** Espera antes de cada reintento ante red caída, timeout, 429 o 5xx. */
  retryDelaysMs?: number[];
}

interface GeminiResponse {
  candidates?: {
    finishReason?: string;
    content?: { parts?: { text?: string; thought?: boolean }[] };
  }[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function gemini({
  apiKey,
  timeoutMs = 180_000,
  retryDelaysMs = [2_000, 8_000],
}: GeminiConfig): Provider {
  if (!apiKey?.trim()) throw new Error('Falta la API key de Gemini');

  async function post(model: string, body: string): Promise<GeminiResponse> {
    for (let attempt = 0; ; attempt += 1) {
      const canRetry = attempt < retryDelaysMs.length;
      let failure: Error;
      try {
        const response = await fetch(`${BASE_URL}/${encodeURIComponent(model)}:generateContent`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
          body,
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (response.ok) return (await response.json()) as GeminiResponse;
        const detail = (await response.text()).slice(0, 500);
        failure = new Error(`Gemini respondió HTTP ${response.status}: ${detail}`);
        if (response.status !== 429 && response.status < 500) {
          return Promise.reject(failure);
        }
      } catch (error) {
        failure = new Error(`No se pudo leer la respuesta de Gemini: ${(error as Error).message}`, {
          cause: error,
        });
      }
      if (!canRetry) throw failure;
      await sleep(retryDelaysMs[attempt]!);
    }
  }

  return {
    async generate({ model, system, prompt, schema, files, options }) {
      const payload = await post(
        model,
        JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: [
            {
              role: 'user',
              parts: [
                ...files.map((file) => ({
                  inlineData: {
                    mimeType: file.mimeType,
                    data: Buffer.from(file.data).toString('base64'),
                  },
                })),
                { text: prompt },
              ],
            },
          ],
          generationConfig: {
            temperature: 0,
            ...options,
            responseMimeType: 'application/json',
            responseJsonSchema: schema,
          },
        })
      );
      const candidate = payload.candidates?.[0];
      const reason = candidate?.finishReason ?? payload.promptFeedback?.blockReason;
      if (reason !== 'STOP') throw new Error(`Gemini no completó la respuesta (${reason})`);
      const meta = payload.usageMetadata;
      return {
        text: (candidate?.content?.parts ?? [])
          .filter((part) => !part.thought)
          .map((part) => part.text ?? '')
          .join(''),
        usage: {
          inputTokens: meta?.promptTokenCount ?? 0,
          outputTokens: (meta?.candidatesTokenCount ?? 0) + (meta?.thoughtsTokenCount ?? 0),
        },
      };
    },
  };
}
