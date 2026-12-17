import { MongoClient, type Db } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server-core';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';

import { createEngine, RunError, type Limits, type LlmStep, type RoutineDefinition } from '../src/index.js';

let server: MongoMemoryServer;
let client: MongoClient;
let db: Db;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  client = await MongoClient.connect(server.getUri());
}, 60_000);
afterAll(async () => {
  await client?.close();
  await server?.stop();
});
beforeEach(async () => {
  db = client.db('limits');
  await db.dropDatabase();
});

const llm = (id: string, extra: Partial<LlmStep> = {}): LlmStep => ({
  id,
  type: 'llm',
  provider: 'gemini',
  model: 'm',
  system: 's',
  prompt: 'p',
  outputSchema: { type: 'object', required: ['n'], properties: { n: { type: 'number' } } },
  ...extra,
});

/** Cada llamada usa 100 tokens: 90 de entrada y 10 de salida. */
async function setup(steps: RoutineDefinition['steps'], limits: Limits | undefined, answers: unknown[] = []) {
  const state = { calls: 0 };
  const engine = await createEngine({
    db,
    checks: { nunca: () => ['Falta algo'] },
    reader: {
      read: async () => ({ pages: [{ number: 1, lines: [[{ text: 'Total $1.500', bbox: [0, 0, 120, 10] }]] }] }),
    },
    providers: {
      gemini: {
        generate: async () => {
          const answer = answers[state.calls] ?? { n: 1 };
          state.calls += 1;
          await sleep(5);
          return { text: JSON.stringify(answer), usage: { inputTokens: 90, outputTokens: 10 } };
        },
      },
    },
  });
  await engine.routines.save({ name: 'r', steps, ...(limits && { limits }) });
  await engine.routines.publish('r', 1);
  return { engine, state };
}
const failure = (run: Promise<unknown>): Promise<RunError> =>
  run.then(() => { throw new Error('debía fallar'); }, (error) => error);
const input = { pdf: { mimeType: 'application/pdf', data: new Uint8Array(1) } };
const verified = llm('a', { files: ['input.pdf'], verify: { retries: 3, escalate: { model: 'g' }, fields: [{ path: 'n', as: 'amount' }] } });

it('sin topes, o sin alcanzarlos, no informa nada', async () => {
  const free = await setup([llm('a'), llm('b')], undefined);
  expect(await free.engine.run('r', {})).not.toHaveProperty('limitReached');
  await db.dropDatabase();
  // Llegar justo al tope no deja nada sin hacer.
  const exact = await setup([llm('a'), llm('b')], { maxCalls: 2, maxTokens: 200 });
  expect(await exact.engine.run('r', {})).not.toHaveProperty('limitReached');
  expect(await db.collection('po_runs').findOne({})).not.toHaveProperty('limitReached');
});

it.each([
  [{ maxCalls: 2 }, { limit: 'maxCalls', max: 2, calls: 2, tokens: 200 }, 'Se alcanzó el tope de 2 llamadas al modelo por ejecución (maxCalls)'],
  [{ maxTokens: 150 }, { limit: 'maxTokens', max: 150, calls: 2, tokens: 200 }, 'Se alcanzó el tope de 150 tokens por ejecución (maxTokens)'],
] as const)('con %o frena entre pasos y dice cuál tope fue', async (limits, limitReached, message) => {
  const { engine, state } = await setup([llm('a'), llm('b'), llm('c')], limits);
  const error = await failure(engine.run('r', {}));
  expect(error).toBeInstanceOf(RunError);
  expect(error).toMatchObject({ stepId: 'c', limitReached });
  expect(error.message).toContain(message);
  expect(error.message).toContain('se usaron 2 llamadas y 200 tokens');
  expect(state.calls).toBe(2);
  const run = await db.collection('po_runs').findOne({ _id: error.runId as never });
  expect(run).toMatchObject({ status: 'failed', limitReached, error: error.message, usage: { inputTokens: 180, outputTokens: 20 } });
  expect(run!.steps.map(({ status, attempts }: { status: string; attempts: number }) => [status, attempts])).toEqual([
    ['completed', 1], ['completed', 1], ['failed', 0],
  ]);
});

it('cuenta los intentos fallidos', async () => {
  const bad = { n: 'x' };
  const { engine, state } = await setup([llm('a', { maxAttempts: 10 })], { maxCalls: 3 }, [bad, bad, bad, bad]);
  expect((await failure(engine.run('r', {}))).limitReached).toMatchObject({ limit: 'maxCalls', calls: 3 });
  expect(state.calls).toBe(3);
});

it('cuenta las repreguntas y el modelo mayor, y conserva la salida', async () => {
  const wrong = { n: 5 };
  const { engine, state } = await setup([verified], { maxCalls: 3 }, [wrong, wrong, wrong, wrong, wrong]);
  const result = await engine.run('r', input);
  expect(state.calls).toBe(3);
  expect(result.output).toEqual(wrong);
  expect(result.limitReached).toEqual({ limit: 'maxCalls', max: 3, calls: 3, tokens: 300 });
  expect(result.review).toEqual([{ step: 'a', path: 'n', as: 'amount', value: 5 }]);
  expect(result.steps[0]!.corrections!.at(-1)!.error).toContain('Se alcanzó el tope de 3 llamadas');
  expect(await db.collection('po_runs').findOne({})).toMatchObject({ status: 'completed', limitReached: result.limitReached });
});

it('conserva el mejor intento aunque tenga problemas', async () => {
  const step = llm('a', { check: 'nunca', maxAttempts: 5 });
  const kept = await setup([{ ...step, onIssues: 'continue' }], { maxCalls: 2 });
  const result = await kept.engine.run('r', {});
  expect(result).toMatchObject({ output: { n: 1 }, limitReached: { limit: 'maxCalls' } });
  expect(result.steps[0]).toMatchObject({ attempts: 2, issues: ['Falta algo'] });
  await db.dropDatabase();
  const strict = await setup([step], { maxCalls: 2 });
  expect(await failure(strict.engine.run('r', {}))).toMatchObject({ limitReached: { limit: 'maxCalls' } });
});

it('las llamadas simultáneas no pasan el tope de llamadas, y los tokens solo por las que estaban en curso', async () => {
  const each = (concurrency: number) => llm('a', { forEach: { list: 'input.list', concurrency, onError: 'continue' } });
  const list = Array(20).fill(0);
  const calls = await setup([each(8)], { maxCalls: 5 });
  const limited = await calls.engine.run<unknown[]>('r', { list });
  expect(calls.state.calls).toBe(5);
  expect(limited.output.filter(Boolean)).toHaveLength(5);
  expect(limited.limitReached).toEqual({ limit: 'maxCalls', max: 5, calls: 5, tokens: 500 });
  expect(limited.steps[0]!.items![19]!.error).toContain('Se alcanzó el tope');

  await db.dropDatabase();
  const tokens = await setup([each(4)], { maxTokens: 450 });
  const { usage } = await tokens.engine.run('r', { list });
  expect(tokens.state.calls).toBeGreaterThanOrEqual(5);
  expect(usage.inputTokens + usage.outputTokens).toBeLessThanOrEqual(450 + 4 * 100);
});

it('si el tope corta un forEach, lo terminado queda en la traza', async () => {
  const step = llm('a', { forEach: { list: 'input.list', concurrency: 1 } });
  const { engine } = await setup([step], { maxCalls: 2 });
  const error = await failure(engine.run('r', { list: [1, 2, 3] }));
  expect(error.message).toContain('elemento 2: Se alcanzó el tope de 2 llamadas');
  expect((await db.collection('po_runs').findOne({}))!.steps[0].output).toEqual([{ n: 1 }, { n: 1 }, null]);
});

it('la llamada cambia un tope sin perder el otro, y cada ejecución empieza de cero', async () => {
  const { engine, state } = await setup([llm('a'), llm('b'), llm('c')], { maxCalls: 1, maxTokens: 250 });
  expect((await failure(engine.run('r', {}))).limitReached).toMatchObject({ limit: 'maxCalls', calls: 1 });
  expect((await engine.run('r', {}, { limits: { maxCalls: 3 } })).output).toEqual({ n: 1 });
  state.calls = 0;
  const error = await failure(engine.run('r', {}, { limits: { maxCalls: 9, maxTokens: 100 } }));
  expect(error.limitReached).toMatchObject({ limit: 'maxTokens', max: 100 });
  expect((await engine.routines.get('r')).limits).toEqual({ maxCalls: 1, maxTokens: 250 });
});

it('rechaza topes mal escritos, al guardar y en la llamada', async () => {
  const { engine, state } = await setup([llm('a')], undefined);
  for (const limits of [{ maxCalls: 0 }, { maxTokens: 1.5 }, { maxCalls: '3' }, { maxToken: 10 }]) {
    await expect(engine.routines.save({ name: 'r', steps: [llm('a')], limits } as never)).rejects.toThrow('limits.');
    await expect(engine.run('r', {}, { limits } as never)).rejects.toThrow('limits.');
  }
  expect(state.calls).toBe(0);
});
