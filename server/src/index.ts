import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { openDatabase } from './store/db.js';
import { StoreRepository } from './store/repositories.js';
import { WorkBuddyClient } from './upstream/index.js';
import { CryptoBox } from './utils/crypto.js';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const config = loadConfig();
const cryptoBox = new CryptoBox(config.dataDir, config.secretKey);
const db = openDatabase(config.dataDir);
const store = new StoreRepository(db, cryptoBox);

if (config.adminPassword && !store.hasAdminPassword()) {
  store.setAdminPassword(config.adminPassword);
}

const client = new WorkBuddyClient({
  cn: config.upstreamCn,
  authCn: config.upstreamAuthCn,
  global: config.upstreamGlobal,
});

const { app, scheduler } = createApp({
  store,
  crypto: cryptoBox,
  client,
  version: config.version,
});

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webDistDir = path.resolve(__dirname, '../../web/dist');

if (fs.existsSync(webDistDir)) {
  app.get('*', (c) => {
    if (c.req.path.startsWith('/api/') || c.req.path.startsWith('/v1/')) {
      return c.json({ error: 'Not Found' }, 404);
    }
    const reqPath = c.req.path === '/' ? 'index.html' : c.req.path.replace(/^\/+/, '');
    const candidate = path.resolve(webDistDir, reqPath);
    if (
      (candidate === webDistDir || candidate.startsWith(webDistDir + path.sep)) &&
      fs.existsSync(candidate) &&
      fs.statSync(candidate).isFile()
    ) {
      const ext = path.extname(candidate).toLowerCase();
      const buf = fs.readFileSync(candidate);
      return new Response(buf, {
        status: 200,
        headers: {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Cache-Control': reqPath.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
        },
      });
    }
    const indexPath = path.join(webDistDir, 'index.html');
    return c.html(fs.readFileSync(indexPath, 'utf8'));
  });
}

scheduler.start();

const server = serve(
  {
    fetch: app.fetch,
    port: config.port,
    hostname: config.host,
  },
  (info) => {
    console.log(`[WorkBuddy Hub v${config.version}] listening on http://${info.address}:${info.port}`);
    console.log(`[WorkBuddy Hub] data directory: ${config.dataDir}`);
  },
);

const shutdown = () => {
  console.log('\n[WorkBuddy Hub] shutting down...');
  scheduler.stop();
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
