import { Document, HeadingLevel, Packer, Paragraph, Table, TableCell, TableRow, TextRun, WidthType, AlignmentType, BorderStyle, ShadingType } from 'docx';
import { getCddIdentityV1, getCddRiskInputsV1 } from '../m01-cdd/contracts.ts';
import type { Db } from '../../platform/db.ts';
import { one } from '../../platform/db.ts';
import { countryName } from '../m03-risk/rules.ts';
import { PAYMENT_MODES } from '../m03-risk/engine.ts';
import { dmy } from '../../platform/dates.ts';

/**
 * SAR / STR draft in the shape of the UAE FIU's goAML report (reporting entity, grounds for suspicion, subject, related parties,
 * transactions). It is a working document for the Compliance Officer, exported to Word. It is NOT the goAML XML file and
 * nothing here is sent to the FIU: filing is done by the officer in goAML. Anything a person must judge is left blank.
 */
export interface SarData {
  report: { type: 'STR' | 'SAR'; reference: string; reportDate: string; priority: string; previousReference: string };
  reportingEntity: { name: string; licence: string; officer: string; officerEmail: string; phone: string };
  reason: string; indicators: string; actionTaken: string;
  subject: {
    kind: 'PERSON' | 'ENTITY'; name: string; dateOfBirth: string; placeOfBirth: string; nationality: string; secondNationality: string; residence: string; address: string;
    passportNumber: string; passportIssueDate: string; passportExpiryDate: string; nationalId: string; nationalIdIssueDate: string; nationalIdExpiryDate: string;
    phone: string; email: string; occupation: string; licenceNumber: string; incorporationDate: string; businessActivity: string; customerNumber: string;
  };
  parties: { name: string; role: string; percent: string; nationality: string; residence: string }[];
  transactions: { date: string; type: string; amount: string; currency: string; mode: string; counterparty: string; counterpartyBank: string; country: string; description: string }[];
  attachments: { fileName: string; category: string }[];
  signOff: { preparedBy: string; preparedOn: string; approvedBy: string; approvedOn: string };
}

export const blankSar = (type: 'STR' | 'SAR', reference: string, firmName: string, preparedBy: string, today: string): SarData => ({
  report: { type, reference, reportDate: today, priority: '', previousReference: '' },
  reportingEntity: { name: firmName, licence: '', officer: preparedBy, officerEmail: '', phone: '' },
  reason: '', indicators: '', actionTaken: '',
  subject: { kind: 'PERSON', name: '', dateOfBirth: '', placeOfBirth: '', nationality: '', secondNationality: '', residence: '', address: '', passportNumber: '', passportIssueDate: '', passportExpiryDate: '',
    nationalId: '', nationalIdIssueDate: '', nationalIdExpiryDate: '', phone: '', email: '', occupation: '', licenceNumber: '', incorporationDate: '', businessActivity: '', customerNumber: '' },
  parties: [], transactions: [{ date: '', type: '', amount: '', currency: '', mode: '', counterparty: '', counterpartyBank: '', country: '', description: '' }], attachments: [],
  signOff: { preparedBy, preparedOn: today, approvedBy: '', approvedOn: '' },
});

/** Fills in what the CDD record knows. Everything that needs a person's judgement stays empty. */
export function populateFromCustomer(db: Db, orgId: string, customerId: string, base: SarData): SarData {
  const id = getCddIdentityV1(db, orgId, customerId);
  if (!id) return base;
  const d = id.data;
  const risk = getCddRiskInputsV1(db, orgId, customerId);
  const role = (k: string) => (risk?.roles[k]?.answered ? String(risk.roles[k].value) : '');
  const mode = role('PAYMENT_MODE');
  const out: SarData = JSON.parse(JSON.stringify(base));
  const company = id.customerType === 'COMPANY';
  out.subject = {
    ...out.subject, kind: company ? 'ENTITY' : 'PERSON', customerNumber: id.customerNumber, name: id.name,
    dateOfBirth: d.DATE_OF_BIRTH ?? '', placeOfBirth: d.PLACE_OF_BIRTH ?? '',
    nationality: id.countries.nationality ? countryName(id.countries.nationality) : '', secondNationality: id.countries.secondNationality ? countryName(id.countries.secondNationality) : '',
    residence: id.countries.residence ? countryName(id.countries.residence) : '', address: d.ADDRESS ?? '',
    passportNumber: d.PASSPORT_NUMBER ?? '', passportIssueDate: d.PASSPORT_ISSUE_DATE ?? '', passportExpiryDate: d.PASSPORT_EXPIRY_DATE ?? '',
    nationalId: d.NATIONAL_ID_NUMBER ?? '', nationalIdIssueDate: d.NATIONAL_ID_ISSUE_DATE ?? '', nationalIdExpiryDate: d.NATIONAL_ID_EXPIRY_DATE ?? '',
    phone: d.PHONE ?? '', email: d.EMAIL ?? '', occupation: d.OCCUPATION ?? '', licenceNumber: d.LICENCE_NUMBER ?? '', incorporationDate: d.INCORPORATION_DATE ?? '', businessActivity: d.BUSINESS_ACTIVITY ?? '',
  };
  out.parties = id.parties.map((p) => ({ name: p.name, role: p.role, percent: p.percent === null ? '' : String(p.percent), nationality: p.nationality ? countryName(p.nationality) : '', residence: p.residence ? countryName(p.residence) : '' }));
  // The payment mode and currency the customer stated are known; what actually happened (dates, amounts, counterparties) is for the officer.
  out.transactions = [{ ...out.transactions[0], mode: PAYMENT_MODES[mode] ?? mode, currency: role('CURRENCY') }];
  return out;
}

export function sanitizeSar(input: any, base: SarData): SarData {
  const t = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : '');
  const out: SarData = JSON.parse(JSON.stringify(base));
  const o = input ?? {};
  for (const k of Object.keys(out.report) as (keyof SarData['report'])[]) if (k !== 'type') (out.report[k] as string) = t(o.report?.[k], 200);
  for (const k of Object.keys(out.reportingEntity) as (keyof SarData['reportingEntity'])[]) out.reportingEntity[k] = t(o.reportingEntity?.[k], 200);
  out.reason = t(o.reason, 8000); out.indicators = t(o.indicators, 4000); out.actionTaken = t(o.actionTaken, 4000);
  for (const k of Object.keys(out.subject) as (keyof SarData['subject'])[]) (out.subject[k] as string) = k === 'kind' ? (o.subject?.kind === 'ENTITY' ? 'ENTITY' : 'PERSON') : t(o.subject?.[k], k === 'address' || k === 'businessActivity' ? 500 : 200);
  out.parties = (Array.isArray(o.parties) ? o.parties : []).slice(0, 50).map((p: any) => ({ name: t(p?.name, 200), role: t(p?.role, 80), percent: t(p?.percent, 10), nationality: t(p?.nationality, 80), residence: t(p?.residence, 80) }));
  out.transactions = (Array.isArray(o.transactions) ? o.transactions : []).slice(0, 100).map((x: any) => ({ date: t(x?.date, 20), type: t(x?.type, 80), amount: t(x?.amount, 30), currency: t(x?.currency, 10), mode: t(x?.mode, 40), counterparty: t(x?.counterparty, 200), counterpartyBank: t(x?.counterpartyBank, 200), country: t(x?.country, 80), description: t(x?.description, 1000) }));
  out.attachments = base.attachments;
  for (const k of Object.keys(out.signOff) as (keyof SarData['signOff'])[]) out.signOff[k] = t(o.signOff?.[k], 200);
  return out;
}

// ---- Word export ---------------------------------------------------------------------------------

const BLANK = '                    ';
const cell = (text: string, opts: { bold?: boolean; shade?: string; width?: number } = {}) =>
  new TableCell({ width: opts.width ? { size: opts.width, type: WidthType.PERCENTAGE } : undefined,
    shading: opts.shade ? { type: ShadingType.CLEAR, fill: opts.shade, color: 'auto' } : undefined,
    margins: { top: 60, bottom: 60, left: 100, right: 100 },
    children: text.split('\n').map((line) => new Paragraph({ children: [new TextRun({ text: line || (opts.bold ? '' : BLANK), bold: opts.bold, size: 20 })] })) });
const kv = (rows: [string, string][]) => new Table({
  width: { size: 100, type: WidthType.PERCENTAGE },
  rows: rows.map(([k, v]) => new TableRow({ children: [cell(k, { bold: true, shade: 'EEF2F8', width: 32 }), cell(v, { width: 68 })] })),
});
const grid = (head: string[], rows: string[][]) => new Table({
  width: { size: 100, type: WidthType.PERCENTAGE },
  rows: [new TableRow({ tableHeader: true, children: head.map((h) => cell(h, { bold: true, shade: 'EEF2F8' })) }), ...rows.map((r) => new TableRow({ children: r.map((c) => cell(c)) }))],
});
const h = (text: string) => new Paragraph({ heading: HeadingLevel.HEADING_2, spacing: { before: 280, after: 100 }, children: [new TextRun({ text, bold: true, color: '14233B' })] });
const para = (text: string, o: { italics?: boolean; color?: string } = {}) => new Paragraph({ spacing: { after: 80 }, children: [new TextRun({ text, size: 20, italics: o.italics, color: o.color })] });
const long = (text: string) => new Paragraph({ border: { top: { style: BorderStyle.SINGLE, size: 4, color: 'C4CCD8' }, bottom: { style: BorderStyle.SINGLE, size: 4, color: 'C4CCD8' }, left: { style: BorderStyle.SINGLE, size: 4, color: 'C4CCD8' }, right: { style: BorderStyle.SINGLE, size: 4, color: 'C4CCD8' } },
  spacing: { before: 40, after: 120 }, children: text.trim() ? text.split('\n').flatMap((l, i) => [new TextRun({ text: l, size: 20, break: i ? 1 : 0 })]) : [new TextRun({ text: '\n\n\n', size: 20 })] });

export async function buildSarDocx(d: SarData, firmName: string): Promise<Buffer> {
  const s = d.subject;
  const children: (Paragraph | Table)[] = [
    new Paragraph({ alignment: AlignmentType.LEFT, children: [new TextRun({ text: d.report.type === 'STR' ? 'Suspicious Transaction Report (STR)' : 'Suspicious Activity Report (SAR)', bold: true, size: 36, color: '14233B' })] }),
    para(`${firmName}  |  goAML-style working draft  |  Reference ${d.report.reference}`, { color: '566277' }),
    para('Working draft prepared in AML-in-a-Box (prototype, synthetic data). It is not the goAML XML file and has not been sent to the FIU. Fields left blank need the Compliance Officer\'s own judgement or information.', { italics: true, color: 'A04000' }),
    h('1. Report'),
    kv([['Report type', d.report.type === 'STR' ? 'STR - Suspicious Transaction Report' : 'SAR - Suspicious Activity Report'], ['Reference', d.report.reference], ['Report date', dmy(d.report.reportDate)], ['Priority / urgency', d.report.priority], ['Previous report reference (if any)', d.report.previousReference]]),
    h('2. Reporting entity'),
    kv([['Name', d.reportingEntity.name], ['Licence / registration number', d.reportingEntity.licence], ['Compliance officer (MLRO)', d.reportingEntity.officer], ['Officer e-mail', d.reportingEntity.officerEmail], ['Officer phone', d.reportingEntity.phone]]),
    h('3. Subject of the report'),
    kv(s.kind === 'PERSON' ? [
      ['Customer number', s.customerNumber], ['Full name', s.name], ['Date of birth', dmy(s.dateOfBirth)], ['Place of birth', s.placeOfBirth], ['Nationality', s.nationality], ['Second nationality', s.secondNationality],
      ['Country of residence', s.residence], ['Address', s.address], ['Passport number', s.passportNumber], ['Passport issue date', dmy(s.passportIssueDate)], ['Passport expiry date', dmy(s.passportExpiryDate)],
      ['National ID number', s.nationalId], ['National ID issue date', dmy(s.nationalIdIssueDate)], ['National ID expiry date', dmy(s.nationalIdExpiryDate)], ['Phone', s.phone], ['E-mail', s.email], ['Occupation', s.occupation],
    ] : [
      ['Customer number', s.customerNumber], ['Company name', s.name], ['Trade licence / registration number', s.licenceNumber], ['Date of incorporation', dmy(s.incorporationDate)], ['Country of incorporation', s.nationality],
      ['Country of operation', s.residence], ['Registered address', s.address], ['Nature of business', s.businessActivity], ['Phone', s.phone], ['E-mail', s.email],
    ]),
    h('4. Owners, beneficial owners and other related parties'),
    grid(['Name', 'Role', 'Ownership %', 'Nationality', 'Residence'], d.parties.length ? d.parties.map((p) => [p.name, p.role, p.percent, p.nationality, p.residence]) : [['', '', '', '', '']]),
    h('5. Transactions or activity'),
    grid(['Date', 'Type', 'Amount', 'Currency', 'Mode', 'Counterparty', 'Counterparty bank', 'Country', 'Description'],
      d.transactions.map((x) => [dmy(x.date), x.type, x.amount, x.currency, x.mode, x.counterparty, x.counterpartyBank, x.country, x.description])),
    h('6. Reason for suspicion'),
    long(d.reason),
    h('7. Indicators observed'),
    long(d.indicators),
    h('8. Action taken by the reporting entity'),
    long(d.actionTaken),
    h('9. Documents on file for this customer'),
    ...(d.attachments.length ? d.attachments.map((a) => para(`- ${a.fileName} (${a.category})`)) : [para('None listed.')]),
    h('10. Sign-off'),
    kv([['Prepared by', d.signOff.preparedBy], ['Prepared on', dmy(d.signOff.preparedOn)], ['Approved by', d.signOff.approvedBy], ['Approved on', dmy(d.signOff.approvedOn)]]),
  ];
  const doc = new Document({ creator: 'AML-in-a-Box prototype', title: `${d.report.type} ${d.report.reference}`, sections: [{ properties: { page: { margin: { top: 900, bottom: 900, left: 900, right: 900 } } }, children }] });
  return Packer.toBuffer(doc);
}

export const firmNameOf = (db: Db, orgId: string): string => one(db, 'SELECT name FROM organizations WHERE id = ?', orgId)?.name ?? '';
