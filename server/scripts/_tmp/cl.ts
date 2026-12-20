import fs from 'node:fs';
import { parseCompleadHtml } from '../../src/modules/m03-risk/country-risk.ts';
const r = parseCompleadHtml(fs.readFileSync(process.argv[2], 'utf8'));
console.log('rows', r.rows.length, 'skipped', r.skipped);
for (const c of ['IR','PK','AE','GB','RU','KP','CU','SD']) { const x = r.rows.find((y) => y.code === c); console.log(c, x?.score, x?.rating); }
