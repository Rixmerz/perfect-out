import { readFile } from 'node:fs/promises';

import { createReader, type Reader } from 'lightocr';
import { MongoClient, type Db } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server-core';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';

import { withValue } from '../src/correct.js';
import { createEngine, type Check, type LlmStep, type ProviderRequest } from '../src/index.js';

let server: MongoMemoryServer;
let client: MongoClient;
let db: Db;
let reader: Reader;
let doc: { mimeType: string; data: Uint8Array };

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  client = await MongoClient.connect(server.getUri());
  reader = createReader();
  doc = { mimeType: 'application/pdf', data: await readFile(new URL('fixtures/text.pdf', import.meta.url)) };
}, 60_000);
afterAll(async () => {
  await reader?.close();
  await client?.close();
  await server?.stop();
});
beforeEach(async () => {
  db = client.db('correct');
  await db.dropDatabase();
});

const step: LlmStep = {
  id: 'datos',
  type: 'llm',
  provider: 'gemini',
  model: 'm',
  system: 'SISTEMA',
  prompt: 'Extrae las filas',
  files: ['input.doc'],
  outputSchema: {
    type: 'object',
    required: ['filas'],
    properties: {
      nota: { type: 'string' },
      filas: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            ruta: { type: 'string' },
            monto: { type: 'number', description: 'Monto en pesos' },
            desde: { type: ['string', 'null'] },
          },
        },
      },
    },
  },
  verify: {
    fields: [
      { path: 'filas[].ruta', as: 'text' },
      { path: 'filas[].monto', as: 'amount' },
      { path: 'filas[].desde', as: 'date' },
    ],
  },
};
const bogota = { ruta: 'Bogotá', monto: 1063424, desde: '2028-11-06' };
const nunoa = { ruta: 'Ñuñoa', monto: 1383299, desde: '2027-08-19' };

async function run(answers: unknown[], extra: Partial<LlmStep> = {}, checks: Record<string, Check> = {}, input = doc) {
  const used: string[] = [];
  const requests: ProviderRequest[] = [];
  const generate = async (request: ProviderRequest) => {
    const answer = answers[requests.length];
    requests.push(request);
    if (answer instanceof Error) throw answer;
    if (answer === undefined) throw new Error('llamada de más');
    const text = typeof answer === 'string' ? answer : JSON.stringify(answer);
    return { text, usage: { inputTokens: 10, outputTokens: 2 } };
  };
  const engine = await createEngine({
    db,
    reader,
    checks,
    providers: {
      otro: { generate: async (request) => (used.push('otro'), generate(request)) },
      gemini: { generate: async (request) => (used.push('gemini'), generate(request)) },
    },
  });
  const { version } = await engine.routines.save({ name: 'r', steps: [{ ...step, ...extra }] });
  await engine.routines.publish('r', version);
  const result = await engine.run<any>('r', { doc: input });
  return { ...result, trace: result.steps[0]!, requests, used };
}
const unsupported = (trace: { evidence?: { path: string; found: boolean }[] }) =>
  trace.evidence!.filter((item) => !item.found).map((item) => item.path);

it('pregunta solo por los datos sin respaldo y no toca los demás', async () => {
  const first = { nota: 'sin verificar', filas: [{ ...bogota, monto: 1063124 }, { ...nunoa, desde: '2027-08-10' }] };
  const { output, trace, requests, usage } = await run([first, { v1: 1063424, v2: '2027-08-19' }]);

  expect(output).toEqual({ nota: 'sin verificar', filas: [bogota, nunoa] });
  expect(requests).toHaveLength(2);
  const again = requests[1]!;
  expect(again).toMatchObject({ system: 'SISTEMA', files: [doc] });
  expect(again.schema).toEqual({
    type: 'object',
    properties: { v1: { type: ['number', 'null'] }, v2: { type: ['string', 'null'] } },
    required: ['v1', 'v2'],
    additionalProperties: false,
  });
  const questions = again.prompt.split('\n').filter((line) => line.startsWith('- '));
  expect(questions).toEqual([
    '- v1: filas[0].monto, an amount (Monto en pesos). Rejected answer: 1063124. Same item: {"ruta":"Bogotá","desde":"2028-11-06"}.',
    '- v2: filas[1].desde, a date. Rejected answer: "2027-08-10". Same item: {"ruta":"Ñuñoa","monto":1383299}.',
  ]);
  expect(trace.corrections).toEqual([
    {
      model: 'm',
      usage: { inputTokens: 10, outputTokens: 2 },
      asked: ['filas[0].monto', 'filas[1].desde'],
      changed: [
        { path: 'filas[0].monto', from: 1063124, to: 1063424 },
        { path: 'filas[1].desde', from: '2027-08-10', to: '2027-08-19' },
      ],
    },
  ]);
  expect(unsupported(trace)).toEqual([]);
  expect(trace.evidence).toHaveLength(6);
  expect(usage).toEqual({ inputTokens: 20, outputTokens: 4 });
  const stored = await db.collection('po_runs').findOne({});
  expect(stored).toMatchObject({ output, steps: [{ corrections: trace.corrections }] });
});

it('no llama de nuevo si todo tiene respaldo, ni con retries en 0', async () => {
  const good = await run([{ filas: [bogota, nunoa] }]);
  expect(good.requests).toHaveLength(1);
  expect(good.trace).not.toHaveProperty('corrections');

  const wrong = { filas: [{ ...bogota, monto: 1 }] };
  const off = await run([wrong], { verify: { ...step.verify!, retries: 0 } });
  expect(off.requests).toHaveLength(1);
  expect(off.output).toEqual(wrong);
  expect(unsupported(off.trace)).toEqual(['filas[0].monto']);
});

it('una respuesta que intenta cambiar un dato confirmado se descarta', async () => {
  const first = { filas: [{ ...bogota, monto: 1063124 }, nunoa] };
  const { output, trace } = await run([first, { v1: 1063424, filas: [{ ruta: 'Lima' }], v2: 'Lima' }]);
  expect(output).toEqual(first);
  expect(trace.corrections![0]).toMatchObject({ changed: [], error: expect.stringContaining('additional properties') });
  expect(unsupported(trace)).toEqual(['filas[0].monto']);
});

it('otra respuesta sin respaldo no reemplaza a la primera, y cada vuelta pregunta menos', async () => {
  const first = { filas: [{ ...bogota, monto: 5 }, { ...nunoa, monto: 6 }] };
  const answers = [first, { v1: 1063424, v2: 7 }, { v1: 1383299 }];
  const { output, trace, requests } = await run(answers, { verify: { ...step.verify!, retries: 3 } });
  expect(output).toEqual({ filas: [bogota, nunoa] });
  expect(requests).toHaveLength(3);
  expect(trace.corrections!.map(({ asked }) => asked)).toEqual([['filas[0].monto', 'filas[1].monto'], ['filas[1].monto']]);
  expect(requests[2]!.prompt).toContain('Rejected answer: 6.');
});

it('null marca el dato como ausente solo si el esquema lo permite', async () => {
  const first = { filas: [{ ...bogota, monto: 5, desde: '2020-01-01' }] };
  const { output, trace, requests } = await run([first, { v1: null, v2: null }], { verify: { ...step.verify!, retries: 1 } });
  expect(output).toEqual({ filas: [{ ...bogota, monto: 5, desde: null }] });
  expect(trace.evidence!.find(({ path }) => path.endsWith('desde'))).toEqual({
    path: 'filas[0].desde', as: 'date', value: null, found: false,
  });
  expect(unsupported(trace)).toEqual(['filas[0].monto', 'filas[0].desde']);
  expect(requests).toHaveLength(2);
});

it.each([['JSON roto', '{'], ['proveedor caído', new Error('HTTP 503')], ['tipo equivocado', { v1: 'mucho' }]])(
  'si la segunda pregunta falla (%s), se conserva la primera salida',
  async (_, answer) => {
    const first = { filas: [{ ...bogota, monto: 5 }, nunoa] };
    const { output, trace } = await run([first, answer]);
    expect(output).toEqual(first);
    expect(trace.status).toBe('completed');
    expect(trace.corrections![0]!.error).toBeTruthy();
  }
);

it('revisa de nuevo con check lo que se corrigió', async () => {
  const total: Check = (output) => (output.filas[0].monto === 1063424 ? [] : ['El total no cuadra']);
  const extra = { check: 'total', maxAttempts: 1 };
  const first = { filas: [{ ...bogota, monto: 1063124 }] };
  const fixed = await run([first, { v1: 1063424 }], extra, { total });
  expect(fixed.trace.issues).toEqual([]);
  await expect(run([first, { v1: 5 }], extra, { total })).rejects.toThrow('El total no cuadra');
});

const escalate = { model: 'grande' };
const wrong = { filas: [{ ...bogota, monto: 5 }, { ...nunoa, monto: 6 }] };
const review = (path: string, value: unknown, as = 'amount') => ({ step: 'datos', path, as, value });

it('lo que sigue sin respaldo va al modelo mayor, y solo eso', async () => {
  const answers = [wrong, { v1: 1063424, v2: 7 }, { v1: 1383299 }];
  const { output, requests, trace, review: pending, usage } = await run(answers, {
    options: { temperature: 0 },
    verify: { ...step.verify!, escalate },
  });
  expect(output).toEqual({ filas: [bogota, nunoa] });
  expect(requests.map((request) => request.model)).toEqual(['m', 'm', 'grande']);
  expect(requests[2]).toMatchObject({ system: 'SISTEMA', files: [doc], options: { temperature: 0 } });
  expect(Object.keys(requests[2]!.schema.properties as object)).toEqual(['v1']);
  expect(trace.corrections![1]).toEqual({
    model: 'grande',
    usage: { inputTokens: 10, outputTokens: 2 },
    asked: ['filas[1].monto'],
    changed: [{ path: 'filas[1].monto', from: 6, to: 1383299 }],
  });
  expect(pending).toEqual([]);
  expect(usage).toEqual({ inputTokens: 30, outputTokens: 6 });
});

it('el modelo mayor no se usa si ya está todo confirmado', async () => {
  const verify = { ...step.verify!, escalate };
  expect((await run([{ filas: [bogota] }], { verify })).used).toHaveLength(1);
  expect((await run([wrong, { v1: 1063424, v2: 1383299 }], { verify })).used).toHaveLength(2);
});

it('el modelo mayor puede ser de otro proveedor y usarse sin repetir antes', async () => {
  const verify = { ...step.verify!, retries: 0, escalate: { ...escalate, provider: 'otro', options: { x: 1 } } };
  const { used, requests, review: pending } = await run([wrong, { v1: 1063424, v2: 1383299 }], { verify });
  expect(used).toEqual(['gemini', 'otro']);
  expect(requests[1]!.options).toEqual({ x: 1 });
  expect(pending).toEqual([]);
  const { provider: _p, options: _o, ...plain } = verify.escalate;
  const other = await run([wrong, {}], {
    options: { soloGemini: true },
    verify: { ...verify, escalate: { ...plain, provider: 'otro' } },
  });
  expect(other.requests[1]!.options).toEqual({});
});

it('lo que nadie confirma queda para revisión humana, en el resultado y en Mongo', async () => {
  const answers = [wrong, { v1: 1063424, v2: 7 }, { v1: 8 }];
  const { output, review: pending, runId } = await run(answers, { verify: { ...step.verify!, escalate } });
  expect(output).toEqual({ filas: [bogota, { ...nunoa, monto: 6 }] });
  expect(pending).toEqual([review('filas[1].monto', 6)]);
  const waiting = await db.collection('po_runs').find({ 'review.0': { $exists: true } }).toArray();
  expect(waiting).toMatchObject([{ _id: runId, status: 'completed', review: pending }]);
});

it('sin modelo mayor, o si falla, también queda para revisión', async () => {
  const both = [review('filas[0].monto', 5), review('filas[1].monto', 6)];
  expect((await run([wrong, { v1: 1, v2: 2 }])).review).toEqual(both);
  const down = await run([wrong, '{', new Error('HTTP 503')], { verify: { ...step.verify!, escalate } });
  expect(down.review).toEqual(both);
  expect(down.trace.corrections!.map(({ model, error }) => [model, error])).toEqual([
    ['m', 'The answer was not valid JSON'],
    ['grande', 'HTTP 503'],
  ]);
});

it('un dato declarado ausente lo confirma o corrige el modelo mayor', async () => {
  const first = { filas: [{ ...bogota, desde: '2020-01-01' }] };
  const verify = { ...step.verify!, escalate };
  const fixed = await run([first, { v1: null }, { v1: '2028-11-06' }], { verify });
  expect(fixed.output).toEqual({ filas: [bogota] });
  expect(fixed.review).toEqual([]);
  expect(fixed.requests[2]!.prompt).toContain('Previous answer: not in the document.');
  expect(fixed.requests[2]!.schema.properties).toEqual({ v1: { type: ['string', 'null'] } });
  const absent = await run([first, { v1: null }, { v1: null }], { verify });
  expect(absent.output).toEqual({ filas: [{ ...bogota, desde: null }] });
  expect(absent.review).toEqual([review('filas[0].desde', null, 'date')]);
});

it('un modelo que insiste en el error no logra confirmarlo', async () => {
  const first = { filas: [{ ...bogota, monto: 1063124 }, nunoa] };
  const insists = { v1: 1063124 };
  const { output, trace, used, review: pending } = await run([first, insists, insists, insists], {
    verify: { ...step.verify!, retries: 2, escalate },
  });
  expect(used).toHaveLength(4);
  expect(output).toEqual(first);
  expect(trace.corrections!.map(({ model, asked, changed }) => [model, asked, changed])).toEqual([
    ['m', ['filas[0].monto'], []],
    ['m', ['filas[0].monto'], []],
    ['grande', ['filas[0].monto'], []],
  ]);
  expect(pending).toEqual([review('filas[0].monto', 1063124)]);
});

it('un dato que el modelo deja vacío desde el principio no se busca ni se pregunta', async () => {
  const first = { filas: [{ ...bogota, desde: null }, { ruta: 'Ñuñoa' }] };
  const { output, trace, used, review: pending } = await run([first], { verify: { ...step.verify!, escalate } });
  expect(output).toEqual(first);
  expect(used).toHaveLength(1);
  expect(trace.evidence!.map(({ path }) => path)).toEqual(['filas[0].ruta', 'filas[1].ruta', 'filas[0].monto']);
  expect(pending).toEqual([]);
});

it('una lista vacía no tiene nada que verificar', async () => {
  const { trace, used, review: pending } = await run([{ filas: [] }]);
  expect([trace.evidence, pending, used]).toEqual([[], [], ['gemini']]);
});

it.each([
  ['dañado', async () => new TextEncoder().encode('%PDF-1.7 roto'), 'invalid PDF'],
  ['de otro formato', async () => new TextEncoder().encode('PK docx'), 'unsupported format'],
  ['con contraseña', () => readFile(new URL('fixtures/locked.pdf', import.meta.url)), 'password'],
  ['en blanco', () => readFile(new URL('fixtures/blank.pdf', import.meta.url)), 'no tiene texto legible'],
])('un documento %s conserva lo extraído y manda todo a revisión', async (_, data, reason) => {
  const first = { filas: [bogota] };
  const input = { mimeType: 'application/pdf', data: await data() };
  const { output, trace, used, review: pending } = await run([first], { verify: { ...step.verify!, escalate } }, {}, input);
  expect(output).toEqual(first);
  expect(used).toHaveLength(1);
  expect(trace).toMatchObject({ status: 'completed', unreadable: expect.stringContaining(reason) });
  expect(pending).toEqual([
    review('filas[0].ruta', 'Bogotá', 'text'),
    review('filas[0].monto', 1063424),
    review('filas[0].desde', '2028-11-06', 'date'),
  ]);
  expect((await db.collection('po_runs').findOne({}))!.steps[0].unreadable).toBe(trace.unreadable);
  // El lector sigue sirviendo para el siguiente documento.
  expect((await run([first])).review).toEqual([]);
});

it('rechaza un modelo mayor mal configurado', async () => {
  const bad = { ...step.verify!, escalate: { model: ' ', provider: 'nadie' } };
  await expect(run([], { verify: bad })).rejects.toMatchObject({
    problems: [expect.stringContaining('falta model'), expect.stringContaining('"nadie" no registrado')],
  });
});

it('withValue cambia un dato y comparte el resto', () => {
  const output = { a: [{ b: 1, c: {} }, { b: 2 }], d: {} };
  const next = withValue(output, 'a[0].b', 9) as typeof output;
  expect(next).toEqual({ a: [{ b: 9, c: {} }, { b: 2 }], d: {} });
  expect(output.a[0]!.b).toBe(1);
  expect(next.a[1]).toBe(output.a[1]);
  expect(next.a[0]!.c).toBe(output.a[0]!.c);
  expect(withValue([1, 2], '[1]', 3)).toEqual([1, 3]);
});
