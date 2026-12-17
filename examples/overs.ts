/** Versión reducida de la ingesta de Overs: extraer texto, pedir citas literales, armar. */
import type { Check, Handler, RoutineDefinition } from 'perfect-out';

export const oversRoutine: RoutineDefinition = {
  name: 'overs',
  description: 'Documento de incentivos → bandas de comisión',
  steps: [
    { id: 'extract', type: 'code', handler: 'percentagesInText' },
    {
      id: 'evidence',
      type: 'llm',
      provider: 'gemini',
      model: 'gemini-3.1-flash-lite',
      system: 'You are a LITERAL extractor. Copy text verbatim; never translate, convert or invent.',
      prompt: 'Extract every commission row from this document:\n\n{{input.text}}',
      outputSchema: {
        type: 'object',
        required: ['rows'],
        properties: {
          rows: {
            type: 'array',
            items: {
              type: 'object',
              required: ['route', 'commission'],
              properties: {
                route: { type: 'string', description: 'Route cell, verbatim' },
                commission: { type: 'string', description: 'Percentage, verbatim, e.g. "8%"' },
              },
            },
          },
        },
      },
      check: 'allPercentagesCited',
      maxAttempts: 2,
      onIssues: 'continue',
    },
    { id: 'assemble', type: 'code', handler: 'assembleOver' },
  ],
};

type Evidence = { rows: { route: string; commission: string }[] };

export const handlers: Record<string, Handler> = {
  percentagesInText: ({ input }) => String(input.text).match(/\d+(?:[.,]\d+)?\s?%/g) ?? [],
  assembleOver: ({ steps, issues }) => ({
    routes: (steps.evidence as Evidence).rows.map((row) => ({
      route: row.route,
      commissionPct: Number.parseFloat(row.commission.replace(',', '.')),
    })),
    review: issues.evidence,
  }),
};

export const checks: Record<string, Check> = {
  allPercentagesCited: (output: Evidence, { steps }) => {
    const cited = new Set(output.rows.map((row) => row.commission.replaceAll(' ', '')));
    return (steps.extract as string[])
      .filter((pct) => !cited.has(pct.replaceAll(' ', '')))
      .map((pct) => `Missing percentage ${pct}`);
  },
};
