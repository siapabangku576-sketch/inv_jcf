import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import { createApp } from './app.ts';
import { CheeseOpsStore } from './store.ts';
import { assertProductionConfig, safeLog } from './security.ts';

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
