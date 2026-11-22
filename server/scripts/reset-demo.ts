import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DATA_DIR } from './lib.ts';

/**
 * Deletes the local demo database, attached demo documents and the generated credentials file.
 * Refuses unless the database is marked SYNTHETIC_DEMO and --yes is passed. Stop the server first.
 */
const dbFile = path.join(DATA_DIR, 'aml.db');
if (!fs.existsSync(dbFile)) {
  console.log(`Nothing to reset: ${dbFile} does not exist.`);
  process.exit(0);
}
const db = new DatabaseSync(dbFile);
const row = db.prepare("SELECT value FROM meta WHERE key = 'data_class'").get() as { value?: string } | undefined;
db.close();
if (row?.value !== 'SYNTHETIC_DEMO') {
  console.error('REFUSED: this database is not marked SYNTHETIC_DEMO. Nothing was deleted.');
  process.exit(1);
}
if (!process.argv.includes('--yes')) {
  console.error(`This permanently deletes everything in ${DATA_DIR}. Re-run as: npm run reset-demo -- --yes`);
  process.exit(1);
}
for (const name of ['aml.db', 'aml.db-wal', 'aml.db-shm', 'demo-credentials.txt', 'documents', 'archive', 'archive-key.bin']) {
  fs.rmSync(path.join(DATA_DIR, name), { recursive: true, force: true });
}
console.log('Demo data deleted. Run "npm run seed-demo" to create a fresh synthetic demo.');
