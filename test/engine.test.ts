import { MongoClient, type Db } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server-core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { checks, handlers, oversRoutine } from '../examples/overs.js';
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
  db = client.db('test');
  await db.dropDatabase();
});

async function setup(answers: unknown[]) {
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
          if (answer instanceof Error) throw answer;
          return {
            text: typeof answer === 'string' ? answer : JSON.stringify(answer),
            usage: { inputTokens: 10, outputTokens: 2 },
          };
        },
      },
    },
  });
  const publish = async (routine: RoutineDefinition) => {
    const { version } = await engine.routines.save(routine);
    await engine.routines.publish(routine.name, version);
  };
  return { engine, requests, publish };
}

const llm = (extra: Partial<LlmStep> = {}): LlmStep => ({
  id: 'a',
  type: 'llm',
  provider: 'gemini',
  model: 'm',
  system: 's',
  prompt: 'p',
  outputSchema: { type: 'object', required: ['n'], properties: { n: { type: 'number' } } },
  ...extra,
});
const text = 'SCL-MAD 8% SCL-LIM 5%';
const mad = { route: 'SCL-MAD', commission: '8%' };
const lim = { route: 'SCL-LIM', commission: '5%' };

describe('flujo de Overs', () => {
  it('reintenta diciendo qué faltó y suma tokens', async () => {
    const { engine, requests, publish } = await setup([{ rows: [mad] }, { rows: [mad, lim] }]);
    await publish(oversRoutine);
    const result = await engine.run<any>('overs', { text });
    expect(requests[1]!.prompt).toContain('Missing percentage 5%');
    expect(result.output.routes.map((r: any) => r.commissionPct)).toEqual([8, 5]);
    expect(result.output.review).toEqual([]);
    expect(result.usage).toEqual({ inputTokens: 20, outputTokens: 4 });
    const run = await db.collection('po_runs').findOne({});
    expect(run).toMatchObject({ status: 'completed', version: 1, usage: result.usage });
    expect(run!.steps).toHaveLength(3);
    expect(run).not.toHaveProperty('input');
  });

  it('se queda con el mejor intento y pasa los problemas a revisión', async () => {
    const { engine, publish } = await setup([{ rows: [mad] }, { rows: [] }]);
    await publish(oversRoutine);
    const { output } = await engine.run<any>('overs', { text });
    expect(output.routes).toHaveLength(1);
    expect(output.review).toEqual(['Missing percentage 5%']);
  });
});

describe('pasos', () => {
  it('reintenta JSON roto y esquema incumplido, y falla al agotar intentos', async () => {
    const { engine, requests, publish } = await setup(['{', { n: 'x' }, { n: 1 }, '{', '{']);
    await publish({ name: 'r', steps: [llm({ maxAttempts: 3 })] });
    expect((await engine.run('r', {})).output).toEqual({ n: 1 });
    expect(requests[2]!.prompt).toContain('/n must be number');
    await publish({ name: 'r', steps: [llm()] });
    await expect(engine.run('r', {})).rejects.toThrow('Salida inválida tras 2 intentos');
    expect(await db.collection('po_runs').countDocuments({ status: 'failed' })).toBe(1);
  });

  it('guarda como fallida una ejecución cuando el proveedor cae', async () => {
    const { engine, publish } = await setup([new Error('HTTP 503')]);
    await publish({ name: 'r', steps: [llm()] });
    await expect(engine.run('r', {})).rejects.toMatchObject({ name: 'RunError', stepId: 'a' });
    expect(await db.collection('po_runs').findOne({})).toMatchObject({
      status: 'failed',
      steps: [{ id: 'a', status: 'failed', error: 'HTTP 503' }],
    });
  });

  it('encadena salidas, omite pasos y no expande plantillas que vienen en los datos', async () => {
    const { engine, requests, publish } = await setup([{ n: 0 }, { n: 2 }]);
    await publish({
      name: 'r',
      output: 'steps.c.n',
      steps: [
        llm({ prompt: '{{input.q}}' }),
        llm({ id: 'b', when: { path: 'steps.a.n' } }),
        llm({ id: 'c', prompt: 'n={{steps.a.n}}', when: { path: 'steps.a.n', equals: 0 } }),
      ],
    });
    const result = await engine.run('r', { q: '{{steps.a}}' });
    expect(result.output).toBe(2);
    expect(requests.map((r) => r.prompt)).toEqual(['{{steps.a}}', 'n=0']);
    expect(result.steps.map((s) => s.status)).toEqual(['completed', 'skipped', 'completed']);
  });

  it('adjunta archivos y rechaza lo que no es archivo', async () => {
    const { engine, requests, publish } = await setup([{ n: 1 }]);
    await publish({ name: 'r', steps: [llm({ files: ['input.pdf'] })] });
    const pdf = { mimeType: 'application/pdf', data: new Uint8Array([1]) };
    await engine.run('r', { pdf });
    expect(requests[0]!.files).toEqual([pdf]);
    await expect(engine.run('r', {})).rejects.toThrow('no es un archivo');
  });
});

describe('rutinas en Mongo', () => {
  it('versiona, publica, vuelve atrás y conserva $ref y $defs', async () => {
    const { engine } = await setup([]);
    const outputSchema = { $defs: { n: { type: 'number' } }, properties: { n: { $ref: '#/$defs/n' } } };
    await engine.routines.save({ name: 'r', steps: [llm({ outputSchema })] });
    await expect(engine.run('r', {})).rejects.toThrow('no tiene versión publicada');
    await engine.routines.save({ name: 'r', steps: [llm({ system: 'nuevo' })] });
    await engine.routines.publish('r', 2);
    await engine.routines.publish('r', 1);
    const active = await engine.routines.get('r');
    expect(active.version).toBe(1);
    expect((active.steps[0] as LlmStep).outputSchema).toEqual(outputSchema);
    await expect(engine.routines.publish('r', 9)).rejects.toThrow('No existe');
  });

  it('guardados simultáneos no pisan versiones', async () => {
    const { engine } = await setup([]);
    const save = () => engine.routines.save({ name: 'r', steps: [llm()] });
    const saved = await Promise.all([save(), save(), save(), save()]);
    expect(saved.map((r) => r.version).sort()).toEqual([1, 2, 3, 4]);
  });

  it('rechaza definiciones inválidas con todos los problemas', async () => {
    const { engine } = await setup([]);
    const bad = {
      name: 'r',
      steps: [
        llm({ provider: 'x', prompt: '{{steps.z.n}}', check: 'toString', outputSchema: { type: 'nope' } }),
        { id: 'a', type: 'code', handler: 'constructor' },
      ],
    } as RoutineDefinition;
    const error: any = await engine.routines.save(bad).catch((e) => e);
    expect(error.name).toBe('RoutineValidationError');
    expect(error.problems).toHaveLength(6);
  });
});
