/** Ownership structure drawn as boxes and lines: owners at the top, the companies they own below. Same layout rules as the PDF. */
export interface Link { owner: string; owned: string; percent: number | null }
const NODE_W = 150, NODE_H = 40, GAP_X = 24, GAP_Y = 56;

export function layoutOrganogram(links: Link[]) {
  const id = (n: string) => n.trim().toLowerCase();
  const labels = new Map<string, string>();
  const names: string[] = [];
  for (const l of links) for (const n of [l.owner, l.owned]) if (!labels.has(id(n))) { labels.set(id(n), n.trim()); names.push(id(n)); }
  const parents = new Map<string, string[]>();
  for (const l of links) parents.set(id(l.owned), [...(parents.get(id(l.owned)) ?? []), id(l.owner)]);
  const level = new Map<string, number>();
  const depth = (n: string, seen: Set<string>): number => {
    if (level.has(n)) return level.get(n)!;
    if (seen.has(n)) return 0;
    seen.add(n);
    const ps = parents.get(n) ?? [];
    const d = ps.length ? 1 + Math.max(...ps.map((p) => depth(p, seen))) : 0;
    level.set(n, d);
    return d;
  };
  names.forEach((n) => depth(n, new Set()));
  const maxLevel = Math.max(0, ...level.values());
  const rows: string[][] = Array.from({ length: maxLevel + 1 }, () => []);
  names.forEach((n) => rows[level.get(n) ?? 0].push(n));
  const width = Math.max(1, ...rows.map((r) => r.length)) * (NODE_W + GAP_X) - GAP_X;
  const nodes: { id: string; label: string; x: number; y: number }[] = [];
  rows.forEach((row, lv) => {
    const rowW = row.length * (NODE_W + GAP_X) - GAP_X;
    row.forEach((n, i) => nodes.push({ id: n, label: labels.get(n)!, x: (width - rowW) / 2 + i * (NODE_W + GAP_X), y: lv * (NODE_H + GAP_Y) }));
  });
  return { nodes, edges: links.map((l) => ({ from: id(l.owner), to: id(l.owned), percent: l.percent })), width, height: (maxLevel + 1) * (NODE_H + GAP_Y) - GAP_Y };
}

export function Organogram({ links }: { links: Link[] }) {
  if (links.length === 0) return null;
  const lay = layoutOrganogram(links);
  const by = new Map(lay.nodes.map((n) => [n.id, n]));
  const pad = 12;
  return (
    <div className="org-wrap">
      <svg width={lay.width + pad * 2} height={lay.height + pad * 2} role="img" aria-label="Ownership structure">
        <g transform={`translate(${pad},${pad})`}>
          {lay.edges.map((e, i) => {
            const a = by.get(e.from), b = by.get(e.to);
            if (!a || !b) return null;
            const x1 = a.x + NODE_W / 2, y1 = a.y + NODE_H, x2 = b.x + NODE_W / 2, y2 = b.y, my = (y1 + y2) / 2;
            return <g key={i}><path d={`M${x1} ${y1}V${my}H${x2}V${y2}`} fill="none" stroke="#7c8aa5" strokeWidth="1.4" />{e.percent !== null && <text x={x2 + 4} y={my - 3} fontSize="11" fill="#334">{e.percent}%</text>}</g>;
          })}
          {lay.nodes.map((n) => (
            <g key={n.id}><rect x={n.x} y={n.y} width={NODE_W} height={NODE_H} rx="7" fill="#eef2f8" stroke="#14233b" />
              <foreignObject x={n.x + 4} y={n.y + 2} width={NODE_W - 8} height={NODE_H - 4}><div style={{ fontSize: 11.5, fontWeight: 600, color: '#14233b', textAlign: 'center', lineHeight: 1.15, height: NODE_H - 4, display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>{n.label}</div></foreignObject></g>
          ))}
        </g>
      </svg>
    </div>
  );
}
