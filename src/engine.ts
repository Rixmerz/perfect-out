import { randomUUID } from 'node:crypto';

import type { Db } from 'mongodb';

import { Budget, LimitError } from './budget.js';
import { askAgain, withValue } from './correct.js';
import { findEvidence, indexDocument, type DocumentIndex } from './evidence.js';
import { matches, render, resolvePath } from './paths.js';
import { compileSchema, schemaIssues } from './schema.js';
import { RoutineStore } from './store.js';
import type {
  Check,
  Context,
  Correction,
  ForEach,
  InputFile,
  JsonSchema,
  LimitReached,
  LlmStep,
  ModelChoice,
  OutputRequest,
  ReviewItem,
  RunOptions,
  RunResult,
  Step,
  StepTrace,
  StoredRoutine,
  Usage,
} from './types.js';
import { validateRoutine, type Registry } from './validate.js';

export interface EngineConfig extends Partial<Registry> {
  db: Db;
  providers: Registry['providers'];
}

interface RunDocument {
  _id: string;
  routine: string;
  version: number;
  /** Si la llamada pidió otra salida, la versión sola no explica el resultado. */
  requested?: OutputRequest;
  status: 'running' | 'completed' | 'failed';
  steps: StepTrace[];
  usage: Usage;
  startedAt: Date;
  finishedAt?: Date;
  output?: unknown;
  /** Para listar lo pendiente: `{ 'review.0': { $exists: true } }`. */
  review?: ReviewItem[];
  limitReached?: LimitReached;
  error?: string;
}

/** Un PDF puede estar hecho para no terminar nunca de leerse. */
const READ_TIMEOUT_MS = 120_000;

/** Lo que comparten los pasos de una ejecución. */
interface Session {
  budget: Budget;
  /** Dos pasos con el mismo archivo lo leen una vez. */
  documents: Map<InputFile, Promise<DocumentIndex>>;
}

/** El modelo respondió, pero no con lo pedido. */
class InvalidAnswer extends Error {
  constructor(readonly problems: string[]) {
    super(problems.join('; '));
  }
}

/** Un paso `llm` con sus plantillas ya resueltas. */
interface LlmCall {
  step: LlmStep;
  ctx: Context;
  trace: StepTrace;
  session: Session;
  system: string;
  prompt: string;
  files: InputFile[];
  validate: ReturnType<typeof compileSchema>;
  check: Check;
}

export class RunError extends Error {
  constructor(
    readonly runId: string,
    readonly stepId: string,
    cause: Error,
    /** Si la ejecución llegó a un tope. */
    readonly limitReached?: LimitReached
  ) {
    super(`Falló el paso "${stepId}": ${cause.message}`, { cause });
    this.name = 'RunError';
  }
}

const noUsage = (): Usage => ({ inputTokens: 0, outputTokens: 0 });

function addUsage(total: Usage, extra: Usage): void {
  total.inputTokens += extra.inputTokens;
  total.outputTokens += extra.outputTokens;
}

const newTrace = (id: string): StepTrace => ({
  id,
  status: 'completed',
  attempts: 0,
  durationMs: 0,
  usage: noUsage(),
  issues: [],
});

/** Suma los elementos en la traza del paso. Las rutas quedan como en la salida: `[2].monto`. */
function mergeItems(trace: StepTrace, traces: StepTrace[]): void {
  trace.items = [];
  for (const [index, { id: _id, output: _output, evidence, ...item }] of traces.entries()) {
    trace.items.push(item);
    trace.attempts += item.attempts;
    addUsage(trace.usage, item.usage);
    trace.issues.push(...item.issues.map((issue) => `[${index}] ${issue}`));
    if (!evidence) continue;
    trace.evidence ??= [];
    for (const { path, ...rest } of evidence) {
      trace.evidence.push({ path: `[${index}]${path.startsWith('[') ? '' : '.'}${path}`, ...rest });
    }
  }
}

/** La rutina tal como está guardada, salvo el esquema del paso que produce la salida. */
function withOutput(routine: StoredRoutine, { schema, step: id, verify }: OutputRequest): StoredRoutine {
  const target = id ?? (routine.output?.startsWith('steps.') ? routine.output.split('.')[1] : routine.steps.at(-1)?.id);
  const step = routine.steps.find((candidate) => candidate.id === target);
  if (step?.type !== 'llm') {
    const choices = routine.steps.filter(({ type }) => type === 'llm').map((candidate) => candidate.id);
    throw new Error(
      `output: "${target}" no es un paso llm; indica en output.step cuál usa el esquema (${choices.join(', ')})`
    );
  }
  const changed: LlmStep = { ...step, outputSchema: schema };
  if (verify) changed.verify = { ...step.verify, fields: verify };
  return { ...routine, steps: routine.steps.map((candidate) => (candidate === step ? changed : candidate)) };
}

const reviewItems = (steps: StepTrace[]): ReviewItem[] =>
  steps.flatMap(({ id, evidence = [] }) =>
    evidence.filter(({ found }) => !found).map(({ path, as, value }) => ({ step: id, path, as, value }))
  );

function fileAt(ctx: Context, path: string): InputFile {
  const file = resolvePath(ctx, path) as InputFile | undefined;
  if (typeof file?.mimeType !== 'string' || !(file.data instanceof Uint8Array)) {
    throw new Error(`"${path}" no es un archivo { mimeType, data }`);
  }
  return file;
}

function withFeedback(prompt: string, problems: string[]): string {
  if (!problems.length) return prompt;
  return `${prompt}\n\nA previous answer had these problems:\n- ${problems.join('\n- ')}\nAnswer again in full and fix them.`;
}

export class Engine {
  readonly routines: RoutineStore;
  private readonly registry: Registry;
  private readonly db: Db;

  constructor({ db, providers, handlers = {}, checks = {}, reader }: EngineConfig) {
    this.db = db;
    this.registry = { providers, handlers, checks, ...(reader && { reader }) };
    this.routines = new RoutineStore(db, this.registry);
  }

  private get runs() {
    return this.db.collection<RunDocument>('po_runs');
  }

  async run<T = unknown>(
    name: string,
    input: Record<string, unknown>,
    { version, output: requested, limits }: RunOptions = {}
  ): Promise<RunResult<T>> {
    const stored = await this.routines.get(name, version);
    const asked = requested ? withOutput(stored, requested) : stored;
    const routine = { ...asked, limits: { ...stored.limits, ...limits } };
    validateRoutine(routine, this.registry);
    const runId = randomUUID();
    const steps: StepTrace[] = [];
    const usage = noUsage();
    const session: Session = { budget: new Budget(routine.limits), documents: new Map() };
    // `input` no se guarda: puede traer archivos grandes o datos personales.
    await this.runs.insertOne({
      _id: runId,
      routine: name,
      version: routine.version,
      ...(requested && { requested }),
      status: 'running',
      steps,
      usage,
      startedAt: new Date(),
    });
    try {
      const output = (await this.execute(routine, input, runId, steps, usage, session)) as T;
      const review = reviewItems(steps);
      const { reached } = session.budget;
      const limit = reached && { limitReached: reached };
      await this.finish(runId, { status: 'completed', output, review, usage, ...limit });
      return { runId, routine: name, version: routine.version, output, review, steps, usage, ...limit };
    } catch (error) {
      // Si Mongo también falla aquí, importa más el error original.
      await this.finish(runId, {
        status: 'failed',
        error: (error as Error).message,
        usage,
        ...(session.budget.reached && { limitReached: session.budget.reached }),
      }).catch(() => undefined);
      throw error;
    }
  }

  private async finish(runId: string, set: Partial<RunDocument>): Promise<void> {
    await this.runs.updateOne({ _id: runId }, { $set: { ...set, finishedAt: new Date() } });
  }

  private async execute(
    routine: StoredRoutine,
    input: Record<string, unknown>,
    runId: string,
    traces: StepTrace[],
    usage: Usage,
    session: Session
  ): Promise<unknown> {
    const ctx: Context = { input, steps: {}, issues: {} };
    for (const step of routine.steps) {
      const trace = newTrace(step.id);
      const started = performance.now();
      try {
        if (step.when && !matches(step.when, ctx)) {
          trace.status = 'skipped';
          trace.output = null;
        } else {
          const run = step.forEach
            ? this.runForEach(step, step.forEach, ctx, trace, session)
            : this.runStep(step, ctx, trace, session);
          trace.output = (await run) ?? null;
        }
      } catch (error) {
        trace.status = 'failed';
        trace.error = (error as Error).message;
        throw new RunError(runId, step.id, error as Error, session.budget.reached);
      } finally {
        trace.durationMs = Math.round(performance.now() - started);
        addUsage(usage, trace.usage);
        traces.push(trace);
        await this.runs.updateOne({ _id: runId }, { $push: { steps: trace } });
      }
      ctx.steps[step.id] = trace.output;
      ctx.issues[step.id] = trace.issues;
    }
    const path = routine.output ?? `steps.${routine.steps.at(-1)!.id}`;
    const output = resolvePath(ctx, path);
    if (output === undefined) throw new Error(`output: "${path}" no existe en el resultado`);
    return output;
  }

  private async runForEach(
    step: Step,
    { list, concurrency = 4, onError = 'fail' }: ForEach,
    ctx: Context,
    trace: StepTrace,
    session: Session
  ): Promise<unknown[]> {
    const elements = resolvePath(ctx, list);
    if (!Array.isArray(elements)) throw new Error(`forEach: "${list}" no es una lista`);
    const traces: StepTrace[] = [];
    let failure: { index: number; error: Error } | undefined;
    let next = 0;
    const work = async () => {
      while (next < elements.length && !failure) {
        const index = next++;
        const own = (traces[index] = newTrace(step.id));
        const started = performance.now();
        try {
          own.output = (await this.runStep(step, { ...ctx, item: elements[index], index }, own, session)) ?? null;
        } catch (error) {
          own.status = 'failed';
          own.error = (error as Error).message;
          own.output = null;
          if (onError === 'fail') failure ??= { index, error: error as Error };
        } finally {
          own.durationMs = Math.round(performance.now() - started);
        }
      }
    };
    // Si uno falla, los que ya empezaron terminan: sus tokens también se cobran y se anotan.
    await Promise.all(Array.from({ length: Math.min(concurrency, elements.length) }, work));
    mergeItems(trace, traces);
    if (failure) {
      // Lo que sí terminó ya se pagó: queda en la traza.
      trace.output = traces.map((own) => own.output);
      throw new Error(`elemento ${failure.index}: ${failure.error.message}`, { cause: failure.error });
    }
    return traces.map((own) => own.output);
  }

  private async runStep(
    step: Step,
    ctx: Context,
    trace: StepTrace,
    session: Session
  ): Promise<unknown> {
    if (step.type === 'llm') return this.runLlm(step, ctx, trace, session);
    trace.attempts = 1;
    return this.registry.handlers[step.handler]!(ctx, step.params ?? {});
  }

  /** Un documento que no se puede leer es uno sin texto: no respalda nada, pero no anula lo extraído. */
  private async document(file: InputFile, { documents }: Session, trace: StepTrace): Promise<DocumentIndex> {
    let document = documents.get(file);
    if (!document) {
      document = this.registry
        .reader!.read(file.data, { timeoutMs: READ_TIMEOUT_MS })
        .then(({ pages }) => indexDocument(pages));
      documents.set(file, document);
    }
    try {
      const index = await document;
      if (!index.pages.some((page) => page.letters)) trace.unreadable = 'El documento no tiene texto legible';
      return index;
    } catch (error) {
      trace.unreadable = (error as Error).message;
      return { pages: [] };
    }
  }

  private async runLlm(
    step: LlmStep,
    ctx: Context,
    trace: StepTrace,
    session: Session
  ): Promise<unknown> {
    const call: LlmCall = {
      step,
      ctx,
      trace,
      session,
      system: render(step.system, ctx),
      prompt: render(step.prompt, ctx),
      files: (step.files ?? []).map((path) => fileAt(ctx, path)),
      validate: compileSchema(step.outputSchema),
      check: step.check ? this.registry.checks[step.check]! : () => [],
    };
    let { output, issues } = await this.extract(call);
    if (step.verify) {
      const file = fileAt(ctx, step.verify.file ?? step.files![0]!);
      const corrected = await this.verify(call, output, await this.document(file, session, trace));
      if (corrected !== output) issues = await call.check(corrected, ctx);
      output = corrected;
    }
    trace.issues = issues;
    if (issues.length && step.onIssues !== 'continue') {
      throw new Error(`"${step.check}" encontró problemas: ${issues.join('; ')}`);
    }
    return output;
  }

  private async ask(call: LlmCall, prompt: string, schema: JsonSchema, choice: ModelChoice): Promise<unknown> {
    const { step, trace, session, system, files } = call;
    const name = choice.provider ?? step.provider;
    const options = choice.options ?? (name === step.provider ? step.options : undefined) ?? {};
    const provider = this.registry.providers[name]!;
    const { model } = choice;
    const response = await provider.generate({ model, system, prompt, schema, files, options });
    addUsage(trace.usage, response.usage);
    session.budget.add(response.usage);
    try {
      return JSON.parse(response.text);
    } catch {
      throw new InvalidAnswer(['The answer was not valid JSON']);
    }
  }

  /** Reintenta con los problemas como feedback y se queda con el intento que tuvo menos. */
  private async extract(call: LlmCall): Promise<{ output: unknown; issues: string[] }> {
    const { step, ctx, trace, session, prompt, validate, check } = call;
    const maxAttempts = step.maxAttempts ?? 2;
    let best: { output: unknown; issues: string[] } | null = null;
    let problems: string[] = [];
    while (trace.attempts < maxAttempts) {
      let output: unknown;
      try {
        session.budget.take();
        trace.attempts += 1;
        output = await this.ask(call, withFeedback(prompt, problems), step.outputSchema, step);
        problems = schemaIssues(validate, output);
      } catch (error) {
        // Un intento con problemas vale más que ninguno.
        if (error instanceof LimitError && best) break;
        if (!(error instanceof InvalidAnswer)) throw error;
        problems = error.problems;
        continue;
      }
      if (problems.length) continue;
      problems = await check(output, ctx);
      if (!best || problems.length < best.issues.length) best = { output, issues: problems };
      if (!problems.length) break;
    }
    if (!best) throw new Error(`Salida inválida tras ${trace.attempts} intentos: ${problems.join('; ')}`);
    return best;
  }

  /** Marca cada dato y vuelve a preguntar por los que no tienen respaldo. Los confirmados no cambian. */
  private async verify(call: LlmCall, extracted: unknown, document: DocumentIndex): Promise<unknown> {
    const { step, trace, session, prompt, validate } = call;
    const config = step.verify!;
    let output = extracted;
    const first = findEvidence(output, config, document);
    let evidence = first;
    const rounds: ModelChoice[] = Array(config.retries ?? 1).fill({ model: step.model });
    if (config.escalate) rounds.push(config.escalate);
    // Sin documento contra el cual comparar, ninguna respuesta se podría confirmar.
    if (trace.unreadable) rounds.length = 0;
    for (const choice of rounds) {
      const question = askAgain(prompt, step.outputSchema, evidence, first, choice === config.escalate);
      if (!question.asked.size) continue;
      const before = { ...trace.usage };
      const correction: Correction = {
        model: choice.model,
        usage: noUsage(),
        asked: [...question.asked.values()].map((index) => evidence[index]!.path),
        changed: [],
      };
      (trace.corrections ??= []).push(correction);
      let answers: unknown;
      try {
        session.budget.take();
        answers = await this.ask(call, question.prompt, question.schema, choice);
        const problems = schemaIssues(compileSchema(question.schema), answers);
        if (problems.length) throw new InvalidAnswer(problems);
      } catch (error) {
        // Ya hay una salida válida: sin esta respuesta, los datos quedan sin respaldo.
        correction.error = (error as Error).message;
        if (error instanceof LimitError) break;
        continue;
      } finally {
        correction.usage = {
          inputTokens: trace.usage.inputTokens - before.inputTokens,
          outputTokens: trace.usage.outputTokens - before.outputTokens,
        };
      }
      for (const [key, index] of question.asked) {
        const { path, as, value: from } = evidence[index]!;
        const to = (answers as Record<string, string | number | null>)[key]!;
        if (to === from) continue;
        const candidate = withValue(output, path, to);
        if (schemaIssues(validate, candidate).length) continue;
        const proof = findEvidence(candidate, config, document).find((item) => item.path === path && item.as === as);
        // Otra respuesta sin respaldo no es mejor que la primera.
        if (to !== null && !proof?.found) continue;
        output = candidate;
        evidence = evidence.with(index, proof ?? { path, as, value: null, found: false });
        correction.changed.push({ path, from, to });
      }
    }
    trace.evidence = evidence;
    return output;
  }
}

export async function createEngine(config: EngineConfig): Promise<Engine> {
  const engine = new Engine(config);
  await engine.routines.init();
  return engine;
}
