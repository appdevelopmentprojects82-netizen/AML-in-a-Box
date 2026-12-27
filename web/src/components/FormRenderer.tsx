import { useEffect, useState } from 'react';
import type { FieldDef, SectionDef, TemplateDefinition } from '../api';
import { CURRENCIES, countryName, fmtDate, isShown } from '../api';
import { DIAL, splitPhone } from '../dialcodes';

export type Answers = Record<string, any>;
export type ErrorMap = Record<string, string>;
interface DocRef { id: string; fileName: string }

interface Props {
  definition: TemplateDefinition;
  answers: Answers;
  onChange?: (next: Answers) => void;
  readOnly?: boolean;
  errors?: ErrorMap;
  countries: string[];
  documents?: DocRef[];
  /** Notes about values filled in from documents, keyed "section.field": how sure the reader was and what to check. */
  hints?: Record<string, { confidence: number; warnings: string[]; source: string; verified: boolean }>;
  /** Currency of the country the firm is in; used for the US dollar equivalent. */
  firmCurrency?: string | null;
}

// randomUUID needs a secure context (https or localhost); fall back for plain-http LAN use.
export const newItemId = () =>
  typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `i${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
const isEmpty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n: number) => String(n).padStart(2, '0');
const amountText = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dateText = (iso: string) => fmtDate(iso);

/**
 * Day / month / year lists instead of the browser's calendar, so any past year is one scroll away.
 * With `noFuture`, years stop at the current year and later months and days are not offered.
 */
export function DateInput({ value, set, noFuture }: { value: string; set: (v: string) => void; noFuture: boolean }) {
  const parse = (v: string) => { const p = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v ?? ''); return p ? { y: +p[1], m: +p[2], d: +p[3] } : { y: 0, m: 0, d: 0 }; };
  const [part, setPart] = useState(parse(value));
  // Follow changes made elsewhere (loading a record, clearing the form) without losing a half-chosen date.
  useEffect(() => { if (value) setPart(parse(value)); else setPart((p) => (p.y && p.m && p.d ? { y: 0, m: 0, d: 0 } : p)); }, [value]);

  const now = new Date();
  const [ty, tm, td] = [now.getFullYear(), now.getMonth() + 1, now.getDate()];
  const lastYear = noFuture ? ty : ty + 30;
  const years = Array.from({ length: lastYear - 1900 + 1 }, (_, i) => lastYear - i);
  const maxMonth = noFuture && part.y === ty ? tm : 12;
  const daysInMonth = part.m ? new Date(part.y || 2000, part.m, 0).getDate() : 31;
  const maxDay = noFuture && part.y === ty && part.m === tm ? Math.min(td, daysInMonth) : daysInMonth;

  const update = (next: { y: number; m: number; d: number }) => {
    // Keep the choice valid when the year or month changes (e.g. 31 -> 30, or a month that is now in the future).
    if (noFuture && next.y === ty && next.m > tm) next.m = 0;
    const dim = next.m ? new Date(next.y || 2000, next.m, 0).getDate() : 31;
    const cap = noFuture && next.y === ty && next.m === tm ? Math.min(td, dim) : dim;
    if (next.d > cap) next.d = 0;
    setPart(next);
    set(next.y && next.m && next.d ? `${next.y}-${pad(next.m)}-${pad(next.d)}` : '');
  };
  return (
    <div className="datepick">
      <select aria-label="Day" value={part.d || ''} onChange={(e) => update({ ...part, d: Number(e.target.value) })}>
        <option value="">Day</option>
        {Array.from({ length: maxDay }, (_, i) => i + 1).map((d) => <option key={d} value={d}>{d}</option>)}
      </select>
      <select aria-label="Month" value={part.m || ''} onChange={(e) => update({ ...part, m: Number(e.target.value) })}>
        <option value="">Month</option>
        {MONTHS.slice(0, maxMonth).map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
      </select>
      <select aria-label="Year" value={part.y || ''} onChange={(e) => update({ ...part, y: Number(e.target.value) })}>
        <option value="">Year</option>
        {years.map((y) => <option key={y} value={y}>{y}</option>)}
      </select>
    </div>
  );
}

/** Phone: a country drop-down with its dialling code, then the rest of the number. Stored as +<code><number>, for example +971551234567. */
function PhoneInput({ value, set, countries }: { value: string; set: (v: string) => void; countries: string[] }) {
  const parsed = splitPhone(value);
  const [iso, setIso] = useState(parsed?.iso ?? 'AE');
  const [rest, setRest] = useState(parsed?.rest ?? '');
  // Follow a value changed elsewhere (a record loaded, or filled from a document) without disturbing what is being typed.
  useEffect(() => {
    const p = splitPhone(value);
    if (p && (DIAL[iso] + rest) !== (DIAL[p.iso] + p.rest)) { setIso(p.iso); setRest(p.rest); }
    if (!value && rest) setRest('');
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  const push = (nextIso: string, nextRest: string) => set(nextRest ? `+${DIAL[nextIso]}${nextRest}` : '');
  // One entry per dialling code (the code alone is shown, not the country name).
  const seen = new Set<string>();
  const list = [...new Set([...countries, 'AE'])].filter((c) => DIAL[c]).sort((a, b) => Number(DIAL[a]) - Number(DIAL[b])).filter((c) => (seen.has(DIAL[c]) ? false : (seen.add(DIAL[c]), true)));
  return (
    <div className="phonerow">
      <select aria-label="Country code" value={iso} onChange={(e) => { setIso(e.target.value); push(e.target.value, rest); }}>
        {list.map((c) => <option key={c} value={c}>+{DIAL[c]}</option>)}
      </select>
      <input type="tel" inputMode="numeric" aria-label="Phone number without the country code" placeholder="551234567" value={rest} maxLength={15}
        onChange={(e) => { const d = e.target.value.replace(/\D/g, '').replace(/^0+/, ''); setRest(d); push(iso, d); }} />
    </div>
  );
}

/** Money amount: commas appear while typing; two decimals are filled in when the field is left. */
function AmountInput({ value, set }: { value: number | null | undefined; set: (v: number | null) => void }) {
  const [text, setText] = useState(typeof value === 'number' ? amountText(value) : '');
  const [focused, setFocused] = useState(false);
  useEffect(() => { if (!focused) setText(typeof value === 'number' ? amountText(value) : ''); }, [value, focused]);
  const onChange = (raw: string) => {
    let s = raw.replace(/[^\d.]/g, '');
    const dot = s.indexOf('.');
    if (dot !== -1) s = s.slice(0, dot + 1) + s.slice(dot + 1).replace(/\./g, '').slice(0, 2);
    const [whole, frac] = s.split('.');
    const grouped = whole.replace(/^0+(?=\d)/, '').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    setText(frac !== undefined ? `${grouped || '0'}.${frac}` : grouped);
    set(s === '' || s === '.' ? null : Number(s));
  };
  return <input type="text" inputMode="decimal" placeholder="0.00" value={text} style={{ textAlign: 'right' }}
    onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} onChange={(e) => onChange(e.target.value)} />;
}

function display(f: FieldDef, v: any, docs: DocRef[]): string {
  if (isEmpty(v)) return '—';
  switch (f.type) {
    case 'date': return dateText(String(v));
    case 'number': return f.format === 'amount' && typeof v === 'number' ? amountText(v) : String(v);
    case 'yesno': return v ? 'Yes' : 'No';
    case 'select': return f.options?.find((o) => o.value === v)?.label ?? String(v);
    case 'multiselect': return (v as string[]).map((x) => f.options?.find((o) => o.value === x)?.label ?? x).join(', ');
    case 'country': return countryName(v);
    case 'currency': return String(v);
    case 'document': return docs.find((d) => d.id === v)?.fileName ?? 'Attached document';
    default: return String(v);
  }
}

function Input({ f, value, set, countries, docs }: { f: FieldDef; value: any; set: (v: any) => void; countries: string[]; docs: DocRef[] }) {
  switch (f.type) {
    case 'longtext': return <textarea value={value ?? ''} maxLength={f.maxLength ?? 5000} onChange={(e) => set(e.target.value)} />;
    case 'number':
      if (f.format === 'amount') return <AmountInput value={value} set={set} />;
      return <input type="number" step="any" value={value ?? ''} onChange={(e) => set(e.target.value === '' ? null : Number(e.target.value))} />;
    case 'date': return <DateInput value={value ?? ''} set={set} noFuture={!!f.noFuture} />;
    case 'email': return <input type="email" value={value ?? ''} onChange={(e) => set(e.target.value)} />;
    case 'yesno':
      return (
        <select value={value === true ? 'y' : value === false ? 'n' : ''} onChange={(e) => set(e.target.value === '' ? null : e.target.value === 'y')}>
          <option value="">Select…</option><option value="y">Yes</option><option value="n">No</option>
        </select>
      );
    case 'select':
      return (
        <select value={value ?? ''} onChange={(e) => set(e.target.value)}>
          <option value="">Select…</option>
          {f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      );
    case 'multiselect': {
      const cur: string[] = Array.isArray(value) ? value : [];
      return (
        <div style={{ marginTop: 4 }}>
          {f.options?.map((o) => (
            <label key={o.value} className="check">
              <input type="checkbox" checked={cur.includes(o.value)}
                onChange={(e) => set(e.target.checked ? [...cur, o.value] : cur.filter((x) => x !== o.value))} />
              {o.label}
            </label>
          ))}
        </div>
      );
    }
    case 'currency':
      return (
        <select value={value ?? ''} onChange={(e) => set(e.target.value)}>
          <option value="">Select…</option>
          {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      );
    case 'country':
      return (
        <select value={value ?? ''} onChange={(e) => set(e.target.value)}>
          <option value="">Select…</option>
          {[...countries].sort((a, b) => countryName(a).localeCompare(countryName(b))).map((c) => <option key={c} value={c}>{countryName(c)}</option>)}
        </select>
      );
    case 'document':
      return (
        <select value={value ?? ''} onChange={(e) => set(e.target.value)}>
          <option value="">{docs.length ? 'Select an attached document…' : 'Attach a document first'}</option>
          {docs.map((d) => <option key={d.id} value={d.id}>{d.fileName}</option>)}
        </select>
      );
    default:
      if (f.dataRole === 'PHONE_NUMBER') return <input type="tel" inputMode="numeric" placeholder="551234567" value={value ?? ''} maxLength={15} onChange={(e) => set(e.target.value.replace(/\D/g, '').replace(/^0+/, ''))} />;
      if (f.dataRole === 'PHONE') return <PhoneInput value={value ?? ''} set={set} countries={countries} />;
      return <input type="text" value={value ?? ''} maxLength={f.maxLength ?? 500} onChange={(e) => set(f.dataRole === 'NATIONAL_ID_NUMBER' || f.dataRole === 'RESIDENT_ID_NUMBER' ? e.target.value.replace(/[\s-]/g, '') : e.target.value)} />;
  }
}

/** Currencies with a fixed rate to the US dollar (units of the currency per 1 US dollar). Other currencies have no equivalent shown rather than a guessed one. */
const FIXED_PER_USD: Record<string, number> = { USD: 1, AED: 3.6725, SAR: 3.75, QAR: 3.64, BHD: 0.376, OMR: 0.3845, JOD: 0.709 };
export function usdEquivalentText(amount: number, currency: string | undefined, firmCurrency?: string | null): string | null {
  if (!currency || currency === 'USD') return null;               // already in dollars
  if (firmCurrency === 'USD') return null;                         // a firm in the US needs no equivalent
  const rate = FIXED_PER_USD[currency];
  if (!rate) return `No fixed US dollar rate is held for ${currency}`;
  return `USD ${amountText(Math.round((amount / rate) * 100) / 100)} (at ${currency} ${rate} = USD 1)`;
}

/** Starts each currency field marked "firm currency" as the currency of the country the firm is in, where it is still empty. */
export function withCurrencyDefaults(definition: TemplateDefinition, answers: Answers, firmCurrency?: string | null): Answers {
  if (!firmCurrency) return answers;
  let out = answers;
  for (const s of definition.sections) {
    if (s.repeatable) continue;
    for (const f of s.fields) {
      if (f.currencyDefault === 'FIRM' && !out[s.id]?.[f.id]) out = { ...out, [s.id]: { ...(out[s.id] ?? {}), [f.id]: firmCurrency } };
    }
  }
  return out;
}

/** Fills in calculated totals (the sum of an amount over the entries of a repeatable section). The server works them out again on every save. */
export function withTotals(definition: TemplateDefinition, answers: Answers): Answers {
  let out = answers;
  for (const s of definition.sections) {
    for (const f of s.fields) {
      if (!f.sumOf || s.repeatable) continue;
      const rows: any[] = Array.isArray(answers[f.sumOf.sectionId]) ? answers[f.sumOf.sectionId] : [];
      const nums = rows.map((r) => r?.[f.sumOf!.fieldId]).filter((v) => typeof v === 'number') as number[];
      const pl = f.sumOf.plus;
      const plusRaw = pl ? answers[pl.sectionId]?.[pl.fieldId] : undefined;
      if (pl && typeof plusRaw === 'number') nums.push(Math.round(plusRaw * pl.times * 100) / 100);
      const total = nums.length ? Math.round(nums.reduce((a, b) => a + b * 100, 0)) / 100 : undefined;
      if ((out[s.id]?.[f.id] ?? undefined) !== total) {
        const sec = { ...(out[s.id] ?? {}) };
        if (total === undefined) delete sec[f.id]; else sec[f.id] = total;
        out = { ...out, [s.id]: sec };
      }
    }
  }
  return out;
}

/** Renders any published template definition. Nothing about the fields is hard-coded here. */
export function FormRenderer({ definition, answers, onChange: rawChange, readOnly, errors = {}, countries, documents = [], hints = {}, firmCurrency }: Props) {
  const onChange = rawChange ? (a: Answers) => rawChange(withTotals(definition, a)) : undefined;
  const fieldsOf = (s: SectionDef, item: any) => s.fields.filter((f) => (!f.deprecated || (readOnly && !isEmpty(item?.[f.id]))) && isShown(f, item));

  const block = (s: SectionDef, item: any, path: string, setItem: (next: any) => void) => {
    const all = fieldsOf(s, item);
    // A currency drop-down that belongs to an amount is shown beside the amount, not as a separate question.
    const paired = new Set(all.filter((f) => f.currencyFieldId).map((f) => f.currencyFieldId));
    const fields = all.filter((f) => !paired.has(f.id));
    if (readOnly) {
      return (
        <dl className="ro">
          {fields.map((f) => [<dt key={`${f.id}-t`}>{f.label}</dt>,
            <dd key={`${f.id}-d`}>{f.currencyFieldId && !isEmpty(item?.[f.id]) ? `${item?.[f.currencyFieldId] ?? ''} ${display(f, item?.[f.id], documents)}`.trim()
              : f.currencyFrom && !isEmpty(item?.[f.id]) ? `${answers[f.currencyFrom.sectionId]?.[f.currencyFrom.fieldId] ?? ''} ${display(f, item?.[f.id], documents)}`.trim() : display(f, item?.[f.id], documents)}
              {f.usdEquivalent && typeof item?.[f.id] === 'number' && (() => { const u = usdEquivalentText(item[f.id], answers[f.currencyFrom?.sectionId ?? '']?.[f.currencyFrom?.fieldId ?? ''] ?? item?.[f.currencyFieldId ?? ''], firmCurrency); return u ? <div className="muted small">{u}</div> : null; })()}</dd>])}
        </dl>
      );
    }
    // Tick boxes that sit beside the label of another field ("Does not apply") or beside a sub-heading ("Same as residential address").
    const besideField = new Map<string, FieldDef>();
    const besideHeading = new Map<string, FieldDef>();
    for (const f of fields) if (f.checkbox && f.beside) { if (fields.some((x) => x.id === f.beside)) besideField.set(f.beside, f); else besideHeading.set(f.beside, f); }
    const placed = new Set([...besideField.values(), ...besideHeading.values()].map((f) => f.id));
    const phoneRow = s.fields.some((f) => f.dataRole === 'PHONE_NUMBER');
    const tickBox = (f: FieldDef, small = false) => {
      const err = errors[`${path}.${f.id}`];
      const needed = f.required && !(f.requiredUnless && item?.[f.requiredUnless] === true);
      return (
        <label key={f.id} className={`check tick${small ? ' tick--small' : ''}`}>
          <input type="checkbox" checked={item?.[f.id] === true}
            onChange={(e) => {
              const next = { ...item, [f.id]: e.target.checked };
              // A "Does not apply" tick clears the value it makes unnecessary.
              if (f.beside && e.target.checked && fields.some((x) => x.id === f.beside)) next[f.beside] = null;
              setItem(next);
            }} />
          {f.label} {needed && f.mustTick && <span className="req" title="Required">*</span>}
          {err && <span className="err"> {err}</span>}
        </label>
      );
    };
    const renderField = (f: FieldDef) => {
      const err = errors[`${path}.${f.id}`];
      const hint = hints[`${path}.${f.id}`];
      const needed = f.required && !(f.requiredUnless && item?.[f.requiredUnless] === true);
      if (f.checkbox) {
        return (
          <div key={f.id} className={err ? 'invalid' : ''} style={{ alignSelf: 'end' }}>
            {tickBox(f)}
          </div>
        );
      }
      const na = besideField.get(f.id);
      const naOn = !!na && item?.[na.id] === true;
      const labelText = <>{f.label}{f.currencyFrom ? ` (${answers[f.currencyFrom.sectionId]?.[f.currencyFrom.fieldId] || 'choose the currency above'})` : ''} {needed && <span className="req" title="Required">*</span>}</>;
      const control = (
        <>
          {f.help && <span className="help">{f.help}</span>}
          {f.currencyFieldId ? (
            <div className="amtrow">
              <select aria-label="Currency" value={item?.[f.currencyFieldId] ?? ''} onChange={(e) => setItem({ ...item, [f.currencyFieldId!]: e.target.value })}>
                <option value="">Currency…</option>
                {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
              {f.sumOf
                ? <div className="computed">{typeof item?.[f.id] === 'number' ? amountText(item[f.id]) : '0.00'}</div>
                : <Input f={f} value={item?.[f.id]} set={(v) => setItem({ ...item, [f.id]: v })} countries={countries} docs={documents} />}
            </div>
          ) : f.sumOf ? (
            <div className="computed">{typeof item?.[f.id] === 'number' ? amountText(item[f.id]) : '0.00'}</div>
          ) : <Input f={f} value={item?.[f.id]} set={(v) => setItem({ ...item, [f.id]: v })} countries={countries} docs={documents} />}
          {f.usdEquivalent && (() => {
            const cur = f.currencyFrom ? answers[f.currencyFrom.sectionId]?.[f.currencyFrom.fieldId] : item?.[f.currencyFieldId ?? ''];
            const u = typeof item?.[f.id] === 'number' ? usdEquivalentText(item[f.id], cur, firmCurrency) : null;
            return u ? <div className="usdnote">{u}</div> : null;
          })()}
        </>
      );
      return (
        <div key={f.id} className={`${err ? 'invalid' : ''}${hint ? ' filled-by-ai' : ''}`} style={f.type === 'longtext' ? { gridColumn: '1 / -1' } : undefined}>
          {na ? (
            // The label and the small "Does not apply" tick share a row, so the tick is not inside the label.
            <div className="f">
              <div className="lblrow"><span className="lbl">{labelText}</span>{tickBox(na, true)}</div>
              <fieldset disabled={naOn} className="plain">{control}</fieldset>
            </div>
          ) : (
            <label className="f">{labelText}{control}</label>
          )}
          {err && <div className="err">{err}</div>}
          {hint && (
            <div className={`hint${hint.warnings.length || hint.confidence < 0.8 ? ' warn' : ''}`}>
              {hint.verified ? '✓ Confirmed by the passport check digits' : `Read from ${hint.source} (${Math.round(hint.confidence * 100)}% sure)`}
              {hint.warnings.map((w, i) => <div key={i}>⚠ {w}</div>)}
              <div className="muted">Check it against the document. You can change it.</div>
            </div>
          )}
        </div>
      );
    };
    // Fields are shown in runs: a run with a sub-heading (for example "Residential address") has its own heading and grid.
    const runs: { sub?: string; items: FieldDef[] }[] = [];
    for (const f of fields) {
      if (placed.has(f.id) && !f.subsection) continue;
      const last = runs[runs.length - 1];
      if (last && last.sub === f.subsection) last.items.push(f); else runs.push({ sub: f.subsection, items: [f] });
    }
    return (
      <div>
        {runs.map((run, i) => {
          const headTick = run.sub ? besideHeading.get(run.sub) : undefined;
          const own = run.items.filter((f) => !placed.has(f.id));
          const hide = !!headTick && item?.[headTick.id] === true;
          return (
            <div key={i} className={run.sub ? 'subsec' : undefined}>
              {run.sub && <div className="subhead"><span>{run.sub}</span>{headTick && tickBox(headTick, true)}</div>}
              {!hide && own.length > 0 && <div className={phoneRow ? 'grid2 phonerow' : 'grid2'}>{own.map(renderField)}</div>}
            </div>
          );
        })}
      </div>
    );
  };

  // Sections that follow each other with the same group heading share one numbered heading and appear as its sub-sections.
  const groups: { heading: string; sections: SectionDef[] }[] = [];
  for (const s of definition.sections) {
    const heading = s.group ?? s.title;
    const last = groups[groups.length - 1];
    if (last && last.heading === heading) last.sections.push(s); else groups.push({ heading, sections: [s] });
  }
  const entryName = (s: SectionDef) => {
    const m = /^Add (?:another )?(.+)$/i.exec(s.addLabel ?? '');
    return m ? m[1].charAt(0).toUpperCase() + m[1].slice(1) : s.title.split(' (')[0];
  };

  return (
    <div>
      {groups.map((g, gi) => (
        <div className="section" key={g.heading + gi}>
          <h3 className="sec-title"><span className="sec-no">{gi + 1}.</span> {g.heading}</h3>
          {g.sections.map((s) => {
            const sectionErr = errors[s.id];
            const subTitle = s.title !== g.heading ? s.title : null;
            if (!s.repeatable) {
              return (
                <div key={s.id} className={subTitle ? 'subsec' : undefined}>
                  {subTitle && <h4 className="sec-sub">{subTitle}</h4>}
                  {block(s, answers[s.id] ?? {}, s.id, (next) => onChange?.({ ...answers, [s.id]: next }))}
                </div>
              );
            }
            const items: any[] = Array.isArray(answers[s.id]) ? answers[s.id] : [];
            const setItems = (next: any[]) => onChange?.({ ...answers, [s.id]: next });
            // A tick that only one entry can carry (the primary phone number): ticking one clears it on the others.
            const setOne = (i: number, next: any) => setItems(items.map((x, j) => {
              if (j === i) return next;
              const cleared = { ...x };
              for (const f of s.fields) if (f.onlyOne && next[f.id] === true) cleared[f.id] = false;
              return cleared;
            }));
            return (
              <div key={s.id} className={subTitle ? 'subsec' : undefined}>
                <h4 className="sec-sub">{subTitle ?? g.heading} <span className="muted small">({items.length}{s.maxItems ? ` of max ${s.maxItems}` : ''})</span></h4>
                {sectionErr && <div className="err" style={{ marginBottom: 8 }}>{sectionErr}</div>}
                {items.length === 0 && readOnly && <div className="muted">None recorded.</div>}
                {items.map((item, i) => (
                  <div className="item" key={item._id ?? i}>
                    <div className="spread" style={{ marginBottom: 8 }}>
                      <b>{`${entryName(s)} ${i + 1}`}</b>
                      {!readOnly && <button className="sm" onClick={() => setItems(items.filter((_, j) => j !== i))}>Remove</button>}
                    </div>
                    {errors[`${s.id}[${i}]`] && <div className="err">{errors[`${s.id}[${i}]`]}</div>}
                    {block(s, item, `${s.id}[${i}]`, (next) => setOne(i, next))}
                  </div>
                ))}
                {!readOnly && items.length < (s.maxItems ?? 50) && (
                  <button onClick={() => {
                    // The first number added is the primary one until another is chosen.
                    const first: any = { _id: newItemId() };
                    for (const f of s.fields) if (f.onlyOne && items.length === 0) first[f.id] = true;
                    setItems([...items, first]);
                  }}>+ {s.addLabel ?? 'Add entry'}</button>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
