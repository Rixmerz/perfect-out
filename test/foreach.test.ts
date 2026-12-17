import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

import { createReader, type Reader } from 'lightocr';
import { MongoClient, type Db } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server-core';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';

import { createEngine, type ForEach, type LlmStep, type ProviderRequest, type RoutineDefinition } from '../src/index.js';

let server: MongoMemoryServer;
let client: MongoClient;
let db: Db;
let reader: Reader;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  client = await MongoClient.connect(server.getUri());
  reader = createReader();
}, 60_000);
afterAll(async () => {
  await reader?.close();
  await client?.close();
  await server?.stop();
});
beforeEach(async () => {
  db = client.db('foreach');
  await db.dropDatabase();
});

const llm = (forEach: Partial<ForEach> = {}, extra: Partial<LlmStep> = {}): LlmStep => ({
  id: 'a',
  type: 'llm',
  provider: 'gemini',
  model: 'm',
  system: 's',
  prompt: '{{index}}:{{item}}',
  outputSchema: { type: 'object', required: ['n'], properties: { n: { type: 'number' } } },
  forEach: { list: 'input.list', ...forEach },
  ...extra,
});

async function setup(steps: RoutineDefinition['steps'], answer: (request: ProviderRequest) => unknown) {
  const state = { active: 0, peak: 0, requests: [] as ProviderRequest[] };
  const engine = await createEngine({
    db,
    reader,
    handlers: {
      doble: ({ item, index }) => ({ doble: (item as number) * 2, index }),
      partir: ({ input }) => String(input.texto).split(','),
      sumar: ({ steps }) => (steps.a as ({ n: number } | null)[]).reduce((sum, item) => sum + (item?.n ?? 0), 0),
    },
    providers: {
      gemini: {
        generate: async (request) => {
          state.requests.push(request);
          state.active += 1;
          state.peak = Math.max(state.peak, state.active);
          try {
            const value = await answer(request);
            return { text: JSON.stringify(value), usage: { inputTokens: 10, outputTokens: 2 } };
          } finally {
            state.active -= 1;
          }
        },
      },
    },
  });
  await engine.routines.save({ name: 'r', steps });
  await engine.routines.publish('r', 1);
  return { engine, state };
}
const numberIn = ({ prompt }: ProviderRequest) => Number(prompt.split('\n')[0]!.split(':')[1]);

it('repite el paso por elemento, conserva el orden y suma los tokens', async () => {
  // El primero es el más lento: el orden no puede depender de quién termina antes.
  const { engine, state } = await setup([llm()], async (request) => {
    await sleep(60 - numberIn(request) * 10);
    return { n: numberIn(request) };
  });
  const { output, steps, usage } = await engine.run('r', { list: [0, 1, 2, 3, 4] });
  expect(output).toEqual([{ n: 0 }, { n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }]);
  expect(state.requests.map(({ prompt }) => prompt).sort()).toEqual(['0:0', '1:1', '2:2', '3:3', '4:4']);
  expect(usage).toEqual({ inputTokens: 50, outputTokens: 10 });
  expect(steps[0]).toMatchObject({ status: 'completed', attempts: 5, usage });
  expect(steps[0]!.items).toHaveLength(5);
  expect((await db.collection('po_runs').findOne({}))!.steps[0].items).toEqual(steps[0]!.items);
});

it.each([
  [1, 1],
  [3, 3],
  [undefined, 4],
  [50, 12],
])('con concurrency %s nunca pasa de %s llamadas a la vez', async (concurrency, limit) => {
  const { engine, state } = await setup([llm(concurrency ? { concurrency } : {})], async () => {
    await sleep(10);
    return { n: 1 };
  });
  await engine.run('r', { list: Array(12).fill(1) });
  expect(state.requests).toHaveLength(12);
  expect(state.peak).toBe(limit);
});

it('los reintentos de un elemento también respetan el límite y no afectan a los demás', async () => {
  const tries = new Map<number, number>();
  const { engine, state } = await setup([llm({ concurrency: 2 })], async (request) => {
    await sleep(5);
    const n = numberIn(request);
    tries.set(n, (tries.get(n) ?? 0) + 1);
    return n === 2 && tries.get(n) === 1 ? { n: 'mal' } : { n };
  });
  const { output, steps } = await engine.run('r', { list: [1, 2, 3] });
  expect(output).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
  expect(steps[0]!.items!.map(({ attempts }) => attempts)).toEqual([1, 2, 1]);
  expect(state.peak).toBe(2);
});

it('encadena: un paso arma la lista, otro la recorre y otro junta los resultados', async () => {
  const { engine } = await setup(
    [
      { id: 'lista', type: 'code', handler: 'partir' },
      llm({ list: 'steps.lista' }),
      { id: 'total', type: 'code', handler: 'sumar' },
    ],
    (request) => ({ n: numberIn(request) })
  );
  expect((await engine.run('r', { texto: '4,5,6' })).output).toBe(15);
});

it('también repite pasos de código, y una lista vacía da una lista vacía', async () => {
  const { engine, state } = await setup([{ id: 'a', type: 'code', handler: 'doble', forEach: { list: 'input.list' } }], () => 0);
  expect((await engine.run('r', { list: [3, 4] })).output).toEqual([{ doble: 6, index: 0 }, { doble: 8, index: 1 }]);
  expect((await engine.run('r', { list: [] })).output).toEqual([]);
  await expect(engine.run('r', { list: 'no' })).rejects.toThrow('"input.list" no es una lista');
  await expect(engine.run('r', {})).rejects.toThrow('"input.list" no es una lista');
  expect(state.requests).toHaveLength(0);
});

it('si un elemento falla, no empieza otros y anota lo gastado', async () => {
  const { engine, state } = await setup([llm({ concurrency: 2 })], async (request) => {
    if (numberIn(request) === 1) throw new Error('HTTP 503');
    await sleep(20);
    return { n: 1 };
  });
  await expect(engine.run('r', { list: [0, 1, 2, 3, 4, 5] })).rejects.toThrow('Falló el paso "a": elemento 1: HTTP 503');
  expect(state).toMatchObject({ active: 0 });
  expect(state.requests).toHaveLength(2);
  const run = await db.collection('po_runs').findOne({});
  expect(run).toMatchObject({ status: 'failed', usage: { inputTokens: 10, outputTokens: 2 } });
  expect(run!.steps[0].items.map(({ status }: { status: string }) => status)).toEqual(['completed', 'failed']);
});

it('con onError continue, el que falla queda en null y los demás siguen', async () => {
  const { engine } = await setup([llm({ onError: 'continue' })], (request) => {
    if (numberIn(request) === 1) throw new Error('HTTP 503');
    return { n: numberIn(request) };
  });
  const { output, steps } = await engine.run('r', { list: [0, 1, 2] });
  expect(output).toEqual([{ n: 0 }, null, { n: 2 }]);
  expect(steps[0]!.items![1]).toMatchObject({ status: 'failed', error: 'HTTP 503' });
});

it('recorre documentos y verifica cada uno contra el suyo', async () => {
  const pdf = async (name: string) => ({
    mimeType: 'application/pdf',
    data: await readFile(new URL(`fixtures/${name}`, import.meta.url)),
  });
  const step = llm({}, { files: ['item'], prompt: 'p', verify: { retries: 0, fields: [{ path: 'n', as: 'amount' }] } });
  const { engine, state } = await setup([step], () => ({ n: 1063424 }));
  const docs = [await pdf('text.pdf'), await pdf('blank.pdf'), await pdf('scan.pdf')];
  const { steps, review } = await engine.run('r', { list: docs });
  expect(state.requests.map(({ files }) => files[0])).toEqual(docs);
  expect(steps[0]!.evidence!.map(({ path, found }) => [path, found])).toEqual([['[0].n', true], ['[1].n', false], ['[2].n', true]]);
  expect(review).toEqual([{ step: 'a', path: '[1].n', as: 'amount', value: 1063424 }]);
  expect(steps[0]!.items![1]!.unreadable).toBeTruthy();
});

it('rechaza un forEach mal definido', async () => {
  const { engine } = await setup([llm()], () => 0);
  const problems = async (step: object) =>
    (await engine.routines.save({ name: 'r', steps: [step] } as RoutineDefinition).catch((e) => e)).problems;
  expect(await problems(llm({ concurrency: 0 }))).toEqual([expect.stringContaining('entre 1 y 50')]);
  expect(await problems(llm({ onError: 'x' as never }))).toEqual([expect.stringContaining('fail o continue')]);
  expect(await problems(llm({ list: 'steps.z' }))).toEqual([expect.stringContaining('no existe o va después')]);
  expect(await problems(llm({ list: 'item.hijos' }))).toEqual([expect.stringContaining('solo existe dentro')]);
  expect(await problems(llm({}, { when: { path: 'item.x' } }))).toEqual([expect.stringContaining('solo existe dentro')]);
  const { forEach: _, ...plain } = llm();
  expect(await problems(plain)).toHaveLength(2);
});
