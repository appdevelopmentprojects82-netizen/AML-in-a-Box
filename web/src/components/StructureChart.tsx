/** Company structure chart drawn from the server's layout: owners above, the subject company, officers below. Dashed amber boxes mark information that is not available. */
export interface SNode { id: string; label: string; kind: 'person' | 'company' | 'placeholder'; subject: boolean; lines: string[]; x: number; y: number }
export interface SEdge { from: string; to: string; label: string; style: 'ownership' | 'management' | 'missing' }
export interface Structure { nodes: SNode[]; edges: SEdge[]; width: number; height: number; missing: string[] }
const W = 190, H = 82;

export function StructureChart({ s }: { s: Structure }) {
  const by = new Map(s.nodes.map((n) => [n.id, n]));
  const pad = 14;
  return (
    <div className="org-wrap">
      <svg width={s.width + pad * 2} height={s.height + pad * 2} role="img" aria-label="Company structure">
        <g transform={`translate(${pad},${pad})`}>
          {s.edges.map((e, i) => {
            const a = by.get(e.from), b = by.get(e.to);
            if (!a || !b) return null;
            const x1 = a.x + W / 2, y1 = a.y + H, x2 = b.x + W / 2, y2 = b.y, my = (y1 + y2) / 2;
            const miss = e.style === 'missing';
            return (
              <g key={i}>
                <path d={`M${x1} ${y1}V${my}H${x2}V${y2}`} fill="none" stroke={miss ? '#b45309' : '#7c8aa5'} strokeWidth="1.5" strokeDasharray={e.style === 'ownership' ? undefined : '5 4'} />
                {e.label && <text x={x2 + 5} y={my - 4} fontSize="11.5" fontWeight="600" fill="#243247">{e.label}</text>}
              </g>
            );
          })}
          {s.nodes.map((n) => {
            const ph = n.kind === 'placeholder';
            const fill = n.subject ? '#14233b' : ph ? '#fffbeb' : n.kind === 'person' ? '#ffffff' : '#eef2f8';
            const fg = n.subject ? '#ffffff' : ph ? '#92400e' : '#14233b';
            return (
              <g key={n.id}>
                <rect x={n.x} y={n.y} width={W} height={H} rx="8" fill={fill} stroke={ph ? '#b45309' : '#14233b'} strokeWidth={n.subject ? 2 : 1.3} strokeDasharray={ph ? '5 4' : undefined} />
                <foreignObject x={n.x + 6} y={n.y + 4} width={W - 12} height={H - 8}>
                  <div style={{ height: H - 8, display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', textAlign: 'center', color: fg, overflow: 'hidden', lineHeight: 1.2 }}>
                    <div style={{ fontSize: ph ? 11 : 12.5, fontWeight: 700 }}>{n.label}</div>
                    {n.lines.map((l, i) => <div key={i} style={{ fontSize: ph ? 10 : 11, opacity: n.subject ? 0.85 : 0.8, marginTop: 2 }}>{l}</div>)}
                  </div>
                </foreignObject>
              </g>
            );
          })}
        </g>
      </svg>
    </div>
  );
}
