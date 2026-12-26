import 'dotenv/config';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { createApp } from './server/app.ts';
import { ensureDbReady } from './server/db.ts';

async function startServer() {
  await ensureDbReady();
  const app = createApp();
  const port = Number(process.env.PORT || 3000);

  const server = http.createServer(app);

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false, watch: null },
      appType: 'spa',
    });
    // Vite 8 still injects transport.connect() in /@vite/client even with hmr:false & ws:false,
    // which attempts wss://<host>:24678 and fails behind HTTPS proxies. Strip only that call
    // while preserving updateStyle, removeStyle, createHotContext, injectQuery, and ErrorOverlay.
    app.get('/@vite/client', async (_req, res, next) => {
      try {
        const result = await vite.transformRequest('/@vite/client');
        if (!result) return next();
        const patched = result.code.replace(
          /transport\.connect\(createHMRHandler\(handleMessage\)\);/g,
          '/* HMR WebSocket disabled */',
        );
        res.status(200).type('application/javascript').send(patched);
      } catch (err) {
        next(err);
      }
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distPath, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  server.listen(port, '0.0.0.0', () => {
    console.log(`EduNexa server listening on http://localhost:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start EduNexa server:', err);
  process.exit(1);
});
