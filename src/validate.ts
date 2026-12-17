import { describesPath, EVIDENCE_KINDS, parseFieldPath } from './evidence.js';
import { placeholders } from './paths.js';
import { compileSchema } from './schema.js';
import type { Check, DocumentReader, Handler, Limits, LlmStep, Provider, RoutineDefinition, Step } from './types.js';

export interface Registry {
  providers: Record<string, Provider>;
  handlers: Record<string, Handler>;
  checks: Record<string, Check>;
  reader?: DocumentReader;
}

export class RoutineValidationError extends Error {
  constructor(readonly problems: string[]) {
    super(`Rutina inválida:\n- ${problems.join('\n- ')}`);
    this.name = 'RoutineValidationError';
  }
}

const STEP_ID = /^[A-Za-z][\w-]*$/;

function pathProblem(path: unknown, available: Set<string>, inForEach = false): string | null {
  if (typeof path !== 'string') return 'hay una ruta que no es texto';
  const [root, id] = path.split('.');
  if (root === 'input') return null;
  if (root === 'item' || root === 'index') {
    return inForEach ? null : `"${path}" solo existe dentro de un paso con forEach`;
  }
  if (root !== 'steps' && root !== 'issues') {
    return `"${path}" debe empezar con input, steps o issues`;
  }
  return id && available.has(id) ? null : `"${path}" apunta a un paso que no existe o va después`;
}

function verifyProblems({ verify, files, outputSchema }: LlmStep, registry: Registry): string[] {
  if (verify === undefined) return [];
  if (!verify || typeof verify !== 'object') return ['verify debe ser un objeto'];
  const problems: string[] = [];
  if (!registry.reader) problems.push('verify necesita un reader registrado en el motor');
  if (verify.file === undefined && !files?.length) problems.push('verify necesita file o files');
  if (verify.dateOrder !== undefined && !['dmy', 'mdy'].includes(verify.dateOrder)) {
    problems.push('verify.dateOrder debe ser dmy o mdy');
  }
  const retries = verify.retries ?? 0;
  if (!Number.isInteger(retries) || retries < 0 || retries > 5) {
    problems.push('verify.retries debe ser un entero entre 0 y 5');
  }
  if (verify.escalate !== undefined) {
    const { model, provider } = verify.escalate ?? {};
    if (typeof model !== 'string' || !model.trim()) problems.push('verify.escalate: falta model');
    if (provider !== undefined && !Object.hasOwn(registry.providers, provider)) {
      problems.push(`verify.escalate: proveedor "${provider}" no registrado`);
    }
  }
  if (!Array.isArray(verify.fields) || !verify.fields.length) {
    return [...problems, 'verify.fields debe tener al menos un campo'];
  }
  for (const field of verify.fields) {
    const keys = parseFieldPath(field?.path);
    if (!keys) problems.push(`verify: ruta "${field?.path}" inválida`);
    // Una ruta mal escrita no verificaría nada y nadie lo notaría.
    else if (!describesPath(outputSchema, keys)) {
      problems.push(`verify: "${field.path}" no existe en outputSchema`);
    }
    if (!EVIDENCE_KINDS.includes(field?.as)) {
      problems.push(`verify: "as" debe ser ${EVIDENCE_KINDS.join(', ')}`);
    }
  }
  return problems;
}

function llmProblems(step: LlmStep, registry: Registry): string[] {
  const problems: string[] = [];
  if (!Object.hasOwn(registry.providers, step.provider)) {
    problems.push(`proveedor "${step.provider}" no registrado`);
  }
  for (const field of ['model', 'system', 'prompt'] as const) {
    if (typeof step[field] !== 'string' || !step[field].trim()) problems.push(`falta ${field}`);
  }
  if (step.check !== undefined && !Object.hasOwn(registry.checks, step.check)) {
    problems.push(`check "${step.check}" no registrado`);
  }
  const attempts = step.maxAttempts ?? 1;
  if (!Number.isInteger(attempts) || attempts < 1 || attempts > 10) {
    problems.push('maxAttempts debe ser un entero entre 1 y 10');
  }
  if (step.onIssues !== undefined && !['fail', 'continue'].includes(step.onIssues)) {
    problems.push('onIssues debe ser fail o continue');
  }
  if (step.files !== undefined && !Array.isArray(step.files)) problems.push('files debe ser una lista');
  if (!step.outputSchema || typeof step.outputSchema !== 'object') {
    problems.push('falta outputSchema');
  } else {
    try {
      compileSchema(step.outputSchema);
    } catch (error) {
      problems.push(`outputSchema inválido: ${(error as Error).message}`);
    }
  }
  problems.push(...verifyProblems(step, registry));
  return problems;
}

function forEachProblems({ forEach }: Step): string[] {
  if (forEach === undefined) return [];
  if (!forEach || typeof forEach !== 'object') return ['forEach debe ser un objeto'];
  const problems: string[] = [];
  const { concurrency = 1, onError = 'fail' } = forEach;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 50) {
    problems.push('forEach.concurrency debe ser un entero entre 1 y 50');
  }
  if (!['fail', 'continue'].includes(onError)) problems.push('forEach.onError debe ser fail o continue');
  return problems;
}

/** Las rutas que se leen una vez por elemento. */
function stepPaths(step: Step): unknown[] {
  const paths: unknown[] = [];
  if (step.type !== 'llm') return paths;
  for (const template of [step.system, step.prompt]) {
    if (typeof template === 'string') paths.push(...placeholders(template));
  }
  if (Array.isArray(step.files)) paths.push(...step.files);
  if (step.verify?.file !== undefined) paths.push(step.verify.file);
  return paths;
}

function limitProblems(limits: Limits | undefined): string[] {
  if (limits === undefined) return [];
  if (!limits || typeof limits !== 'object') return ['limits debe ser un objeto'];
  return Object.entries(limits).flatMap(([name, max]) => {
    // Un tope mal escrito no limitaría nada.
    if (name !== 'maxCalls' && name !== 'maxTokens') return [`limits.${name} no existe: usa maxCalls o maxTokens`];
    return max === undefined || (Number.isInteger(max) && max > 0) ? [] : [`limits.${name} debe ser un entero mayor que 0`];
  });
}

/** Se corre al guardar y otra vez al ejecutar: la base se puede editar a mano. */
export function validateRoutine(routine: RoutineDefinition, registry: Registry): void {
  const problems: string[] = [];
  const available = new Set<string>();
  if (typeof routine.name !== 'string' || !routine.name.trim()) problems.push('falta name');
  if (!Array.isArray(routine.steps) || !routine.steps.length) {
    throw new RoutineValidationError([...problems, 'se necesita al menos un paso']);
  }
  for (const step of routine.steps) {
    const own: string[] = [];
    if (!STEP_ID.test(step.id ?? '')) own.push('id inválido');
    if (available.has(step.id)) own.push('id repetido');
    if (step.type === 'llm') own.push(...llmProblems(step, registry));
    else if (step.type === 'code') {
      if (!Object.hasOwn(registry.handlers, step.handler)) {
        own.push(`handler "${step.handler}" no registrado`);
      }
    } else own.push(`tipo "${(step as { type?: unknown }).type}" desconocido`);
    own.push(...forEachProblems(step));
    const before = [...(step.when ? [step.when.path] : []), ...(step.forEach ? [step.forEach.list] : [])];
    own.push(...before.map((path) => pathProblem(path, available)).filter((problem) => problem !== null));
    for (const path of stepPaths(step)) {
      const problem = pathProblem(path, available, Boolean(step.forEach));
      if (problem) own.push(problem);
    }
    problems.push(...own.map((problem) => `paso "${step.id}": ${problem}`));
    available.add(step.id);
  }
  problems.push(...limitProblems(routine.limits));
  if (routine.output !== undefined) {
    const problem = pathProblem(routine.output, available);
    if (problem) problems.push(`output: ${problem}`);
  }
  if (problems.length) throw new RoutineValidationError(problems);
}
