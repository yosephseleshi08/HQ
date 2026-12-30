import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import dotenv from 'dotenv';
import express from 'express';
import { fetchSiteFaviconDataUrl, validateExternalHttpUrl } from './server/favicon.ts';

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production' || process.argv.includes('--prod');

app.set('trust proxy', 1);

// Security headers (no X-Frame-Options so AI Studio preview iframe works seamlessly)
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

app.use('/api', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  next();
});

const faviconRate = new Map<string, { count: number; resetAt: number }>();

app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

app.get('/api/favicon', async (req, res) => {
  const key = req.ip || 'local';
  const now = Date.now();
  const entry = faviconRate.get(key);
  if (!entry || now > entry.resetAt) {
    faviconRate.set(key, { count: 1, resetAt: now + 60_000 });
  } else if (entry.count >= 60) {
    res.status(429).json({ error: 'Rate limit exceeded.' });
    return;
  } else {
    entry.count += 1;
  }

  const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
  if (!validateExternalHttpUrl(rawUrl)) {
    res.status(400).json({ error: 'Invalid http/https URL.' });
    return;
  }
  const iconDataUrl = await fetchSiteFaviconDataUrl(rawUrl);
  res.json({ iconDataUrl });
});

// --- Frontend Serving ---

async function startServer() {
  const httpServer = http.createServer(app);

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Yosi HQ listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
