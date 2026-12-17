import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';

import type { JsonSchema } from './types.js';

/** Una instancia por esquema: dos rutinas pueden repetir el mismo `$id` sin chocar. */
export function compileSchema(schema: JsonSchema): ValidateFunction {
  return new Ajv2020({ strict: false, allErrors: true, validateFormats: false }).compile(schema);
}

export function schemaIssues(validate: ValidateFunction, value: unknown): string[] {
  if (validate(value)) return [];
  return (validate.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message}`);
}
