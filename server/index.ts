import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import { createApp } from './app.ts';
import { CheeseOpsStore } from './store.ts';
import { assertProductionConfig, safeLog } from './security.ts';

// Load local .env file automatically (zero extra dependency; does not overwrite existing shell env)
const envPath = path.resolve(process.cwd(), '.env');
if (fs.existsSync(envPath)) {
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key && !(key in process.env)) {
      process.env[key] = val;
    }
  }
}

assertProductionConfig();

const uploadsDir = path.resolve(process.cwd(), 'data', 'uploads');
const store = new CheeseOpsStore({ uploadsDir });
const { app } = createApp(store);
const port = Number(process.env.API_PORT || 4000);

// Serve built frontend static bundle if present (production/preview)
const distDir = path.resolve(process.cwd(), 'dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get(/^(?!\/api).*/, (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

app.listen(port, '127.0.0.1', () => {
  safeLog('info', 'server_started', {
    port,
    mode: process.env.STORAGE_MODE || 'local',
    timezone: process.env.BUSINESS_TIMEZONE || 'Asia/Jakarta',
  });
});
