import { one, openDb, tx } from '../src/platform/db.ts';
import { audit } from '../src/platform/audit.ts';
import { insertUser } from '../src/platform/auth.ts';
import { createOrganization, saveRoute, setEntitlement } from '../src/platform/master.routes.ts';
import { syncModuleRegistry } from '../src/platform/modules.ts';
import { normalizeDefinition } from '../src/modules/m01-cdd/template.ts';
import { createTemplate, publishTemplate } from '../src/modules/m01-cdd/template.routes.ts';
import { DEMO_COMPANY, DEMO_INDIVIDUAL } from './demo-templates.ts';
import { CREDENTIALS_FILE, DATA_DIR, ensureMaster, recordCredential } from './lib.ts';

const ORG_NAME = 'Demo Realty LLC';
// Test logins chosen by the owner. One shared password for every demo account (synthetic data only; never reuse it anywhere real).
const DEMO_PASSWORD = 'password';

const db = openDb(DATA_DIR);
syncModuleRegistry(db);
const { user: master } = ensureMaster(db, DEMO_PASSWORD);

// Accounts added after the first release: created on any start where they are missing, so an existing demo firm gets them too.
const EXTRA_ACCOUNTS: [string, string, string, string[]][] = [
  ['CDD Maker 2', 'maker1@test.com', 'Mariam Maker', ['CDD_MAKER']],
  ['CDD Checker 2', 'checker1@test.com', 'Chetan Checker', ['CDD_CHECKER']],
];
const existingOrg = one(db, 'SELECT id FROM organizations WHERE name = ?', ORG_NAME);
if (existingOrg) {
  let added = 0;
  for (const [label, email, displayName, roles] of EXTRA_ACCOUNTS) {
    if (one(db, 'SELECT 1 AS x FROM users WHERE lower(email) = ?', email)) continue;
    const id = insertUser(db, { orgId: existingOrg.id, email, displayName, roles, password: DEMO_PASSWORD, mustChangePassword: false });
    audit(db, { orgId: existingOrg.id, actor: master, category: 'CONFIG', action: 'USER_CREATED', objectType: 'USER', objectId: id, details: { roles } });
    recordCredential(label, email, DEMO_PASSWORD); added++;
  }
  console.log(`"${ORG_NAME}" already exists; ${added ? `${added} missing demo account(s) added` : 'nothing changed'}. Use "npm run reset-demo" to start again.`);
} else {
  const accounts: [string, string, string, string[]][] = [
    ['Firm Admin', 'admin@test.com', 'Aisha Admin', ['FIRM_ADMIN']],
    ['CDD Maker', 'maker@test.com', 'Malik Maker', ['CDD_MAKER']],
    ['CDD Checker', 'checker@test.com', 'Chandra Checker', ['CDD_CHECKER']],
    ['Business Head', 'businesshead@test.com', 'Bilal Business Head', ['BUSINESS_HEAD']],
    ['Compliance Officer', 'officer@test.com', 'Omar Officer', ['COMPLIANCE_OFFICER']],
    ['Read-only Auditor', 'auditor@test.com', 'Anya Auditor', ['READ_ONLY_AUDITOR']],
    ...EXTRA_ACCOUNTS,
  ];
  const credentials: [string, string, string][] = [];
  tx(db, () => {
    const orgId = createOrganization(db, master, { name: ORG_NAME, sector: 'REAL_ESTATE', jurisdiction: 'UAE_MAINLAND', maxUsers: 25 });
    for (const m of ['M01', 'M02', 'M03', 'M04', 'M06', 'M07', 'M09', 'M10', 'M11', 'M13', 'M15', 'M16']) setEntitlement(db, master, orgId, m, true, null);
    // Owner-approved route (D-05): one level; any Checker or Compliance Officer other than the maker.
    saveRoute(db, master, orgId, [{ roles: ['CDD_CHECKER', 'COMPLIANCE_OFFICER'] }]);
    for (const [type, name, def] of [
      ['INDIVIDUAL', 'Individual customer (SYNTHETIC DEMO template)', DEMO_INDIVIDUAL],
      ['COMPANY', 'Company customer (SYNTHETIC DEMO template)', DEMO_COMPANY],
    ] as const) {
      const { definition, errors } = normalizeDefinition(def);
      if (errors.length) throw new Error(`Demo template invalid: ${errors.join('; ')}`);
      publishTemplate(db, master, createTemplate(db, master, orgId, type, name, definition));
    }
    for (const [label, email, displayName, roles] of accounts) {
      const password = DEMO_PASSWORD;
      const id = insertUser(db, { orgId, email, displayName, roles, password, mustChangePassword: false });
      audit(db, { orgId, actor: master, category: 'CONFIG', action: 'USER_CREATED', objectType: 'USER', objectId: id, details: { roles } });
      credentials.push([label, email, password]);
    }
  });
  for (const c of credentials) recordCredential(...c);
  console.log(`Seeded "${ORG_NAME}" with 2 demo templates and ${accounts.length} demo users.`);
  console.log(`Sign-in details are in ${CREDENTIALS_FILE}`);
}
db.close();
