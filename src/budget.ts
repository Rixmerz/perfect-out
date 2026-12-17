import type { LimitReached, Limits, Usage } from './types.js';

/** No se llamó al modelo porque la ejecución llegó a un tope. */
export class LimitError extends Error {
  constructor(readonly reached: LimitReached) {
    const { limit, max, calls, tokens } = reached;
    const what = limit === 'maxCalls' ? 'llamadas al modelo' : 'tokens';
    super(`Se alcanzó el tope de ${max} ${what} por ejecución (${limit}); se usaron ${calls} llamadas y ${tokens} tokens`);
    this.name = 'LimitError';
  }
}

/** Lo que una ejecución lleva gastado, entre todos sus pasos. */
export class Budget {
  reached?: LimitReached;
  private calls = 0;
  private tokens = 0;

  constructor(private readonly limits: Limits) {}

  /** Reserva una llamada antes de hacerla: así las simultáneas tampoco pasan el tope. */
  take(): void {
    const { maxCalls = Infinity, maxTokens = Infinity } = this.limits;
    const limit = this.calls >= maxCalls ? 'maxCalls' : this.tokens >= maxTokens ? 'maxTokens' : undefined;
    if (limit) {
      const reached = { limit, max: this.limits[limit]!, calls: this.calls, tokens: this.tokens } as const;
      this.reached ??= reached;
      throw new LimitError(reached);
    }
    this.calls += 1;
  }

  add({ inputTokens, outputTokens }: Usage): void {
    this.tokens += inputTokens + outputTokens;
    // Con llamadas en curso, el total final se conoce después de haber frenado otra.
    if (this.reached) this.reached.tokens = this.tokens;
  }
}
