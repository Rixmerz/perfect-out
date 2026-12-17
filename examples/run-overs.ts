/** Tras `pnpm build`: GEMINI_API_KEY=… MONGO_URL=… node examples/run-overs.ts */
import { MongoClient } from 'mongodb';
import { createEngine, gemini } from 'perfect-out';

import { checks, handlers, oversRoutine } from './overs.ts';

const client = await MongoClient.connect(process.env.MONGO_URL ?? 'mongodb://localhost:27017');
try {
  const engine = await createEngine({
    db: client.db('perfect_out_example'),
    providers: { gemini: gemini({ apiKey: process.env.GEMINI_API_KEY ?? '' }) },
    handlers,
    checks,
  });
  const { version } = await engine.routines.save(oversRoutine);
  await engine.routines.publish('overs', version);
  const text = 'Aerolínea Demo\nSantiago - Madrid: 8%\nSantiago - Lima: 5,5%\nSantiago - Miami: 3%';
  console.log(JSON.stringify(await engine.run('overs', { text }), null, 2));
} finally {
  await client.close();
}
