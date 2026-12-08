import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import { ensureDbReady } from './db.ts';
import { tripsRouter } from './routes/trips.ts';
import { membersRouter } from './routes/members.ts';
import { stopsRouter } from './routes/stops.ts';
import { expensesRouter } from './routes/expenses.ts';
import { settlementsRouter } from './routes/settlements.ts';

export const app = express();
app.use(express.json({ limit: '1mb' }));

// Ensure dynamic API responses are never cached by CDN/proxies and DB is initialized
app.use('/api', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  ensureDbReady()
    .then(() => next())
    .catch(next);
});

// Mount domain API routers
app.use(tripsRouter);
app.use(membersRouter);
app.use(stopsRouter);
app.use(expensesRouter);
app.use(settlementsRouter);

// Centralized JSON error handler for unexpected async errors
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error('TripSplit API error:', err);
  if (res.headersSent) return;
  res.status(500).json({ error: 'An internal server error occurred. Please try again.' });
});

export { ensureDbReady };
