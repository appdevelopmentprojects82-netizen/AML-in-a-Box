import fs from 'node:fs';
import { all, one, openDb, run, tx } from '../src/platform/db.ts';
import { audit } from '../src/platform/audit.ts';
import { hashPassword } from '../src/platform/auth.ts';
import { CREDENTIALS_FILE, DATA_DIR } from './lib.ts';

/**
 * DEMO ONLY. Sets the same password on every account, bypassing the 12-character policy, so testers can share
 * one simple sign-in. The password is passed on the command line and is never stored in source.
 * Refuses unless the database is marked SYNTHETIC_DEMO.
 *   node server/scripts/set-demo-password.ts <password> --yes
 */
const password = process.argv[2];
if (!password || password.startsWith('--') || !process.argv.includes('--yes')) {
  console.error('Usage: node server/scripts/set-demo-password.ts <password> --yes');
  process.exit(1);
}
const db = openDb(DATA_DIR);
if (one(db, "SELECT value FROM meta WHERE key = 'data_class'")?.value !== 'SYNTHETIC_DEMO') {
  console.error('REFUSED: this database is not marked SYNTHETIC_DEMO. Nothing was changed.');
  process.exit(1);
}
const users = all(db, 'SELECT id, org_id, email FROM users ORDER BY created_at');
tx(db, () => {
  for (const u of users) {
    run(db, 'UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?', hashPassword(password), u.id);
    audit(db, { orgId: u.org_id, actor: null, category: 'CONFIG', action: 'DEMO_PASSWORD_OVERRIDDEN', objectType: 'USER', objectId: u.id });
  }
  run(db, 'DELETE FROM sessions');
});
fs.writeFileSync(CREDENTIALS_FILE,
  'AML-in-a-Box LOCAL DEMO credentials (synthetic accounts).\n' +
  'All accounts were set to one shared demo password by set-demo-password.ts. This is NOT safe for real data.\n\n' +
  users.map((u) => `${String(u.email).padEnd(34)} ${password}`).join('\n') + '\n');
console.log(`Password set on ${users.length} account(s); all sessions signed out.`);
