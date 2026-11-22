import path from 'node:path';
import { createApp } from './app.ts';
import { one } from './platform/db.ts';
import { startScreeningJobs } from './modules/m02-sanctions/jobs.ts';

const root = path.join(import.meta.dirname, '..', '..');
const dataDir = path.resolve(root, process.env.AML_DATA_DIR ?? 'data');
const host = process.env.HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? 4000);

const { app, db, store, archive } = createApp({
  dataDir,
  archiveKeyFile: process.env.ARCHIVE_KEY_FILE ? path.resolve(root, process.env.ARCHIVE_KEY_FILE) : undefined,
  webDist: path.join(root, 'web', 'dist'),
  cookieSecure: process.env.COOKIE_SECURE === '1',
});

const server = app.listen(port, host, () => {
  console.log(`AML-in-a-Box prototype (SYNTHETIC DATA ONLY) listening on http://${host}:${port}`);
  console.log(`Database:  ${path.join(dataDir, 'aml.db')}`);
  console.log(`Documents: ${store.describe()}`);
  console.log(`Archive:   ${archive.describe()}`);
  if (!one(db, 'SELECT 1 AS x FROM users LIMIT 1')) {
    console.log('No users exist yet. Run "npm run seed-demo" (or "npm run bootstrap-master") first.');
  }
});

// M02: hourly refresh of the official lists and daily re-screening (M02_JOBS=0 switches the scheduler off).
const stopJobs = process.env.M02_JOBS === '0' ? () => {} : startScreeningJobs(db);
const stop = () => { stopJobs(); server.close(() => { db.close(); process.exit(0); }); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
