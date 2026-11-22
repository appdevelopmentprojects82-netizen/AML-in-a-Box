import { openDb } from '../src/platform/db.ts';
import { syncModuleRegistry } from '../src/platform/modules.ts';
import { CREDENTIALS_FILE, DATA_DIR, ensureMaster } from './lib.ts';

const db = openDb(DATA_DIR);
syncModuleRegistry(db);
const { user, created } = ensureMaster(db);
console.log(created
  ? `Master Configurer ${user.email} created. Its generated password is in ${CREDENTIALS_FILE}`
  : `A Master Configurer already exists (${user.email}); nothing changed.`);
db.close();
