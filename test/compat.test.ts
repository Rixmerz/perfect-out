/** Rutinas guardadas por la primera versión del motor, antes de verify, forEach, limits y output. */
import { readFile } from 'node:fs/promises';

import { MongoClient, type Db } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server-core';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { checks, handlers } from '../examples/overs.js';
import { createEngine, type ProviderRequest } from '../src/index.js';

const saved = JSON.parse(await readFile(new URL('fixtures/rutinas-0.1.json', import.meta.url), 'utf8'));
const inputs: Record<string, Record<string, unknown>> = {
  overs: { text: 'SCL-MAD 8% SCL-LIM 5%' },
  mezcla: { q: 'hola {{steps.a}}', doc: { mimeType: 'application/pdf', data: new Uint8Array([1]) } },
};
let server: MongoMemoryServer;
let client: MongoClient;
let db: Db;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  client = await MongoClient.connect(server.getUri());
  db = client.db('compat');
  await db.collection('po_routines').insertMany(structuredClone(saved.po_routines));
  await db.collection('po_published').insertMany(structuredClone(saved.po_published));
}, 60_000);
afterAll(async () => {
  await client?.close();
  await server?.stop();
});

it.each(saved.cases as any[])('$name pide y devuelve lo mismo que antes', async ({ name, answers, ...expected }) => {
  const requests: ProviderRequest[] = [];
  const engine = await createEngine({
    db,
    handlers,
    checks,
    providers: {
      gemini: {
        generate: async (request) => {
          const answer = answers[requests.length];
          requests.push(request);
          const text = typeof answer === 'string' ? answer : JSON.stringify(answer);
          return { text, usage: { inputTokens: 10, outputTokens: 2 } };
        },
      },
    },
  });
  const before = await db.collection('po_routines').find().toArray();
  const result = await engine.run(name, inputs[name]!);
  expect(result.version).toBe(2);
  expect(requests.map(({ files, ...request }) => ({ ...request, files: files.length }))).toEqual(expected.requests);
  expect(result.output).toEqual(expected.output);
  expect(result.usage).toEqual(expected.usage);
  expect(result.steps.map(({ durationMs: _, ...step }) => step)).toEqual(expected.steps);
  expect(result.review).toEqual([]);
  expect(result).not.toHaveProperty('limitReached');
  expect(await db.collection('po_routines').find().toArray()).toEqual(before);
});
