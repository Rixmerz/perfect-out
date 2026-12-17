/** Volver a preguntar solo por los datos que no se encontraron en el documento. */
import { parseFieldPath } from './evidence.js';
import type { Evidence, EvidenceKind, JsonSchema } from './types.js';

type Keys = (string | number)[];

const HINTS: Record<EvidenceKind, string> = {
  date: 'a date',
  amount: 'an amount',
  percent: 'a percentage',
  text: 'text, copied exactly as written',
};

/** `filas[2].monto` → `['filas', 2, 'monto']`. */
const keysOf = (path: string): Keys =>
  [...path.matchAll(/\[(\d+)\]|[^.[\]]+/g)].map(([part, index]) => (index === undefined ? part : Number(index)));

const child = (value: unknown, key: string | number): unknown => (value as Record<string | number, unknown>)[key];

/** Copia la salida con un solo dato cambiado; todo lo demás se comparte sin tocar. */
export function withValue(output: unknown, path: string, value: unknown): unknown {
  const replace = (current: unknown, [key, ...rest]: Keys): unknown => {
    if (key === undefined) return value;
    const next = replace(child(current, key), rest);
    return Array.isArray(current)
      ? current.with(key as number, next)
      : { ...(current as object), [key]: next };
  };
  return replace(output, keysOf(path));
}

function descriptionAt(schema: JsonSchema, path: string): string | undefined {
  let current = schema as { properties?: Record<string, JsonSchema>; items?: JsonSchema; description?: string };
  for (const key of parseFieldPath(path.replace(/\[\d+\]/g, '[]'))!) {
    const next = key === null ? current.items : current.properties?.[key];
    if (!next) return undefined;
    current = next;
  }
  return current.description;
}

/** Los datos ya confirmados del mismo elemento: dicen al modelo de qué fila se trata. */
function siblings(evidence: Evidence[], path: string): Record<string, unknown> {
  const element = path.slice(0, path.lastIndexOf('.') + 1);
  const confirmed = evidence.filter(
    (item) => item.found && item.path.startsWith(element) && keysOf(item.path).length === keysOf(path).length
  );
  return Object.fromEntries(confirmed.map((item) => [item.path.slice(element.length), item.value]));
}

export interface Question {
  prompt: string;
  schema: JsonSchema;
  /** Qué elemento de `evidence` responde cada clave de la respuesta. */
  asked: Map<string, number>;
}

/**
 * Pregunta por los datos sin respaldo. `first` es la evidencia de la primera respuesta, en el mismo
 * orden. Los que el modelo declaró ausentes (`null`) solo se preguntan a otro modelo.
 */
export function askAgain(
  prompt: string,
  outputSchema: JsonSchema,
  evidence: Evidence[],
  first: Evidence[],
  includeAbsent: boolean
): Question {
  const asked = new Map<string, number>();
  const properties: Record<string, JsonSchema> = {};
  const lines: string[] = [];
  for (const [index, { path, as, found, value }] of evidence.entries()) {
    if (found || (value === null && !includeAbsent)) continue;
    const key = `v${asked.size + 1}`;
    const context = siblings(evidence, path);
    const description = descriptionAt(outputSchema, path);
    asked.set(key, index);
    // El mismo tipo que la primera vez: `null` es «no está en el documento».
    properties[key] = { type: [typeof first[index]!.value === 'number' ? 'number' : 'string', 'null'] };
    lines.push(
      `- ${key}: ${path}, ${HINTS[as]}${description ? ` (${description})` : ''}.` +
        (value === null ? ' Previous answer: not in the document.' : ` Rejected answer: ${JSON.stringify(value)}.`) +
        (Object.keys(context).length ? ` Same item: ${JSON.stringify(context)}.` : '')
    );
  }
  return {
    asked,
    prompt:
      `${prompt}\n\nThe extraction above is already done. Do not repeat it. These values were not found in the ` +
      `document, so they are probably misread:\n${lines.join('\n')}\n` +
      'Look at the document again, character by character, and answer only these values, in the same format ' +
      'as before. Answer null if the document does not have the value. Never guess.',
    schema: { type: 'object', properties, required: [...asked.keys()], additionalProperties: false },
  };
}
