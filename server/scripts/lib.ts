import fs from 'node:fs';
import path from 'node:path';
import { one, tx } from '../src/platform/db.ts';
import type { Db } from '../src/platform/db.ts';
import { audit } from '../src/platform/audit.ts';
import { MASTER_ROLE, generatePassword, insertUser, loadUser } from '../src/platform/auth.ts';
import type { AuthUser } from '../src/platform/http.ts';

export const ROOT = path.join(import.meta.dirname, '..', '..');
export const DATA_DIR = path.resolve(ROOT, process.env.AML_DATA_DIR ?? 'data');
export const CREDENTIALS_FILE = path.join(DATA_DIR, 'demo-credentials.txt');

/** Appends generated credentials to a git-ignored local file. They are never printed to the console or committed. */
export function recordCredential(label: string, email: string, password: string): void {
  if (!fs.existsSync(CREDENTIALS_FILE)) {
    fs.writeFileSync(CREDENTIALS_FILE,
      'AML-in-a-Box LOCAL DEMO credentials (synthetic accounts, generated on this machine).\n' +
      'This file is git-ignored. Do not reuse these passwords anywhere else.\n\n');
  }
  fs.appendFileSync(CREDENTIALS_FILE, `${label.padEnd(22)} ${email.padEnd(34)} ${password}\n`);
}

/** Creates the vendor Master Configurer with a random password if none exists. Returns the master user. */
export function ensureMaster(db: Db, fixedPassword?: string): { user: AuthUser; created: boolean } {
  const existing = one(db, 'SELECT user_id FROM user_roles WHERE role = ? LIMIT 1', MASTER_ROLE);
  if (existing) return { user: loadUser(db, existing.user_id)!, created: false };
  const email = (process.env.MASTER_EMAIL ?? 'masteradmin@test.com').toLowerCase();
  const password = fixedPassword ?? generatePassword();
  const id = tx(db, () => {
    const userId = insertUser(db, { orgId: null, email, displayName: 'Master Configurer', roles: [MASTER_ROLE], password, mustChangePassword: false });
    audit(db, { orgId: null, actor: null, category: 'CONFIG', action: 'MASTER_BOOTSTRAPPED', objectType: 'USER', objectId: userId });
    return userId;
  });
  recordCredential('Master Configurer', email, password);
  return { user: loadUser(db, id)!, created: true };
}
