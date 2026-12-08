import type { IncomingMessage, ServerResponse } from 'node:http';
import { app, ensureDbReady } from './app.ts';

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  await ensureDbReady();
  await new Promise<void>((resolve, reject) => {
    res.once('finish', () => resolve());
    res.once('close', () => resolve());
    app(req as never, res as never, (err?: unknown) => {
      if (err) reject(err);
      else resolve();
    });
  });
}
