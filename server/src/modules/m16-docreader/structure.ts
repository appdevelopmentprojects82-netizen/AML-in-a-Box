/**
 * Company structure chart: builds a full ownership and management picture from what the documents showed, and where
 * something is not available it adds an empty, marked box that says which documents to upload. Nothing is invented: every
 * name, role and percentage comes from the (possibly edited) details given; percentages on a chain are multiplied in code.
 */
export interface StructureOwner { name: string; percent: number | null; percentText?: string; nationality?: string | null; kind?: 'person' | 'company' | null; roles?: string[] }
export interface StructureOfficer { name: string; role: string; kind?: 'person' | 'company' | null; nationality?: string | null }
export interface StructureLink { owner: string; owned: string; percent: number | null }
export interface StructureInput { companyName: string; jurisdiction?: string; owners: StructureOwner[]; officers: StructureOfficer[]; links: StructureLink[] }

export interface StructureNode { id: string; label: string; kind: 'person' | 'company' | 'placeholder'; subject: boolean; lines: string[]; level: number; x: number; y: number }
export interface StructureEdge { from: string; to: string; label: string; style: 'ownership' | 'management' | 'missing' }
export interface Structure { nodes: StructureNode[]; edges: StructureEdge[]; width: number; height: number; missing: string[] }

export const BOX_W = 190;
export const BOX_H = 82;
const GAP_X = 26;
const GAP_Y = 54;
export const UPLOAD_HINT = 'Upload the relevant documents to complete the structure';

const idOf = (n: string) => n.trim().toLowerCase().replace(/\s+/g, ' ');
const COMPANY_WORDS = /\b(ltd|limited|llc|l\.l\.c|fze|fzc|fzco|fz-llc|inc|incorporated|corp|corporation|plc|gmbh|s\.a|sa|ag|bv|b\.v|nv|llp|lp|holdings?|company|co|trust|foundation|establishment|group|partners|fund|bank|trading)\b/i;
const pct = (n: number) => `${Math.round(n * 100) / 100}%`;

export function buildStructure(input: StructureInput): Structure {
  type N = { id: string; label: string; kind: 'person' | 'company'; roles: string[]; nationality: string | null };
  const nodes = new Map<string, N>();
  const touch = (name: string, kind?: 'person' | 'company' | null, nationality?: string | null): N | null => {
    const label = name.trim();
    if (!label) return null;
    const id = idOf(label);
    let n = nodes.get(id);
    if (!n) { n = { id, label, kind: kind ?? (COMPANY_WORDS.test(label) ? 'company' : 'person'), roles: [], nationality: nationality ?? null }; nodes.set(id, n); }
    else { if (kind) n.kind = kind; if (nationality && !n.nationality) n.nationality = nationality; }
    return n;
  };
  const addRole = (n: N, r: string) => { if (r && !n.roles.includes(r)) n.roles.push(r); };

  const missing: string[] = [];
  const subjectName = input.companyName.trim();
  const subjectId = subjectName ? idOf(subjectName) : '__subject__';
  const subject = touch(subjectName || 'Company name not available', 'company')!;
  if (!subjectName) { nodes.delete(idOf(subject.label)); nodes.set(subjectId, { ...subject, id: subjectId }); missing.push('The company name was not found. Upload the trade licence or certificate of incorporation.'); }
  const S = nodes.get(subjectId)!;

  // Ownership edges: from the owner list (direct holders of the subject) and from the who-owns-whom links.
  const own = new Map<string, { from: string; to: string; percent: number | null; text: string }>();
  const putEdge = (from: string, to: string, percent: number | null, text = '') => {
    if (from === to) return;
    const k = `${from}>${to}`;
    const cur = own.get(k);
    if (!cur) own.set(k, { from, to, percent, text });
    else { if (cur.percent === null && percent !== null) cur.percent = percent; if (!cur.text && text) cur.text = text; }
  };
  for (const o of input.owners) {
    const n = touch(o.name, o.kind, o.nationality);
    if (!n) continue;
    addRole(n, 'Shareholder');
    for (const r of o.roles ?? []) if (!/^shareholder$/i.test(r)) addRole(n, r);
    putEdge(n.id, subjectId, o.percent, o.percentText ?? '');
  }
  for (const l of input.links) {
    const a = touch(l.owner); const b = idOf(l.owned) === subjectId ? S : touch(l.owned);
    if (a && b) putEdge(a.id, b.id, l.percent);
  }
  const officerEdges: { to: string; role: string }[] = [];
  for (const o of input.officers) {
    const n = touch(o.name, o.kind, o.nationality);
    if (!n || n.id === subjectId) continue;
    addRole(n, o.role);
    if (!own.has(`${n.id}>${subjectId}`)) officerEdges.push({ to: n.id, role: o.role });
  }

  const placeholders: { id: string; title: string; hint: string; childId: string; above: boolean }[] = [];
  const parentsOf = (id: string) => [...own.values()].filter((e) => e.to === id);

  // 1. Who owns the subject?
  const direct = parentsOf(subjectId);
  if (direct.length === 0) {
    placeholders.push({ id: 'ph-shareholders', title: 'Shareholders and ultimate owners not available', hint: 'Upload a share certificate, register of members, MoA/AoA or certificate of incumbency. ' + UPLOAD_HINT, childId: subjectId, above: true });
    missing.push('Shareholders and ultimate beneficial owners: upload a share certificate, register of members, MoA/AoA or certificate of incumbency.');
  } else if (direct.every((e) => e.percent !== null)) {
    const sum = direct.reduce((a, e) => a + (e.percent ?? 0), 0);
    if (sum < 99.99) {
      placeholders.push({ id: 'ph-remaining', title: `Remaining ${pct(100 - sum)} not identified`, hint: 'Holder of the rest of the shares is not shown. ' + UPLOAD_HINT, childId: subjectId, above: true });
      missing.push(`The shareholders found hold ${pct(sum)}. The holder of the remaining ${pct(100 - sum)} is not shown: upload the register of members or a share certificate.`);
    }
  } else {
    missing.push('Some shareholders have no percentage in the documents. Add it by hand in the owners table, or upload the share certificate or register of members.');
  }
  // 2. A shareholder that is itself a company needs its own owners shown.
  for (const n of nodes.values()) {
    if (n.id === subjectId || n.kind !== 'company') continue;
    if (!own.has(`${n.id}>${subjectId}`) && ![...own.values()].some((e) => e.from === n.id)) continue; // not part of the ownership chain
    if (parentsOf(n.id).length === 0) {
      placeholders.push({ id: `ph-own-${n.id}`, title: `Owners of ${n.label} not available`, hint: `Upload ${n.label}'s certificate of incumbency, register of members or registry extract. ${UPLOAD_HINT}`, childId: n.id, above: true });
      missing.push(`Owners of ${n.label}: not shown. Upload its register of members, certificate of incumbency or registry extract.`);
    }
  }
  // 3. Directors and other officers.
  const hasDirector = [...nodes.values()].some((n) => n.roles.some((r) => /director/i.test(r)));
  if (!hasDirector) {
    placeholders.push({ id: 'ph-directors', title: 'Directors not available', hint: 'Upload the register of directors, certificate of incumbency, trade licence or a registry extract. ' + UPLOAD_HINT, childId: subjectId, above: false });
    missing.push('Directors: upload the register of directors, certificate of incumbency, trade licence or a registry extract.');
  }

  // Effective ownership of each person in the subject company, multiplied along every chain (a chain with a missing percentage is not counted).
  const effective = new Map<string, number>();
  const walk = (id: string, factor: number, seen: Set<string>) => {
    for (const e of parentsOf(id)) {
      if (e.percent === null || seen.has(e.from)) continue;
      const f = factor * (e.percent / 100);
      const n = nodes.get(e.from);
      if (n?.kind === 'person') effective.set(e.from, (effective.get(e.from) ?? 0) + f * 100);
      walk(e.from, f, new Set([...seen, e.from]));
    }
  };
  walk(subjectId, 1, new Set([subjectId]));

  // ---- node and edge lists
  const out: Omit<StructureNode, 'x' | 'y' | 'level'>[] = [];
  const outEdges: StructureEdge[] = [];
  for (const n of nodes.values()) {
    const isS = n.id === subjectId;
    const lines: string[] = [];
    if (isS) { lines.push(subjectName ? 'Subject company' : 'Name not available'); if (input.jurisdiction?.trim()) lines.push(input.jurisdiction.trim()); }
    else {
      const roles = [...n.roles];
      const eff = effective.get(n.id);
      if (n.kind === 'person' && eff !== undefined && eff >= 25 && !roles.some((r) => /ubo/i.test(r))) roles.push('UBO');
      lines.push(roles.join(' · ') || (n.kind === 'company' ? 'Company' : 'Person'));
      if (eff !== undefined && n.kind === 'person' && parentsOf(subjectId).every((e) => e.from !== n.id)) lines.push(`Effective ${pct(eff)} (calculated)`);
      if (n.nationality) lines.push(n.nationality);
    }
    out.push({ id: n.id, label: n.label, kind: n.kind, subject: isS, lines });
  }
  for (const e of own.values()) outEdges.push({ from: e.from, to: e.to, label: e.percent !== null ? pct(e.percent) : e.text || '% not stated', style: 'ownership' });
  for (const o of officerEdges) outEdges.push({ from: subjectId, to: o.to, label: o.role, style: 'management' });
  for (const p of placeholders) {
    out.push({ id: p.id, label: p.title, kind: 'placeholder', subject: false, lines: [p.hint] });
    outEdges.push(p.above ? { from: p.id, to: p.childId, label: '', style: 'missing' } : { from: p.childId, to: p.id, label: '', style: 'missing' });
  }

  // ---- levels: owners at the top, the subject below them, officers below the subject
  const parents = new Map<string, string[]>();
  for (const e of outEdges) parents.set(e.to, [...(parents.get(e.to) ?? []), e.from]);
  const level = new Map<string, number>();
  const depth = (id: string, seen: Set<string>): number => {
    if (level.has(id)) return level.get(id)!;
    if (seen.has(id)) return 0;
    seen.add(id);
    const ps = parents.get(id) ?? [];
    const d = ps.length ? 1 + Math.max(...ps.map((p) => depth(p, seen))) : 0;
    level.set(id, d);
    return d;
  };
  out.forEach((n) => depth(n.id, new Set()));
  const maxLevel = Math.max(0, ...level.values());
  const rows: string[][] = Array.from({ length: maxLevel + 1 }, () => []);
  out.forEach((n) => rows[level.get(n.id) ?? 0].push(n.id));
  const width = Math.max(1, ...rows.map((r) => r.length)) * (BOX_W + GAP_X) - GAP_X;
  const pos = new Map<string, { x: number; y: number; level: number }>();
  rows.forEach((row, lv) => {
    const rowW = row.length * (BOX_W + GAP_X) - GAP_X;
    row.forEach((id, i) => pos.set(id, { x: (width - rowW) / 2 + i * (BOX_W + GAP_X), y: lv * (BOX_H + GAP_Y), level: lv }));
  });
  return {
    nodes: out.map((n) => ({ ...n, ...pos.get(n.id)! })), edges: outEdges, width, height: (maxLevel + 1) * (BOX_H + GAP_Y) - GAP_Y, missing,
  };
}
