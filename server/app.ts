import express, { type Request, type Response, type NextFunction } from 'express';
import { publicAndAuthRouter } from './routes/publicAndAuth.ts';
import { academicsRouter } from './routes/academics.ts';
import { assessmentsRouter } from './routes/assessments.ts';
import { adminAndAiRouter } from './routes/adminAndAi.ts';
import { ensureDbReady, getDbStatus } from './db.ts';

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

  // Diagnostic endpoint (always returns JSON even before database is configured)
  app.get('/api/health', (_req, res) => {
    getDbStatus()
      .then((dbStatus) => {
        res.status(dbStatus.connected ? 200 : 503).json({
          ok: dbStatus.connected,
          service: 'edunexa-api',
          database: dbStatus,
        });
      })
      .catch((err) => {
        res.status(503).json({
          ok: false,
          service: 'edunexa-api',
          database: {
            connected: false,
            error: err instanceof Error ? err.message : 'Database health check failed.',
          },
        });
      });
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
    const e = err as Error & { code?: string; status?: number };
    const msg = String(e?.message || '');
    if (e?.code === 'DB_CONFIG_ERROR') {
      res.status(503).json({ error: msg });
      return;
    }
    if (/401|UNAUTHORIZED|invalid.*token|auth/i.test(msg) && /libsql|turso|hrana|SERVER_ERROR/i.test(msg)) {
      res.status(503).json({
        error: 'Database authentication failed. Verify TURSO_DATABASE_URL and TURSO_AUTH_TOKEN in Vercel Environment Variables and redeploy.',
      });
      return;
    }
    if (/EROFS|read-only file system/i.test(msg)) {
      res.status(503).json({
        error: 'Database storage is read-only. Configure TURSO_DATABASE_URL and TURSO_AUTH_TOKEN in Vercel Environment Variables and redeploy.',
      });
      return;
    }
    res.status(500).json({ error: 'An unexpected server error occurred. Please try again.' });
  });

  return app;
}
