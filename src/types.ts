export type JsonSchema = Record<string, unknown>;

/** Archivo de entrada; un paso `llm` lo adjunta con `files: ['input.pdf']`. */
export interface InputFile {
  mimeType: string;
  data: Uint8Array;
}

/** Sin `equals`, se cumple si el valor no es falso ni está vacío. `not` invierte el resultado. */
export interface Condition {
  path: string;
  equals?: unknown;
  not?: boolean;
}

/** Corre el paso una vez por elemento. La salida es una lista en el mismo orden. */
export interface ForEach {
  /** Ruta de la lista. El paso ve cada elemento en `item` y su posición, desde 0, en `index`. */
  list: string;
  /** Elementos a la vez. Por defecto 4. */
  concurrency?: number;
  /** `fail` (por defecto) corta el paso; `continue` deja `null` en ese elemento y sigue. */
  onError?: 'fail' | 'continue';
}

interface BaseStep {
  id: string;
  /** Se evalúa una vez, antes de `forEach`. */
  when?: Condition;
  forEach?: ForEach;
}

/**
 * Cómo buscar un dato en el documento:
 * - `date`: fecha ISO (`2028-11-06`), escrita de cualquier forma (06/11/2028, 6 de noviembre de 2028, 06NOV28).
 * - `amount`: número, con cualquier separador de miles y decimales.
 * - `percent`: número acompañado de `%`.
 * - `text`: las mismas palabras, sin distinguir mayúsculas, tildes ni puntuación.
 */
export type EvidenceKind = 'date' | 'amount' | 'percent' | 'text';

export interface VerifyField {
  /** Ruta dentro de la salida del paso; `[]` recorre una lista: `filas[].monto`. */
  path: string;
  as: EvidenceKind;
}

export interface VerifyConfig {
  /** Ruta del documento. Por defecto, el primero de `files`. */
  file?: string;
  fields: VerifyField[];
  /** Orden de las fechas escritas solo con números. Por defecto `dmy`. */
  dateOrder?: 'dmy' | 'mdy';
  /** Cuántas veces volver a preguntar por los datos sin respaldo, y solo por ellos. Por defecto 1. */
  retries?: number;
  /** Modelo mayor, al que se pregunta una vez por lo que siga sin respaldo. */
  escalate?: ModelChoice;
}

export interface ModelChoice {
  model: string;
  /** Por defecto, el del paso. */
  provider?: string;
  /** Por defecto, las del paso si el proveedor es el mismo. */
  options?: Record<string, unknown>;
}

/** Una vuelta de preguntas por datos sin respaldo. */
export interface Correction {
  model: string;
  usage: Usage;
  asked: string[];
  /** Solo lo que cambió. */
  changed: { path: string; from: unknown; to: unknown }[];
  /** Por qué no hubo respuesta utilizable. La salida queda como estaba. */
  error?: string;
}

export interface Evidence {
  /** Ruta concreta del dato: `filas[2].monto`. */
  path: string;
  as: EvidenceKind;
  /** `null` si al volver a preguntar el modelo dijo que el documento no lo trae. */
  value: string | number | null;
  /** Con respaldo en el documento. Si es falso, faltan `page`, `bbox` y `text`. */
  found: boolean;
  /** Desde 1. */
  page?: number;
  /** `[x0, y0, x1, y1]` desde arriba a la izquierda, en las unidades de la página. */
  bbox?: [number, number, number, number];
  /** Tal como está escrito en el documento. */
  text?: string;
}

/** Un dato que nadie pudo confirmar en el documento. */
export interface ReviewItem {
  step: string;
  path: string;
  as: EvidenceKind;
  /** Lo que quedó en la salida. `null`: según el modelo, el documento no lo trae. */
  value: string | number | null;
}

/** Lo que el motor usa de un lector de `lightocr`. */
export interface DocumentReader {
  read(bytes: Uint8Array, options?: { timeoutMs?: number }): Promise<{ pages: DocumentPage[] }>;
}

export interface DocumentPage {
  number: number;
  lines: { text: string; bbox: [number, number, number, number] }[][];
}

export interface LlmStep extends BaseStep {
  type: 'llm';
  provider: string;
  model: string;
  system: string;
  /** Acepta `{{input.x}}`, `{{steps.id.x}}`, `{{issues.id}}` y, con `forEach`, `{{item.x}}` e `{{index}}`. */
  prompt: string;
  outputSchema: JsonSchema;
  files?: string[];
  /** Opciones propias del proveedor (temperature, thinkingConfig…). */
  options?: Record<string, unknown>;
  /** Handler que revisa la salida y devuelve los problemas encontrados. */
  check?: string;
  /** Intentos totales ante salida inválida o con problemas. Por defecto 2. */
  maxAttempts?: number;
  /** Qué hacer si `check` sigue con problemas al agotar intentos. Por defecto `fail`. */
  onIssues?: 'fail' | 'continue';
  /** Busca los datos de la salida en el documento. Necesita un `reader` en el motor. */
  verify?: VerifyConfig;
}

export interface CodeStep extends BaseStep {
  type: 'code';
  handler: string;
  params?: Record<string, unknown>;
}

export type Step = LlmStep | CodeStep;

/** Topes de una ejecución completa, sumando todos sus pasos. Sin tope por defecto. */
export interface Limits {
  /** Llamadas al modelo: intentos, repreguntas y modelo mayor. */
  maxCalls?: number;
  /**
   * Tokens de entrada y salida. Los de una llamada se conocen al terminar, así que el total puede
   * pasarse por lo que usen las que ya estaban en curso.
   */
  maxTokens?: number;
}

/** Qué tope impidió seguir llamando al modelo, y cuánto se llevaba usado. */
export interface LimitReached {
  limit: keyof Limits;
  max: number;
  calls: number;
  tokens: number;
}

export interface RoutineDefinition {
  name: string;
  description?: string;
  steps: Step[];
  limits?: Limits;
  /** Ruta del resultado final. Por defecto, la salida del último paso. */
  output?: string;
}

export interface StoredRoutine extends RoutineDefinition {
  version: number;
  createdAt: Date;
}

export interface Context {
  input: Record<string, unknown>;
  steps: Record<string, unknown>;
  issues: Record<string, string[]>;
  /** Solo dentro de `forEach`. */
  item?: unknown;
  index?: number;
}

export type Handler = (ctx: Context, params: Record<string, unknown>) => unknown;
export type Check = (output: any, ctx: Context) => string[] | Promise<string[]>;

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

export interface ProviderRequest {
  model: string;
  system: string;
  prompt: string;
  schema: JsonSchema;
  files: InputFile[];
  options: Record<string, unknown>;
}

export interface Provider {
  /** Devuelve el texto crudo; el motor lo parsea y valida. */
  generate(request: ProviderRequest): Promise<{ text: string; usage: Usage }>;
}

/** La salida que se quiere en esta ejecución, en lugar de la guardada en la rutina. */
export interface OutputRequest {
  schema: JsonSchema;
  /** Paso `llm` que la produce. Por defecto, el que da el resultado de la rutina. */
  step?: string;
  /** Qué datos buscar en el documento. Por defecto, los del paso, si existen en `schema`. */
  verify?: VerifyField[];
}

export interface RunOptions {
  /** Por defecto, la publicada. */
  version?: number;
  output?: OutputRequest;
  /** Reemplaza, uno por uno, los topes de la rutina. */
  limits?: Limits;
}

/** Un elemento de `forEach`. Su salida y su evidencia están en la traza del paso. */
export type ItemTrace = Omit<StepTrace, 'id' | 'output' | 'evidence' | 'items'>;

export interface StepTrace {
  id: string;
  status: 'completed' | 'skipped' | 'failed';
  attempts: number;
  durationMs: number;
  usage: Usage;
  issues: string[];
  /** Un resultado por dato pedido en `verify`. */
  evidence?: Evidence[];
  corrections?: Correction[];
  /** Por qué no se pudo leer el documento. Todos los datos quedan sin respaldo. */
  unreadable?: string;
  /** Con `forEach`: uno por elemento, en orden. Faltan los que no alcanzaron a empezar. */
  items?: ItemTrace[];
  output?: unknown;
  error?: string;
}

export interface RunResult<T = unknown> {
  runId: string;
  routine: string;
  version: number;
  output: T;
  /** Datos sin respaldo que debe revisar una persona. Vacía si no hay o no se pidió verificar. */
  review: ReviewItem[];
  /** Solo si un tope dejó algo sin preguntar. La salida es válida, pero con menos comprobaciones. */
  limitReached?: LimitReached;
  steps: StepTrace[];
  usage: Usage;
}
