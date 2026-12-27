/**
 * Test helper: turns answers written for the earlier, flat individual form (everything under "identity") into the current
 * form (a list of nationalities, a residency section, a phone list, contact details and the tax reporting ticks), so the
 * tests can keep describing a customer in a few lines. Keys that are already in the new form are left alone.
 */
const LEGACY = ['nationality', 'second_nationality', 'country_of_residence', 'passport_number', 'passport_issue_date', 'passport_expiry_date', 'national_id_number', 'national_id_issue_date', 'national_id_expiry_date',
  'email', 'phone', 'address_line1', 'address_line2', 'city', 'state', 'address_country'];

const DIAL: [string, string][] = [['971', '971'], ['44', '44'], ['1', '1'], ['91', '91'], ['92', '92']];
export function splitTestPhone(raw: string): { phone_code: string; phone_number: string } | null {
  const d = raw.replace(/[\s\-.()]/g, '');
  const n = d.startsWith('+') ? d.slice(1) : d.startsWith('00') ? d.slice(2) : /^0\d+$/.test(d) ? '971' + d.slice(1) : d;
  const hit = DIAL.find(([c]) => n.startsWith(c));
  return hit && n.length - hit[1].length >= 4 ? { phone_code: hit[1], phone_number: n.slice(hit[1].length) } : null;
}

export function modernise(a: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = { ...a };
  const id = { ...(a.identity ?? {}) };
  const old: Record<string, any> = {};
  for (const k of LEGACY) if (k in id) { old[k] = id[k]; delete id[k]; }
  out.identity = id;
  if (!out.nationalities && (old.nationality || old.passport_number || old.national_id_number)) {
    const first: Record<string, any> = { _id: 'nat1', tax_id: 'TAX12345' };
    for (const k of ['nationality', 'passport_number', 'passport_issue_date', 'passport_expiry_date', 'national_id_number', 'national_id_issue_date', 'national_id_expiry_date']) if (old[k] !== undefined) first[k] = old[k];
    out.nationalities = [first];
    if (old.second_nationality) out.nationalities.push({ _id: 'nat2', nationality: old.second_nationality, tax_id: 'TAX67890' });
  }
  if (!out.residency && old.country_of_residence) out.residency = { residence_type: 'permanent_resident', country_of_residence: old.country_of_residence };
  if (!out.phones && old.phone !== undefined) { const p = splitTestPhone(String(old.phone)); out.phones = p ? [{ _id: 'ph1', ...p }] : [{ _id: 'ph1', phone_code: '971', phone_number: 'bad' }]; }
  if (!out.contact && (old.email || old.address_line1)) {
    out.contact = { corr_same: true };
    for (const k of ['email', 'address_line1', 'address_line2', 'city', 'state', 'address_country']) if (old[k] !== undefined) out.contact[k] = old[k];
  }
  if (!out.tax_reporting) out.tax_reporting = { fatca_obtained: true, crs_obtained: true };
  if (out.risk_questions) { const { adverse_news: _x, ...rest } = out.risk_questions; out.risk_questions = rest; }
  return out;
}
