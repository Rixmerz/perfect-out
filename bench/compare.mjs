// Compara con Gemini real el mismo paso sin verificar, verificando, y verificando con modelo mayor.
// Escribe results.md y results.json. Necesita GEMINI_API_KEY, `pnpm build` y los documentos de gen.py.
// Otros modelos: SMALL=… LARGE=… OUT=nombre RESOLUTIONS=normal node bench/compare.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createReader } from 'lightocr';
import { MongoClient } from 'mongodb';

import { createEngine, gemini } from '../dist/index.js';

const { MongoMemoryServer } = createRequire(import.meta.url)('mongodb-memory-server-core');
const at = (path) => new URL(path, import.meta.url);
const truth = JSON.parse(readFileSync(at('truth.json'), 'utf8'));
const SMALL = process.env.SMALL ?? 'gemini-3.1-flash-lite';
const LARGE = process.env.LARGE ?? 'gemini-3.8-flash';
const OUT = process.env.OUT ?? 'results';
// Los modelos que no son lite piensan por defecto y pueden tardar más de un minuto por llamada.
const SMALL_OPTIONS = SMALL.includes('lite') ? {} : { thinkingConfig: { thinkingLevel: 'LOW' } };
const WORKERS = 4;

const object = (properties) => ({ type: 'object', required: Object.keys(properties), properties });
const day = { type: 'string', description: 'YYYY-MM-DD' };
const outputSchema = object({
  firma: { ...day, description: 'Fecha de firma, YYYY-MM-DD' },
  filas: {
    type: 'array',
    items: object({
      ruta: { type: 'string', description: 'Origen – Destino' },
      comision: { type: 'number', description: 'Porcentaje' },
      monto: { type: 'number' },
      desde: day,
      hasta: day,
    }),
  },
});
const fields = [
  ['firma', 'date'], ['filas[].ruta', 'text'], ['filas[].comision', 'percent'], ['filas[].monto', 'amount'],
  ['filas[].desde', 'date'], ['filas[].hasta', 'date'],
].map(([path, as]) => ({ path, as }));
const escalate = {
  model: LARGE,
  options: { mediaResolution: 'MEDIA_RESOLUTION_HIGH', thinkingConfig: { thinkingLevel: 'LOW' } },
};
const MODES = {
  'Sin verificar': undefined,
  'Verificando': { fields },
  'Verificando + modelo mayor': { fields, escalate },
};
const FORMATS = { 'PDF con texto': ['pdf', 'application/pdf'], 'Imagen limpia': ['png', 'image/png'], 'Escaneo malo': ['jpg', 'image/jpeg'] };
const ALL_RESOLUTIONS = { normal: {}, baja: { mediaResolution: 'MEDIA_RESOLUTION_LOW' } };
const RESOLUTIONS = Object.fromEntries(
  Object.entries(ALL_RESOLUTIONS).filter(([name]) => (process.env.RESOLUTIONS ?? 'normal,baja').split(',').includes(name)),
);

const plain = (value) => (typeof value === 'string' ? value.toLowerCase().replace(/[\s–—-]/g, '') : value);
/** Todos los datos esperados con lo que salió. Una fila de más cuenta como un error. */
function compare(output, expected) {
  const pairs = [['firma', output.firma, expected.firma]];
  expected.filas.forEach((row, i) => {
    for (const key of Object.keys(row)) pairs.push([`filas[${i}].${key}`, output.filas[i]?.[key], row[key]]);
  });
  for (let i = expected.filas.length; i < output.filas.length; i += 1) pairs.push([`filas[${i}]`, 'de más', undefined]);
  return { total: pairs.length, wrong: pairs.filter(([, got, want]) => plain(got) !== plain(want)).map(([path]) => path) };
}

const server = await MongoMemoryServer.create();
const client = await MongoClient.connect(server.getUri());
const jobs = Object.keys(RESOLUTIONS).flatMap((resolution) =>
  Object.keys(FORMATS).flatMap((format) =>
    Object.keys(truth).flatMap((doc) => Object.keys(MODES).map((mode) => ({ resolution, format, doc, mode }))),
  ),
);
const base = gemini({ apiKey: process.env.GEMINI_API_KEY });
const results = [];
let next = 0;
await Promise.all(
  Array.from({ length: WORKERS }, async (_, worker) => {
    // Cada uno con su lector y su base: la espera de otro no cuenta en el tiempo.
    const reader = createReader();
    const tokens = {};
    const provider = {
      generate: async (request) => {
        const answer = await base.generate(request);
        const sum = (tokens[request.model] ??= { inputTokens: 0, outputTokens: 0, calls: 0 });
        sum.inputTokens += answer.usage.inputTokens;
        sum.outputTokens += answer.usage.outputTokens;
        sum.calls += 1;
        return answer;
      },
    };
    const engine = await createEngine({ db: client.db(`w${worker}`), reader, providers: { gemini: provider } });
    for (const mode of Object.keys(MODES)) {
      for (const resolution of Object.keys(RESOLUTIONS)) {
        const verify = MODES[mode] && { verify: MODES[mode] };
        const name = `${mode} ${resolution}`;
        const { version } = await engine.routines.save({
          name,
          steps: [{
            id: 'datos', type: 'llm', provider: 'gemini', model: SMALL, options: { ...RESOLUTIONS[resolution], ...SMALL_OPTIONS }, files: ['input.doc'],
            system: 'Extraes datos de convenios, sin inventar ni omitir.', prompt: 'Extrae los datos del convenio.', outputSchema, ...verify,
          }],
        });
        await engine.routines.publish(name, version);
      }
    }
    await reader.read(readFileSync(at('docs/doc00.pdf'))); // El arranque del lector ocurre una vez por proceso.
    while (next < jobs.length) {
      const job = jobs[next++];
      const [extension, mimeType] = FORMATS[job.format];
      const doc = { mimeType, data: readFileSync(at(`docs/${job.doc}.${extension}`)) };
      for (const key of Object.keys(tokens)) delete tokens[key];
      const started = performance.now();
      const run = await engine.run(`${job.mode} ${job.resolution}`, { doc });
      const ms = performance.now() - started;
      const { total, wrong } = compare(run.output, truth[job.doc]);
      const review = run.review.map(({ path }) => path);
      results.push({ ...job, total, wrong, review, ms, tokens: structuredClone(tokens) });
    }
    await reader.close();
  }),
);
await client.close();
await server.stop();
writeFileSync(at(`${OUT}.json`), JSON.stringify(results));

const sum = (rows, value) => rows.reduce((total, row) => total + value(row), 0);
const median = (rows) => rows.map(({ ms }) => ms).sort((a, b) => a - b)[rows.length >> 1];
const mean = (rows, model, kind) => Math.round(sum(rows, ({ tokens }) => tokens[model]?.[kind] ?? 0) / rows.length);
const line = (label, rows) => {
  const total = sum(rows, (row) => row.total);
  const wrong = sum(rows, (row) => row.wrong.length);
  const verified = rows[0].mode !== 'Sin verificar';
  const inReview = sum(rows, ({ wrong: bad, review }) => bad.filter((path) => review.includes(path)).length);
  const reviewed = sum(rows, ({ review }) => review.length);
  return `| ${[
    label, `${total - wrong}/${total} (${(100 * (total - wrong) / total).toFixed(1)} %)`,
    `${rows.filter((row) => !row.wrong.length).length}/${rows.length}`,
    verified ? wrong - inReview : wrong, verified ? `${reviewed} (${inReview} con error)` : '—',
    `${mean(rows, SMALL, 'inputTokens')} + ${mean(rows, SMALL, 'outputTokens')}`,
    `${mean(rows, LARGE, 'inputTokens')} + ${mean(rows, LARGE, 'outputTokens')}`,
    `${(median(rows) / 1000).toFixed(1)} s`,
  ].join(' | ')} |`;
};
const HEAD = `| Modo | Datos correctos | Documentos perfectos | Errores sin avisar | A revisión humana | Tokens ${SMALL} | Tokens ${LARGE} | Tiempo mediano |
|---|---|---|---|---|---|---|---|`;
const table = (filter) => [HEAD, ...Object.keys(MODES).map((mode) => line(mode, results.filter((row) => row.mode === mode && filter(row))))].join('\n');
const report = `# Con y sin verificación

Generado por \`SMALL=${SMALL} LARGE=${LARGE} node bench/compare.mjs\` el ${new Date().toISOString().slice(0, 10)}, con Gemini real: \`${SMALL}\` y, como modelo mayor, \`${LARGE}\` con \`thinkingLevel: LOW\`.
12 documentos inventados de una página, en 4 diseños: tabla en español, tabla en inglés, texto corrido y tabla sin bordes. Cada uno como PDF con texto, imagen limpia y escaneo malo.
Los tokens son el promedio por documento, entrada + salida. Una sola corrida por caso.

${Object.keys(RESOLUTIONS).map((resolution) => `## Resolución ${resolution}

${Object.keys(FORMATS).map((format) => `### ${format}\n\n${table((row) => row.resolution === resolution && row.format === format)}`).join('\n\n')}

### Los tres formatos juntos

${table((row) => row.resolution === resolution)}`).join('\n\n')}
`;
writeFileSync(at(`${OUT}.md`), report);
