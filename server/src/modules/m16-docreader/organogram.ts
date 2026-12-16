/** Lays out an ownership structure (who owns whom) as levels, owners at the top. The web app has the same function. */
export interface Link { owner: string; owned: string; percent: number | null }
export interface OrgNode { id: string; label: string; level: number; x: number; y: number }
export interface OrgLayout { nodes: OrgNode[]; edges: { from: string; to: string; percent: number | null }[]; width: number; height: number }

export const NODE_W = 150;
export const NODE_H = 40;
const GAP_X = 24;
const GAP_Y = 56;

export function layoutOrganogram(links: Link[]): OrgLayout {
  const names: string[] = [];
  const idOf = (n: string) => n.trim().toLowerCase();
  const labels = new Map<string, string>();
  for (const l of links) for (const n of [l.owner, l.owned]) { if (!labels.has(idOf(n))) { labels.set(idOf(n), n.trim()); names.push(idOf(n)); } }
  const parents = new Map<string, string[]>();
  for (const l of links) parents.set(idOf(l.owned), [...(parents.get(idOf(l.owned)) ?? []), idOf(l.owner)]);
  const level = new Map<string, number>();
  const depth = (n: string, seen: Set<string>): number => {
    if (level.has(n)) return level.get(n)!;
    if (seen.has(n)) return 0; // a cycle in the data: stop
    seen.add(n);
    const ps = parents.get(n) ?? [];
    const d = ps.length ? 1 + Math.max(...ps.map((p) => depth(p, seen))) : 0;
    level.set(n, d);
    return d;
  };
  for (const n of names) depth(n, new Set());
  const maxLevel = Math.max(0, ...level.values());
  const rows: string[][] = Array.from({ length: maxLevel + 1 }, () => []);
  for (const n of names) rows[level.get(n) ?? 0].push(n);
  const widest = Math.max(1, ...rows.map((r) => r.length));
  const width = widest * (NODE_W + GAP_X) - GAP_X;
  const nodes: OrgNode[] = [];
  rows.forEach((row, lv) => {
    const rowW = row.length * (NODE_W + GAP_X) - GAP_X;
    row.forEach((n, i) => nodes.push({ id: n, label: labels.get(n)!, level: lv, x: (width - rowW) / 2 + i * (NODE_W + GAP_X), y: lv * (NODE_H + GAP_Y) }));
  });
  return { nodes, edges: links.map((l) => ({ from: idOf(l.owner), to: idOf(l.owned), percent: l.percent })), width, height: (maxLevel + 1) * (NODE_H + GAP_Y) - GAP_Y };
}
