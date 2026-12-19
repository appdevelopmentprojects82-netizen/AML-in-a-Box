import { createApp } from '../src/app.ts';
import { Pdf } from '../src/platform/pdf-kit.ts';
import { DATA_DIR } from './lib.ts';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

/**
 * Adds SAMPLE content to the demo firm so every screen has something to show: dummy AML policies and procedures, dummy training
 * records and one approved dummy customer (a Pakistani national). Everything is made up and labelled as a sample. It goes through the
 * application's own API, so every rule (maker-checker, validation, audit) applies, and it can be run again without creating copies.
 * Run it with: npm run seed-samples
 */
const { app, close } = createApp({ dataDir: DATA_DIR });
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;

class Session {
  cookie = ''; csrf = '';
  async req(method: string, url: string, body?: unknown) {
    const form = body instanceof FormData;
    const res = await fetch(base + url, {
      method,
      headers: { ...(this.cookie ? { cookie: this.cookie } : {}), ...(method !== 'GET' && this.csrf ? { 'x-csrf-token': this.csrf } : {}), ...(body !== undefined && !form ? { 'content-type': 'application/json' } : {}) },
      body: body === undefined ? undefined : form ? body : JSON.stringify(body),
    });
    const sc = res.headers.get('set-cookie'); if (sc) this.cookie = sc.split(';')[0];
    const data: any = (res.headers.get('content-type') ?? '').includes('json') ? await res.json() : await res.text();
    return { status: res.status, body: data };
  }
  async login(email: string, password = 'password') {
    const r = await this.req('POST', '/auth/login', { email, password });
    if (r.status !== 200) return false;
    this.csrf = r.body.csrfToken; return true;
  }
  upload(url: string, fields: Record<string, string>, fileName: string, content: Buffer) {
    const f = new FormData(); for (const [k, v] of Object.entries(fields)) f.set(k, v);
    f.set('file', new Blob([new Uint8Array(content)]), fileName);
    return this.req('POST', url, f);
  }
}

const login = async (email: string) => { const s = new Session(); return (await s.login(email)) ? s : null; };
const stamp = { generatedBy: 'Sample data seeder', generatedAt: new Date().toISOString() };
const SAMPLE = 'SAMPLE DOCUMENT - made-up content for demonstration only. Not a real policy, not legal advice.';

async function samplePdf(title: string, subtitle: string, sections: [string, string][]): Promise<Buffer> {
  const pdf = new Pdf(title, 'Sample document - demonstration only', stamp);
  pdf.banner(title, subtitle);
  pdf.note(SAMPLE);
  for (const [h, t] of sections) { pdf.heading(h); pdf.para(t); }
  return pdf.finish();
}

try {
  const officer = await login('officer@test.com');
  const maker = await login('maker@test.com');
  const checker = await login('checker@test.com');
  if (!officer || !maker || !checker) {
    console.log('The demo accounts (officer@, maker@, checker@test.com with the demo password) are not available, so no sample data was added.');
  } else {
    // ---------------------------------------------------------------- policies
    const existing = await officer.req('GET', '/firm/policies');
    const cats: { id: string; name: string; documents: unknown[] }[] = existing.body?.categories ?? [];
    const POLICIES: { category: string; versions: { title: string; file: string; sub: string; sections: [string, string][] }[] }[] = [
      { category: 'AML / CFT Policy', versions: [
        { title: 'AML-CFT Policy v1.0 (Jan 2025)', file: 'AML-CFT-Policy-v1.0.pdf', sub: 'Version 1.0 - superseded', sections: [['Purpose', 'This sample policy sets out how the firm prevents money laundering and the financing of terrorism.'], ['Scope', 'It applies to all staff, to every customer and to every dealing carried out by the firm.']] },
        { title: 'AML-CFT Policy v2.0 (Nov 2026)', file: 'AML-CFT-Policy-v2.0.pdf', sub: 'Version 2.0 - current', sections: [['Purpose', 'This sample policy sets out how the firm prevents money laundering, the financing of terrorism and the financing of weapons proliferation.'], ['Scope', 'It applies to all staff, to every customer and to every dealing carried out by the firm.'], ['Roles', 'The Compliance Officer owns this policy. The Business Head approves it each year. Every employee must follow it.'], ['Risk-based approach', 'Customers are rated Low, Medium, High or Restricted. The rating decides the level of due diligence and who approves the onboarding.']] },
      ] },
      { category: 'Customer Due Diligence Procedure', versions: [
        { title: 'CDD Procedure v1.0', file: 'CDD-Procedure-v1.0.pdf', sub: 'Version 1.0 - superseded', sections: [['Identify', 'Collect the passport and national ID of every individual customer and the trade licence of every company.']] },
        { title: 'CDD Procedure v1.1', file: 'CDD-Procedure-v1.1.pdf', sub: 'Version 1.1 - current', sections: [['Identify', 'Collect the passport and national ID of every individual customer and the trade licence and ownership documents of every company.'], ['Verify', 'A maker prepares the case and a checker approves it. Nobody approves a case they prepared.'], ['Enhanced due diligence', 'For higher-risk customers, record the source of wealth and the extra checks carried out.']] },
      ] },
      { category: 'Sanctions Screening Procedure', versions: [
        { title: 'Sanctions Screening Procedure v1.0', file: 'Sanctions-Screening-Procedure-v1.0.pdf', sub: 'Version 1.0 - current', sections: [['Lists', 'Screen every customer, owner and director against the UN, UAE, OFAC, EU and UK lists and the firm\'s internal watchlist.'], ['Matches', 'A reviewer records each possible match as a true match or a false match, with a reason.'], ['Rescreening', 'Approved customers are rescreened every night. A new possible match creates an alert for investigation.']] },
      ] },
      { category: 'Suspicious Transaction Reporting Procedure', versions: [
        { title: 'STR / SAR Reporting Procedure v1.0', file: 'STR-SAR-Procedure-v1.0.pdf', sub: 'Version 1.0 - current', sections: [['When to report', 'Report to the Financial Intelligence Unit through goAML whenever there are reasonable grounds to suspect a transaction is linked to crime.'], ['Preparing the report', 'A maker prepares the report form, a checker approves it, then it is downloaded and entered in goAML.'], ['Tipping off', 'Never tell the customer that a report has been or may be made.']] },
      ] },
      { category: 'Record Keeping and Retention', versions: [
        { title: 'Record Keeping Policy v1.0', file: 'Record-Keeping-Policy-v1.0.pdf', sub: 'Version 1.0 - current', sections: [['Retention', 'Keep customer due diligence records, transaction records and reports for at least five years after the relationship ends.'], ['Access', 'Only authorised staff may open customer records. Every access is logged.']] },
      ] },
      { category: 'AML Training Policy', versions: [
        { title: 'AML Training Policy v1.0', file: 'AML-Training-Policy-v1.0.pdf', sub: 'Version 1.0 - current', sections: [['Who is trained', 'All new staff within 30 days of joining, and all staff once a year.'], ['Records', 'Training is recorded in the Training Records register with the staff number, name, line manager, training name and date.']] },
      ] },
    ];
    if (cats.some((c) => c.name === 'AML / CFT Policy' && c.documents.length > 0)) {
      console.log('Sample policies: already present.');
    } else {
      let n = 0;
      for (const p of POLICIES) {
        let id = cats.find((c) => c.name === p.category)?.id;
        if (!id) { const r = await officer.req('POST', '/firm/policies/categories', { name: p.category }); id = r.body?.id; }
        if (!id) continue;
        for (const v of p.versions) {
          const r = await officer.upload('/firm/policies/documents', { categoryId: id, title: v.title }, v.file, await samplePdf(v.title, v.sub, v.sections));
          if (r.status === 201) n++;
          await new Promise((res) => setTimeout(res, 15)); // keeps the upload times in order
        }
      }
      console.log(`Sample policies: ${n} documents added in ${POLICIES.length} categories.`);
    }

    // ---------------------------------------------------------------- training records
    const TRAININGS = ['AML/CFT Awareness', 'Sanctions Screening Essentials', 'Suspicious Transaction Reporting', 'KYC and Customer Due Diligence'];
    const STAFF: [string, string][] = [
      ['S1001', 'Aisha Khan'], ['S1002', 'Malik Rahman'], ['S1003', 'Chandra Nair'], ['S1004', 'Fatima Al Mansoori'], ['S1005', 'Daniel Fernandes'], ['S1006', 'Priya Menon'],
    ];
    // [completed, due]: some of 2025 so the register shows more than one year; one is completed after its due date.
    const DATES: [string, string][] = [['14-Jan-2026', '31-Jan-2026'], ['11-Mar-2026', '31-Mar-2026'], ['20-May-2026', '15-May-2026'], ['09-Sep-2026', '30-Sep-2026'], ['25-Nov-2026', '30-Nov-2026'], ['18-Oct-2025', '31-Oct-2025'], ['02-Jun-2025', '30-Jun-2025']];
    let added = 0;
    for (const [i, [staffNo, staffName]] of STAFF.entries()) {
      for (const [j, trainingName] of TRAININGS.entries()) {
        if ((i + j) % 3 === 2) continue; // not everyone has every course, like a real register
        const [completedDate, dueDate] = DATES[(i + j) % DATES.length];
        const r = await officer.req('POST', '/firm/training', { staffNo, staffName, trainingName, deliveryChannel: (i + j) % 2 ? 'ONLINE' : 'FACE_TO_FACE', dueDate, completedDate });
        if (r.status === 201) added++;
      }
    }
    console.log(`Sample training records: ${added} added.`);

    // ---------------------------------------------------------------- a Pakistani customer
    const NAME = 'Zain Ahmed Qureshi';
    const found = await maker.req('GET', `/firm/db360/search?q=${encodeURIComponent(NAME)}`);
    if ((found.body?.items ?? []).length > 0) {
      console.log(`Sample customer: ${NAME} already exists (${found.body.items[0].customerNumber}).`);
    } else {
      const created = await maker.req('POST', '/firm/cdd', { customerType: 'INDIVIDUAL' });
      if (created.status !== 201) throw new Error(`create failed: ${JSON.stringify(created.body)}`);
      const id: string = created.body.customer.id;
      const answers = {
        business: { business_sector: 'real_estate', re_transaction: 'purchase', re_property_type: 'residential' },
        identity: {
          full_name: NAME, date_of_birth: '1988-04-12', place_of_birth: 'Lahore, Pakistan', nationality: 'PK', country_of_residence: 'AE',
          passport_number: 'AB1234567', passport_issue_date: '2022-03-15', passport_expiry_date: '2032-03-14',
          national_id_number: '3520112345671', national_id_issue_date: '2021-06-01', national_id_expiry_date: '2031-05-31',
          email: 'zain.qureshi@example.com', phone: '+971501234567', address_line1: 'Apartment 1204, Marina Heights Tower', address_line2: 'Dubai Marina', city: 'Dubai', state: 'Dubai', address_country: 'AE',
        },
        funds: {
          occupation: 'Sales Manager', income_type: 'salaried', employer: 'Gulf Trading Co LLC (sample employer)',
          annual_income_currency: 'AED', annual_income: 420000, estimated_wealth: 1500000,
          source_of_wealth: 'Savings built up from twelve years of salary in the UAE, plus the sale of a family plot of land in Lahore in 2021 (sample story).', expected_annual_activity: 1900000,
        },
        income_sources: [{ _id: 'inc-salary', income_source: 'salary', income_amount: 384000 }, { _id: 'inc-bonus', income_source: 'family_support', income_amount: 36000 }],
        relationship: {
          purpose: 'Buying a one-bedroom apartment in Dubai Marina to live in, paid by bank transfer from savings.', payment_mode: 'bank_transfer', currency: 'AED',
          deal_value: 1850000, origin_bank: 'Emirates NBD', origin_country: 'AE', sanctioned_region: false,
        },
        risk_questions: { sanctioned_flows: false, adverse_news: false, cash_use: false, pep_declared: false },
      };
      const saved = await maker.req('PATCH', `/firm/cdd/${id}/draft`, { answers, expectedRowVersion: created.body.customer.rowVersion });
      if (saved.status !== 200) throw new Error(`draft failed: ${JSON.stringify(saved.body)}`);
      const docs: [string, string, string, string, [string, string][]][] = [
        ['identity', 'passport', 'Passport-Zain-Qureshi-SAMPLE.pdf', 'Passport (sample data page)', [['Surname / given names', 'QURESHI / ZAIN AHMED'], ['Nationality', 'PAKISTAN'], ['Date of birth', '12-Apr-1988'], ['Place of birth', 'LAHORE'], ['Passport number', 'AB1234567'], ['Date of issue', '15-Mar-2022'], ['Date of expiry', '14-Mar-2032']]],
        ['identity', 'national_id', 'National-ID-Zain-Qureshi-SAMPLE.pdf', 'National identity card (sample)', [['Name', 'ZAIN AHMED QURESHI'], ['Identity number', '3520112345671'], ['Date of issue', '01-Jun-2021'], ['Date of expiry', '31-May-2031']]],
        ['financial', 'bank_statement', 'Bank-Statement-Zain-Qureshi-SAMPLE.pdf', 'Bank statement (sample)', [['Account holder', 'ZAIN AHMED QURESHI'], ['Bank', 'Emirates NBD (sample)'], ['Period', '01-Sep-2026 to 30-Nov-2026'], ['Salary credits', 'AED 35,000 each month'], ['Closing balance', 'AED 612,400']]],
      ];
      for (const [categoryId, docType, file, title, rows] of docs) {
        const pdf = new Pdf(title, 'Sample document - demonstration only', stamp);
        pdf.banner(title, 'Synthetic customer: Zain Ahmed Qureshi'); pdf.note(SAMPLE);
        for (const [k, v] of rows) pdf.row(k, v);
        const r = await maker.upload(`/firm/cdd/${id}/documents`, { categoryId, docType }, file, await pdf.finish());
        if (r.status !== 201) throw new Error(`document failed: ${JSON.stringify(r.body)}`);
      }
      const d1 = await maker.req('GET', `/firm/cdd/${id}`);
      const sub = await maker.req('POST', `/firm/cdd/${id}/submit`, { expectedRowVersion: d1.body.customer.rowVersion, comment: 'Sample customer for demonstration.' });
      if (sub.status !== 200) throw new Error(`submit failed: ${JSON.stringify(sub.body)}`);
      let status: string = sub.body.customer.status;
      for (const who of [checker, officer]) {
        if (status !== 'PENDING_APPROVAL') break;
        const cur = await who.req('GET', `/firm/cdd/${id}`);
        const ap = await who.req('POST', `/firm/cdd/${id}/approve`, { revisionId: cur.body.revision.id, comment: 'Sample approval.' });
        if (ap.status === 200) status = ap.body.customer.status;
      }
      const fin = await maker.req('GET', `/firm/cdd/${id}`);
      console.log(`Sample customer: ${NAME}, ${fin.body.customer.customerNumber}, status ${status}.`);
    }
  }
} finally {
  server.close(); server.closeAllConnections?.();
  close();
}
