import { readFile } from 'node:fs/promises';

import { createReader, type Reader } from 'lightocr';
import { MongoClient, type Db } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server-core';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';

import { createEngine, type RoutineDefinition } from '../src/index.js';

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
  db = client.db('verify');
  await db.dropDatabase();
});

const row = {
  type: 'object',
  properties: { ruta: { type: 'string' }, comision: { type: 'number' }, monto: { type: 'number' }, desde: { type: 'string' } },
};
const routine: RoutineDefinition = {
  name: 'convenio',
  steps: [
    {
      id: 'datos',
      type: 'llm',
      provider: 'gemini',
      model: 'm',
      system: 's',
      prompt: 'p',
      files: ['input.doc'],
      outputSchema: { type: 'object', properties: { filas: { type: 'array', items: row } } },
      verify: {
        fields: [
          { path: 'filas[].ruta', as: 'text' },
          { path: 'filas[].comision', as: 'percent' },
          { path: 'filas[].monto', as: 'amount' },
          { path: 'filas[].desde', as: 'date' },
        ],
      },
    },
  ],
};
const right = {
  filas: [
    { ruta: 'Bogotá', comision: 8.16, monto: 1063424, desde: '2028-11-06' },
    { ruta: 'Ñuñoa', comision: 3.64, monto: 1383299, desde: '2027-08-19' },
  ],
};
const wrong = { filas: [{ ruta: 'Boyacá', comision: 8.18, monto: 1063124, desde: '2028-11-08' }] };

async function setup(answer: unknown, withReader = true) {
  let reads = 0;
  const engine = await createEngine({
    db,
    providers: {
      gemini: { generate: async () => ({ text: JSON.stringify(answer), usage: { inputTokens: 1, outputTokens: 1 } }) },
    },
    ...(withReader && {
      reader: { read: (bytes, options) => ((reads += 1), reader.read(bytes, options)) },
    }),
  });
  return { engine, reads: () => reads };
}

const pdf = async (name: string) => ({
  mimeType: 'application/pdf',
  data: await readFile(new URL(`fixtures/${name}`, import.meta.url)),
});

it.each(['text.pdf', 'scan.pdf', 'mixed.pdf'])('busca los datos en %s según lo guardado en Mongo', async (name) => {
  // Se escribe directo en la base: la configuración no pasa por el código.
  await db.collection('po_routines').insertOne({ ...routine, version: 1, createdAt: new Date() });
  await db.collection<{ _id: string }>('po_published').insertOne({ _id: 'convenio', version: 1 } as never);

  const good = await (await setup(right)).engine.run('convenio', { doc: await pdf(name) });
  expect(good.output).toEqual(right);
  const evidence = good.steps[0]!.evidence!;
  expect(evidence).toHaveLength(8);
  expect(evidence.filter((item) => !item.found)).toEqual([]);
  expect(evidence.find((item) => item.path === 'filas[1].desde')).toMatchObject({ page: 1, text: '19AUG27' });
  // Dónde dibuja cada dato el generador de los documentos, en puntos.
  for (const [path, x, y] of [['filas[0].ruta', 60, 166], ['filas[0].monto', 310, 166], ['filas[1].desde', 430, 190]] as const) {
    const { bbox } = evidence.find((item) => item.path === path)!;
    expect(Math.abs(bbox![0] - x)).toBeLessThan(8);
    expect(bbox![1]).toBeLessThan(y);
    expect(bbox![3]).toBeGreaterThan(y - 8);
    expect(bbox![3] - bbox![1]).toBeLessThan(20);
  }

  const bad = await (await setup(wrong)).engine.run('convenio', { doc: await pdf(name) });
  expect(bad.steps[0]!.evidence!.map((item) => item.found)).toEqual([false, false, false, false]);
  for (const item of bad.steps[0]!.evidence!) expect(item).not.toHaveProperty('page');
  const stored = await db.collection('po_runs').findOne({ _id: bad.runId as never });
  expect(stored!.steps[0].evidence).toEqual(bad.steps[0]!.evidence);
}, 30_000);

it('cambiar en Mongo qué se verifica cambia la ejecución', async () => {
  const { engine } = await setup(right);
  await engine.routines.save(routine);
  await engine.routines.publish('convenio', 1);
  const step = routine.steps[0]! as Extract<RoutineDefinition['steps'][0], { type: 'llm' }>;
  await db.collection('po_routines').updateOne(
    { name: 'convenio' },
    { $set: { 'steps.0.verify.fields': [{ path: 'filas[].monto', as: 'amount' }] } }
  );
  const { steps } = await engine.run('convenio', { doc: await pdf('text.pdf') });
  expect(steps[0]!.evidence!.map((item) => item.path)).toEqual(['filas[0].monto', 'filas[1].monto']);

  const { verify: _, ...plain } = step;
  await engine.routines.save({ name: 'convenio', steps: [plain] });
  await engine.routines.publish('convenio', 2);
  const without = await engine.run('convenio', { doc: await pdf('text.pdf') });
  expect(without.steps[0]).not.toHaveProperty('evidence');
});

it('dos pasos con el mismo documento lo leen una sola vez', async () => {
  const { engine, reads } = await setup(right);
  const second = { ...routine.steps[0]!, id: 'otra' };
  await engine.routines.save({ name: 'convenio', steps: [routine.steps[0]!, second] });
  await engine.routines.publish('convenio', 1);
  await engine.run('convenio', { doc: await pdf('text.pdf') });
  expect(reads()).toBe(1);
});

it('rechaza una verificación mal definida', async () => {
  const step = routine.steps[0]!;
  const problems = async (verify: unknown, withReader = true, extra = {}) => {
    const { engine } = await setup(right, withReader);
    const error = await engine.routines
      .save({ name: 'convenio', steps: [{ ...step, ...extra, verify }] } as RoutineDefinition)
      .catch((e) => e);
    return error.problems;
  };
  const fields = [{ path: 'filas[].monto', as: 'amount' }];
  expect(await problems({ fields }, false)).toEqual([expect.stringContaining('necesita un reader')]);
  expect(await problems({ fields }, true, { files: undefined })).toEqual([expect.stringContaining('file o files')]);
  expect(await problems({ fields: [] })).toEqual([expect.stringContaining('al menos un campo')]);
  expect(await problems({ fields: [{ path: 'filas[].mnto', as: 'amount' }] })).toEqual([
    expect.stringContaining('"filas[].mnto" no existe en outputSchema'),
  ]);
  expect(await problems({ fields: [{ path: 'filas[0', as: 'money' }], dateOrder: 'ymd' })).toHaveLength(3);
  expect(await problems({ fields, file: 'steps.x.doc' })).toEqual([expect.stringContaining('no existe o va después')]);
});
