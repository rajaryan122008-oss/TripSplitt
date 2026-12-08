import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { app, ensureDbReady } from './server/app.ts';

export { app, ensureDbReady };

const PORT = Number(process.env.PORT) || 3000;

export async function startServer(): Promise<void> {
  await ensureDbReady();

  const isDevLifecycle = process.env.npm_lifecycle_event === 'dev';
  const isProduction =
    process.env.NODE_ENV === 'production' ||
    (!isDevLifecycle &&
      process.env.NODE_ENV !== 'development' &&
      (Boolean(process.env.RENDER) ||
        Boolean(process.env.RAILWAY_ENVIRONMENT) ||
        (Boolean(process.env.K_SERVICE) && process.env.DISABLE_HMR !== 'true')));

  const distDir = path.resolve(process.cwd(), 'dist');
  const distIndexPath = path.join(distDir, 'index.html');
  const useStaticDist = isProduction && fs.existsSync(distIndexPath);

  if (useStaticDist) {
    app.use(express.static(distDir));
    app.get(/^\/(?!api\/).*/, (_req, res) => {
      res.sendFile(distIndexPath);
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`TripSplit server running on http://0.0.0.0:${PORT}`);
  });
}

if (process.env.TRIPSPLIT_NO_LISTEN !== '1') {
  void startServer();
}
