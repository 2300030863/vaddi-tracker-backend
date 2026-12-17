import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { loadConfig } from './config.js';
import { createDb } from './models.js';
import { createApp } from './app.js';

const config = loadConfig();
const db = createDb(config.dbUri);
await db.init();

const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../client/dist');
const app = createApp({
  config,
  models: db.models,
  tx: db.tx,
  // In production the API also serves the built web app.
  web: existsSync(dist) ? (a) => {
    a.use(express.static(dist));
    a.use((req, res, next) => (req.method === 'GET' && !req.path.startsWith('/api') ? res.sendFile(path.join(dist, 'index.html')) : next()));
  } : null,
});
app.listen(config.port, () => console.log(`VaddiTrack API on http://localhost:${config.port} (TiDB/MySQL)`));
