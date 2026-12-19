/**
 * Company structure chart: builds a full ownership and management picture from what the documents showed, and where
 * something is not available it adds an empty, marked box that says which documents to upload. Nothing is invented: every
 * name, role and percentage comes from the (possibly edited) details given; percentages on a chain are multiplied in code.
 */
export interface StructureOwner { name: string; percent: number | null; percentText?: string; nationality?: string | null; kind?: 'person' | 'company' | null; roles?: string[] }
export interface StructureOfficer { name: string; role: string; kind?: 'person' | 'company' | null; nationality?: string | null }
export interface StructureLink { owner: string; owned: string; percent: number | null }
export interface StructureInput { companyName: string; jurisdiction?: string; owners: StructureOwner[]; officers: StructureOfficer[]; links: StructureLink[] }

/**
 * One box of the chart. The chart is a tree with the subject company at the top; shareholders and their owners hang below it,
 * and directors and officers hang below it too (dashed line). `edge` says how a box is joined to its parent.
 */
export interface TreeNode {
  id: string; parentId: string | null; name: string; kind: 'person' | 'company' | 'placeholder' | 'blank';
  role: string; percent: string; nationality: string; detail: string; edge: 'ownership' | 'management' | 'missing';
}
export interface Structure { nodes: TreeNode[]; missing: string[] }
export interface PlacedNode extends TreeNode { x: number; y: number }

export const BOX_W = 190;
export const BOX_H = 104;
export const GAP_X = 24;
export const GAP_Y = 56;
export const UPLOAD_HINT = 'Upload the relevant documents to complete the structure';

/** Tidy tree layout: the leaves take consecutive slots, each parent is centred over its children, one row per level. The web app has the same function. */
export function layoutTree(nodes: TreeNode[]): { placed: PlacedNode[]; width: number; height: number } {
  const kids = new Map<string | null, TreeNode[]>();
  for (const n of nodes) kids.set(n.parentId, [...(kids.get(n.parentId) ?? []), n]);
  const x = new Map<string, number>(); const depth = new Map<string, number>();
  let slot = 0; let maxDepth = 0;
  const place = (n: TreeNode, d: number) => {
    depth.set(n.id, d); maxDepth = Math.max(maxDepth, d);
    const c = kids.get(n.id) ?? [];
    if (c.length === 0) { x.set(n.id, slot * (BOX_W + GAP_X)); slot++; return; }
    c.forEach((k) => place(k, d + 1));
    x.set(n.id, (x.get(c[0].id)! + x.get(c[c.length - 1].id)!) / 2);
  };
  (kids.get(null) ?? []).forEach((r) => place(r, 0));
  const placed = nodes.filter((n) => x.has(n.id)).map((n) => ({ ...n, x: x.get(n.id)!, y: depth.get(n.id)! * (BOX_H + GAP_Y) }));
  return { placed, width: Math.max(1, slot) * (BOX_W + GAP_X) - GAP_X, height: (maxDepth + 1) * (BOX_H + GAP_Y) - GAP_Y };
}

const idOf = (n: string) => n.trim().toLowerCase().replace(/\s+/g, ' ');
const COMPANY_WORDS = /\b(ltd|limited|llc|l\.l\.c|fze|fzc|fzco|fz-llc|inc|incorporated|corp|corporation|plc|gmbh|s\.a|sa|ag|bv|b\.v|nv|llp|lp|holdings?|company|co|trust|foundation|establishment|group|partners|fund|bank|trading)\b/i;
const pct = (n: number) => `${Math.round(n * 100) / 100}%`;
const num = (n: number) => String(Math.round(n * 100) / 100);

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

  // ---- the tree: the subject at the top; owners (and their owners) below it; directors and officers below it as well
  const out: TreeNode[] = [];
  let seq = 0;
  const nid = () => `n${++seq}`;
  const detailOf = (n: N, isOwnerOfSubject: boolean) => {
    const parts: string[] = [];
    const eff = effective.get(n.id);
    if (eff !== undefined && n.kind === 'person' && !isOwnerOfSubject) parts.push(`Effective ${pct(eff)} (calculated)`);
    return parts.join(' · ');
  };
  const roleOf = (n: N) => {
    const roles = [...n.roles];
    const eff = effective.get(n.id);
    if (n.kind === 'person' && eff !== undefined && eff >= 25 && !roles.some((r) => /ubo/i.test(r))) roles.push('UBO');
    return roles.join(' · ') || (n.kind === 'company' ? 'Company' : 'Person');
  };
  const rootId = nid();
  out.push({ id: rootId, parentId: null, name: S.label, kind: 'company', role: subjectName ? 'Subject company' : 'Name not available', percent: '', nationality: input.jurisdiction?.trim() ?? '', detail: '', edge: 'ownership' });
  const addBelow = (entityId: string, treeId: string, seen: Set<string>) => {
    for (const e of own.values()) {
      if (e.to !== entityId || seen.has(e.from)) continue;
      const n = nodes.get(e.from)!;
      const id = nid();
      out.push({
        id, parentId: treeId, name: n.label, kind: n.kind, role: roleOf(n), percent: e.percent !== null ? num(e.percent) : '', nationality: n.nationality ?? '',
        detail: [e.percent === null ? (e.text || '% not stated') : '', detailOf(n, entityId === subjectId)].filter(Boolean).join(' · '), edge: 'ownership',
      });
      addBelow(e.from, id, new Set([...seen, e.from]));
    }
    for (const p of placeholders) {
      if (p.childId !== entityId) continue;
      out.push({ id: nid(), parentId: treeId, name: p.title, kind: 'placeholder', role: '', percent: '', nationality: '', detail: p.hint, edge: 'missing' });
    }
  };
  addBelow(subjectId, rootId, new Set([subjectId]));
  for (const o of officerEdges) {
    const n = nodes.get(o.to)!;
    out.push({ id: nid(), parentId: rootId, name: n.label, kind: n.kind, role: o.role, percent: '', nationality: n.nationality ?? '', detail: '', edge: 'management' });
  }
  return { nodes: out, missing };
}
