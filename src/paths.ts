import type { Condition, Context } from './types.js';

const PLACEHOLDER = /\{\{\s*([^{}]+?)\s*\}\}/g;

export const placeholders = (template: string): string[] =>
  [...template.matchAll(PLACEHOLDER)].map((match) => match[1]!);

export function resolvePath(ctx: Context, path: string): unknown {
  let current: unknown = ctx;
  for (const key of path.split('.')) {
    if (current === null || typeof current !== 'object' || !Object.hasOwn(current, key)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

/** Una sola pasada: un `{{…}}` que venga dentro de los datos no se vuelve a expandir. */
export function render(template: string, ctx: Context): string {
  return template.replace(PLACEHOLDER, (_, path: string) => {
    const value = resolvePath(ctx, path);
    if (value === undefined) throw new Error(`La plantilla usa "${path}", que no existe`);
    return typeof value === 'string' ? value : JSON.stringify(value);
  });
}

function isPresent(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (value !== null && typeof value === 'object') return Object.keys(value).length > 0;
  return Boolean(value);
}

export function matches(condition: Condition, ctx: Context): boolean {
  const value = resolvePath(ctx, condition.path);
  const result = 'equals' in condition ? value === condition.equals : isPresent(value);
  return condition.not ? !result : result;
}
