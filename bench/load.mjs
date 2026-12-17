// Prueba de carga: muchas ejecuciones simultáneas con verificación, lightocr real y MongoDB.
// El modelo es simulado: tarda como Gemini y se equivoca a veces, para que haya repreguntas.
//   node --expose-gc bench/load.mjs [ejecuciones] [simultáneas] [lectores]
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { createReader } from 'lightocr';
import { MongoClient } from 'mongodb';

import { createEngine } from '../dist/index.js';

const { MongoMemoryServer } = createRequire(import.meta.url)('mongodb-memory-server-core');
const at = (path) => new URL(path, import.meta.url);
const [RUNS = 600, PARALLEL = 8, READERS = 2] = process.argv.slice(2).map(Number);
const truth = JSON.parse(readFileSync(at('truth.json'), 'utf8'));
const FORMATS = [['pdf', 'application/pdf'], ['png', 'image/png'], ['jpg', 'image/jpeg']];
const files = Object.keys(truth).flatMap((doc) =>
  FORMATS.map(([extension, mimeType]) => ({ doc, mimeType, data: readFileSync(at(`docs/${doc}.${extension}`)) })),
);

let seed = 7;
const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const object = (properties) => ({ type: 'object', required: Object.keys(properties), properties });
const outputSchema = object({
  firma: { type: 'string' },
  filas: { type: 'array', items: object({ ruta: { type: 'string' }, comision: { type: 'number' }, monto: { type: 'number' }, desde: { type: 'string' }, hasta: { type: 'string' } }) },
});
const fields = [['firma', 'date'], ['filas[].ruta', 'text'], ['filas[].comision', 'percent'], ['filas[].monto', 'amount'], ['filas[].desde', 'date'], ['filas[].hasta', 'date']]
  .map(([path, as]) => ({ path, as }));

/** Responde con los datos verdaderos, con un 5 % de montos alterados; las repreguntas reciben el correcto. */
const provider = {
  async generate({ prompt, schema, files: [file] }) {
    await sleep(800 + random() * 2400);
    const expected = truth[file.doc ?? files.find((item) => item.data === file.data).doc];
    if (!schema.properties.filas) {
      const answers = Object.fromEntries(Object.keys(schema.properties).map((key) => {
        const path = new RegExp(`- ${key}: (\\S+),`).exec(prompt)[1];
        return [key, path.split(/[.[\]]+/).filter(Boolean).reduce((value, part) => value[part], expected)];
      }));
      return { text: JSON.stringify(answers), usage: { inputTokens: 600, outputTokens: 40 } };
    }
    const output = structuredClone(expected);
    for (const row of output.filas) if (random() < 0.05) row.monto += 1;
    return { text: JSON.stringify(output), usage: { inputTokens: 1100, outputTokens: 900 } };
  },
};

const readers = Array.from({ length: READERS }, () => createReader());
let turn = 0;
// Reparte los documentos entre los lectores: cada uno lee uno a la vez.
const reader = { read: (bytes, options) => readers[turn++ % readers.length].read(bytes, options) };
const server = await MongoMemoryServer.create();
const client = await MongoClient.connect(server.getUri());
const db = client.db('carga');
const engine = await createEngine({ db, reader, providers: { gemini: provider } });
await engine.routines.save({
  name: 'convenio',
  steps: [{ id: 'datos', type: 'llm', provider: 'gemini', model: 'm', system: 's', prompt: 'p', files: ['input.doc'], outputSchema, verify: { fields } }],
});
await engine.routines.publish('convenio', 1);

const MB = 2 ** 20;
const samples = [];
const started = performance.now();
const sample = () => {
  const { rss, heapUsed, external, arrayBuffers } = process.memoryUsage();
  samples.push({ s: (performance.now() - started) / 1000, rss: rss / MB, heap: heapUsed / MB, external: (external + arrayBuffers) / MB });
};
const sampler = setInterval(sample, 500);
/** Montón después de recoger la basura, cada 50 ejecuciones: el crecimiento real, sin la que aún no se recogió. */
const settled = [];
const times = [];
let done = 0;
let wrong = 0;
let reviewed = 0;
let next = 0;
await Promise.all(Array.from({ length: PARALLEL }, async () => {
  while (next < RUNS) {
    const file = files[next++ % files.length];
    const begin = performance.now();
    const run = await engine.run('convenio', { doc: { mimeType: file.mimeType, data: file.data } });
    times.push(performance.now() - begin);
    if (JSON.stringify(run.output) !== JSON.stringify(truth[file.doc])) wrong += 1;
    reviewed += run.review.length;
    done += 1;
    if (done % 50 === 0) {
      globalThis.gc();
      settled.push({ runs: done, heap: process.memoryUsage().heapUsed / MB, rss: process.memoryUsage().rss / MB });
    }
  }
}));
clearInterval(sampler);
sample();
const seconds = (performance.now() - started) / 1000;
const stored = await db.collection('po_runs').countDocuments({ status: 'completed' });
await Promise.all(readers.map((item) => item.close()));
await client.close();
await server.stop();

times.sort((a, b) => a - b);
const q = (p) => (times[Math.min(times.length - 1, Math.floor(p * times.length))] / 1000).toFixed(1);
const third = Math.floor(settled.length / 3);
const avg = (rows, key) => rows.reduce((sum, row) => sum + row[key], 0) / rows.length;
const early = settled.slice(1, 1 + third), late = settled.slice(-third);
const slope = (rows, key) => {
  const mx = avg(rows, 'runs'), my = avg(rows, key);
  return rows.reduce((s, r) => s + (r.runs - mx) * (r[key] - my), 0) / rows.reduce((s, r) => s + (r.runs - mx) ** 2, 0);
};
const tail = settled.slice(Math.floor(settled.length / 2));
const peak = (key) => Math.max(...samples.map((row) => row[key])).toFixed(0);
const report = `# Prueba de carga

Generado por \`node --expose-gc bench/load.mjs ${RUNS} ${PARALLEL} ${READERS}\` el ${new Date().toISOString().slice(0, 10)}.
${RUNS} ejecuciones con verificación, ${PARALLEL} a la vez, ${READERS} lectores de \`lightocr\`, en un proceso. Los 36 archivos de
\`gen.py\` en rueda: un tercio PDF con texto, un tercio imagen limpia y un tercio escaneo malo. MongoDB real (en memoria).
El modelo es simulado: tarda de 0,8 a 3,2 s por llamada y altera el 5 % de los montos, que se vuelven a preguntar.
La memoria es la de este proceso, con los lectores; no incluye la de MongoDB.

## Tiempo

- **${RUNS} ejecuciones en ${seconds.toFixed(0)} s: ${(RUNS / seconds * 60).toFixed(0)} por minuto.**
- Por ejecución: mediana ${q(0.5)} s, p95 ${q(0.95)} s, máximo ${q(1)} s.
- Guardadas como completadas en \`po_runs\`: ${stored}. Con un dato distinto al verdadero: ${wrong}. Datos a revisión: ${reviewed}.

## Memoria

- **Máximo: ${peak('rss')} MB** de memoria residente; montón de JavaScript ${peak('heap')} MB; memoria externa ${peak('external')} MB.
- Montón tras recoger la basura: ${avg(early, 'heap').toFixed(1)} MB en el primer tercio y ${avg(late, 'heap').toFixed(1)} MB en el último.
  Pendiente en la segunda mitad: ${(slope(tail, 'heap') * 100).toFixed(2)} MB cada 100 ejecuciones.
- Memoria residente tras recoger la basura: ${avg(early, 'rss').toFixed(0)} MB en el primer tercio y ${avg(late, 'rss').toFixed(0)} MB en el último.
  Pendiente en la segunda mitad: ${(slope(tail, 'rss') * 100).toFixed(1)} MB cada 100 ejecuciones.

| Ejecuciones | Montón tras recoger la basura, MB | Memoria residente, MB |
|---|---|---|
${settled.filter((_, i) => i % Math.max(1, Math.floor(settled.length / 12)) === 0 || i === settled.length - 1).map((row) => `| ${row.runs} | ${row.heap.toFixed(1)} | ${row.rss.toFixed(0)} |`).join('\n')}
`;
writeFileSync(at('load.md'), report);
writeFileSync(at('load.json'), JSON.stringify({ samples, settled }));
console.log(report);
