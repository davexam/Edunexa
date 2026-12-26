import express, { type Request, type Response, type NextFunction } from 'express';
import { publicAndAuthRouter } from './routes/publicAndAuth.ts';
import { academicsRouter } from './routes/academics.ts';
import { assessmentsRouter } from './routes/assessments.ts';
import { adminAndAiRouter } from './routes/adminAndAi.ts';
import { ensureDbReady } from './db.ts';

export function createApp() {
  const app = express();

  app.set('trust proxy', true);
  app.use(express.json({ limit: '5mb' }));

  // Basic security headers (no X-Frame-Options to preserve iframe preview)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // Ensure libSQL schema & seed data are initialized before handling any API request
  app.use('/api', (_req, _res, next) => {
    ensureDbReady()
      .then(() => next())
      .catch(next);
  });

  // Mount API routes
  app.use('/api', publicAndAuthRouter);
  app.use('/api', academicsRouter);
  app.use('/api', assessmentsRouter);
  app.use('/api', adminAndAiRouter);

  app.use('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Global error handler for async route failures
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('EduNexa API error:', err);
    if (res.headersSent) return;
    res.status(500).json({ error: 'An unexpected server error occurred. Please try again.' });
  });

  return app;
}
