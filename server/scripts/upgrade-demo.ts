import { one, openDb, run, tx } from '../src/platform/db.ts';
import { createTemplate, publishTemplate } from '../src/modules/m01-cdd/template.routes.ts';
import { normalizeDefinition } from '../src/modules/m01-cdd/template.ts';
import { saveRoute, setEntitlement } from '../src/platform/master.routes.ts';
import { syncModuleRegistry } from '../src/platform/modules.ts';
import { DEMO_COMPANY, DEMO_INDIVIDUAL } from './demo-templates.ts';
import { DATA_DIR, ensureMaster } from './lib.ts';

/**
 * Brings an existing demo database up to platform 0.8 WITHOUT deleting anything: publishes the new CDD forms as new template
 * versions (older records keep the version they were filled in on) and switches on the new modules for the demo firm.
 * Run it with: npm run upgrade-demo
 */
const db = openDb(DATA_DIR);
syncModuleRegistry(db);
const { user: master } = ensureMaster(db);
// Earlier copies of the firm and its forms carried placeholder names; they are renamed here.
run(db, `UPDATE organizations SET name = 'Horizon Realty LLC' WHERE name LIKE 'Demo Realty%'`);
const org = one(db, `SELECT id, name FROM organizations WHERE name = 'Horizon Realty LLC'`);
if (!org) { console.log('No demo firm found; run "npm run seed-demo" first.'); db.close(); process.exit(0); }

tx(db, () => {
  for (const m of ['M01', 'M02', 'M03', 'M04', 'M06', 'M07', 'M09', 'M10', 'M11', 'M13', 'M15', 'M16']) {
    if (!one(db, 'SELECT 1 AS x FROM entitlements WHERE org_id = ? AND module_id = ? AND enabled = 1', org.id, m)) setEntitlement(db, master, org.id, m, true, null);
  }
  for (const [type, name, def] of [['INDIVIDUAL', 'Individual customer', DEMO_INDIVIDUAL], ['COMPANY', 'Company customer', DEMO_COMPANY]] as const) {
    const { definition, errors } = normalizeDefinition(def);
    if (errors.length) throw new Error(`Demo template invalid: ${errors.join('; ')}`);
    let t = one(db, 'SELECT id FROM cdd_templates WHERE org_id = ? AND customer_type = ?', org.id, type);
    if (!t) t = { id: createTemplate(db, master, org.id, type, name, definition) };
    else run(db, 'UPDATE cdd_templates SET draft_definition = ?, name = ?, updated_at = ? WHERE id = ?', JSON.stringify(definition), name, new Date().toISOString(), t.id);
    try { console.log(`${type}: published version ${publishTemplate(db, master, t.id)}`); }
    catch (e: any) { if (e?.code === 'NO_CHANGES') console.log(`${type}: already up to date`); else throw e; }
  }
});
console.log('Demo firm upgraded.');
db.close();
