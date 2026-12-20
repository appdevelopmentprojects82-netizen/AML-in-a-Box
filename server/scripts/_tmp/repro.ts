import { Pdf } from '../../src/platform/pdf-kit.ts';
const base = 'http://127.0.0.1:4000/api/v1';
let cookie = '', csrf = '';
async function req(method: string, url: string, body?: unknown) {
  const form = body instanceof FormData;
  const res = await fetch(base + url, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' && csrf ? { 'x-csrf-token': csrf } : {}), ...(body !== undefined && !form ? { 'content-type': 'application/json' } : {}) }, body: body === undefined ? undefined : form ? body : JSON.stringify(body) });
  const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  const t = await res.text(); let d: any = t; try { d = JSON.parse(t); } catch { /* text */ }
  return { status: res.status, body: d };
}
const l = await req('POST', '/auth/login', { email: 'maker@test.com', password: 'password' }); csrf = l.body.csrfToken;
const leftovers = await req('GET', '/firm/cdd?status=DRAFT');
for (const it of leftovers.body?.items ?? []) if (it.customerNumber === '2610004') console.log('cleanup', (await req('DELETE', `/firm/cdd/${it.id}`)).status);
const c = await req('POST', '/firm/cdd', { customerType: process.argv[2] ?? 'INDIVIDUAL' });
const id = c.body.customer.id; console.log('draft', c.body.customer.customerNumber);
const isCo = (process.argv[2] ?? '') === 'COMPANY';
const pdf = new Pdf(isCo ? 'Trade licence' : 'Passport', 'Sample', { generatedAt: new Date().toISOString(), generatedBy: 'test' } as any);
pdf.banner(isCo ? 'TRADE LICENCE' : 'PASSPORT', 'Synthetic');
const rows = isCo
  ? [['Company name', 'JAWERH AL WAHA TRADING LLC'], ['Licence number', '123456'], ['Legal form', 'Limited Liability Company'], ['Date of issue', '01-Jan-2020'], ['Business activity', 'General trading'], ['Owner', 'Ahmed Khan - 57% - Pakistan'], ['Owner', 'Sara Ali - 43% - UAE'], ['Manager', 'Ahmed Khan'], ['Director', 'Layla Hassan']]
  : [['Surname / given names', 'KHAN / BILAL AHMED'], ['Nationality', 'PAKISTAN']];
for (const [k, v] of rows) pdf.row(k, v);
const pp = new Pdf('Passport', 'Sample', { generatedAt: new Date().toISOString(), generatedBy: 'test' } as any);
pp.banner('PASSPORT', 'Synthetic'); for (const [k, v] of [['Surname', 'KHAN'], ['Given names', 'AHMED'], ['Nationality', 'PAKISTAN'], ['Date of birth', '03-Feb-1980'], ['Passport number', 'AB1234567']]) pp.row(k, v);
if (isCo) { const f2 = new FormData(); f2.set('categoryId', 'identity'); f2.set('docType', 'passport'); f2.set('file', new Blob([new Uint8Array(await pp.finish())]), 'owner-passport.pdf'); console.log('upload2', (await req('POST', `/firm/cdd/${id}/documents`, f2)).status); }
const up = await (async () => { const f = new FormData(); f.set('categoryId', isCo ? 'incorporation' : 'identity'); f.set('docType', isCo ? 'trade_license' : 'passport'); f.set('file', new Blob([new Uint8Array(await pdf.finish())]), 'doc.pdf'); return req('POST', `/firm/cdd/${id}/documents`, f); })();
console.log('upload', up.status);
const a = await req('POST', `/firm/cdd/${id}/autofill`, {});
console.log('autofill', a.status, JSON.stringify({ parties: a.body.parties, otherNames: a.body.otherNames, docs: a.body.documents }, null, 1));
await req('DELETE', `/firm/cdd/${id}`);
