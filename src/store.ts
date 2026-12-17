import { MongoServerError, type Db } from 'mongodb';

import type { RoutineDefinition, StoredRoutine } from './types.js';
import { validateRoutine, type Registry } from './validate.js';

const DUPLICATE_KEY = 11000;
const SAVE_ATTEMPTS = 10;

/**
 * Cada guardado crea una versión nueva e inmutable. La versión publicada es un puntero aparte:
 * publicar o volver atrás es una sola escritura atómica.
 */
export class RoutineStore {
  constructor(
    private readonly db: Db,
    private readonly registry: Registry
  ) {}

  private get versions() {
    return this.db.collection<StoredRoutine>('po_routines');
  }

  private get published() {
    return this.db.collection<{ _id: string; version: number }>('po_published');
  }

  async init(): Promise<void> {
    await this.versions.createIndex({ name: 1, version: -1 }, { unique: true });
  }

  async save(definition: RoutineDefinition): Promise<StoredRoutine> {
    validateRoutine(definition, this.registry);
    const { name, description, steps, limits, output } = definition;
    for (let attempt = 1; ; attempt += 1) {
      const last = await this.versions.findOne({ name }, { sort: { version: -1 } });
      const routine: StoredRoutine = {
        name,
        ...(description !== undefined && { description }),
        steps,
        ...(limits !== undefined && { limits }),
        ...(output !== undefined && { output }),
        version: (last?.version ?? 0) + 1,
        createdAt: new Date(),
      };
      try {
        await this.versions.insertOne({ ...routine });
        return routine;
      } catch (error) {
        // Otro guardado tomó el mismo número de versión: se vuelve a leer el último.
        const raced = error instanceof MongoServerError && error.code === DUPLICATE_KEY;
        if (!raced || attempt >= SAVE_ATTEMPTS) throw error;
      }
    }
  }

  async publish(name: string, version: number): Promise<void> {
    await this.get(name, version);
    await this.published.updateOne({ _id: name }, { $set: { version } }, { upsert: true });
  }

  /** Sin `version`, devuelve la publicada. */
  async get(name: string, version?: number): Promise<StoredRoutine> {
    const wanted = version ?? (await this.published.findOne({ _id: name }))?.version;
    if (wanted === undefined) throw new Error(`La rutina "${name}" no tiene versión publicada`);
    const routine = await this.versions.findOne(
      { name, version: wanted },
      { projection: { _id: 0 } }
    );
    if (!routine) throw new Error(`No existe la rutina "${name}" v${wanted}`);
    return routine;
  }

  async history(name: string): Promise<StoredRoutine[]> {
    return this.versions
      .find({ name }, { projection: { _id: 0 }, sort: { version: -1 } })
      .toArray();
  }
}
