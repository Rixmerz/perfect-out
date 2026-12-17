import { MongoClient, type Db } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server-core';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';

import { createEngine, type LlmStep, type ProviderRequest, type RoutineDefinition } from '../src/index.js';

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
  db = client.db('output');
  await db.dropDatabase();
});

const object = (properties: Record<string, object>) => ({
  type: 'object',
  required: Object.keys(properties),
  properties,
});
const saved = object({ nombre: { type: 'string' } });
const total = object({ total: { type: 'number' } });
const llm = (id: string, extra: Partial<LlmStep> = {}): LlmStep => ({
  id,
  type: 'llm',
  provider: 'gemini',
  model: 'm',
  system: 's',
  prompt: 'p',
  outputSchema: saved,
  ...extra,
});

async function setup(steps: RoutineDefinition['steps'], answers: unknown[] | ((request: ProviderRequest) => unknown), output?: string) {
  const requests: ProviderRequest[] = [];
  const engine = await createEngine({
    db,
    handlers: { envolver: ({ steps }) => ({ final: steps.a }) },
    reader: {
      read: async () => ({ pages: [{ number: 1, lines: [[{ text: 'Total $1.500', bbox: [0, 0, 120, 10] }]] }] }),
    },
    providers: {
      gemini: {
        generate: async (request) => {
          requests.push(request);
          const text = JSON.stringify(typeof answers === 'function' ? answers(request) : answers[requests.length - 1]);
          return { text, usage: { inputTokens: 1, outputTokens: 1 } };
        },
      },
    },
  });
  await engine.routines.save({ name: 'r', steps, ...(output && { output }) });
  await engine.routines.publish('r', 1);
  return { engine, requests };
}

it('usa el esquema de la llamada, lo exige al modelo y no cambia la rutina', async () => {
  const { engine, requests } = await setup([llm('a')], [{ nombre: 'mal' }, { total: 1500 }, { nombre: 'Ana' }]);
  const before = await engine.routines.get('r');

  const asked = await engine.run<{ total: number }>('r', {}, { output: { schema: total } });
  expect(asked.output.total).toBe(1500);
  expect(requests.map(({ schema }) => schema)).toEqual([total, total]);
  expect(requests[1]!.prompt).toContain("must have required property 'total'");
  expect(requests[0]).toMatchObject({ model: 'm', system: 's', prompt: 'p' });

  expect((await engine.run('r', {})).output).toEqual({ nombre: 'Ana' });
  expect(requests[2]!.schema).toEqual(saved);
  expect(await engine.routines.get('r')).toEqual(before);
  expect(await engine.routines.history('r')).toHaveLength(1);

  const runs = await db.collection('po_runs').find({}, { sort: { startedAt: 1 } }).toArray();
  expect(runs[0]).toMatchObject({ version: 1, requested: { schema: total }, output: { total: 1500 } });
  expect(runs[1]).not.toHaveProperty('requested');
});

it('dos llamadas a la vez piden salidas distintas', async () => {
  const wanted = [
    { schema: total, answer: { total: 1 } },
    { schema: object({ lista: { type: 'array', items: { type: 'integer' } } }), answer: { lista: [1, 2] } },
    { schema: { type: 'string' }, answer: 'hola' },
  ];
  const { engine } = await setup([llm('a')], ({ schema }) => wanted.find((item) => item.schema === schema)!.answer);
  const results = await Promise.all(wanted.map(({ schema }) => engine.run('r', {}, { output: { schema } })));
  expect(results.map(({ output }) => output)).toEqual(wanted.map(({ answer }) => answer));
});

it('elige el paso que da el resultado, o el indicado', async () => {
  const steps = [llm('a'), llm('b')];
  const last = await setup(steps, [{ nombre: 'x' }, { total: 2 }]);
  expect((await last.engine.run('r', {}, { output: { schema: total } })).output).toEqual({ total: 2 });
  expect(last.requests.map(({ schema }) => schema)).toEqual([saved, total]);

  await db.dropDatabase();
  const byPath = await setup(steps, [{ total: 3 }, { nombre: 'x' }], 'steps.a');
  expect((await byPath.engine.run('r', {}, { output: { schema: total } })).output).toEqual({ total: 3 });

  await db.dropDatabase();
  const code = await setup([llm('a'), { id: 'fin', type: 'code', handler: 'envolver' }], [{ total: 4 }]);
  await expect(code.engine.run('r', {}, { output: { schema: total } })).rejects.toThrow('indica en output.step cuál usa el esquema (a)');
  expect(code.requests).toHaveLength(0);
  const { output } = await code.engine.run('r', {}, { output: { schema: total, step: 'a' } });
  expect(output).toEqual({ final: { total: 4 } });
});

it('acepta $ref y $defs, y los guarda en la ejecución', async () => {
  const { engine } = await setup([llm('a')], [{ total: 5 }]);
  const schema = { $defs: { monto: { type: 'number' } }, ...object({ total: { $ref: '#/$defs/monto' } }) };
  const { runId, output } = await engine.run('r', {}, { output: { schema } });
  expect(output).toEqual({ total: 5 });
  expect((await db.collection('po_runs').findOne({ _id: runId as never }))!.requested.schema).toEqual(schema);
});

it('rechaza un esquema inválido sin llamar al modelo ni registrar la ejecución', async () => {
  const { engine, requests } = await setup([llm('a')], []);
  for (const schema of [{ type: 'nope' }, undefined, 'texto']) {
    await expect(engine.run('r', {}, { output: { schema } as never })).rejects.toThrow('outputSchema');
  }
  expect(requests).toHaveLength(0);
  expect(await db.collection('po_runs').countDocuments()).toBe(0);
});

it('la llamada también dice qué verificar en la salida nueva', async () => {
  const verify = { retries: 0, fields: [{ path: 'nombre', as: 'text' as const }] };
  const { engine } = await setup([llm('a', { files: ['input.pdf'], verify })], [{ total: 1500 }, { total: 9 }]);
  const input = { pdf: { mimeType: 'application/pdf', data: new Uint8Array(1) } };
  await expect(engine.run('r', input, { output: { schema: total } })).rejects.toThrow('"nombre" no existe en outputSchema');

  const fields = [{ path: 'total', as: 'amount' as const }];
  const good = await engine.run('r', input, { output: { schema: total, verify: fields } });
  expect(good.steps[0]!.evidence).toMatchObject([{ path: 'total', found: true, page: 1 }]);
  const bad = await engine.run('r', input, { output: { schema: total, verify: fields } });
  expect(bad.review).toEqual([{ step: 'a', path: 'total', as: 'amount', value: 9 }]);
});
