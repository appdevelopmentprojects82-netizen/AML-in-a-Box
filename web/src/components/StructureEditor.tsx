import { useMemo, useState } from 'react';

/**
 * Editable company structure chart. The company is the single box at the top; shareholders (and their owners) and directors hang
 * below it. Every text can be clicked, changed and copied; each box has a × to delete it (with everything below it) and a +
 * to add a box under it. The connecting lines are redrawn from the boxes every time, so they always follow the layout.
 */
export interface TreeNode {
  id: string; parentId: string | null; name: string; kind: 'person' | 'company' | 'placeholder' | 'blank';
  role: string; percent: string; nationality: string; detail: string; edge: 'ownership' | 'management' | 'missing';
}
export const BOX_W = 190, BOX_H = 104, GAP_X = 24, GAP_Y = 56;

/** Same layout as the server uses for the PDF: leaves take consecutive slots, parents are centred over their children. */
export function layoutTree(nodes: TreeNode[]) {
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

/** Names in the chart are kept in English letters: accents are dropped and other scripts cannot be typed or pasted. */
const english = (v: string) => v.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9 .,'&()/\-]/g, '').replace(/\n/g, ' ');

const newId = () => `n${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

export function StructureEditor({ nodes, onChange }: { nodes: TreeNode[]; onChange: (n: TreeNode[]) => void }) {
  const [menu, setMenu] = useState<string | null>(null);
  const lay = useMemo(() => layoutTree(nodes), [nodes]);
  const by = new Map(lay.placed.map((n) => [n.id, n]));
  const pad = 12;

  const patch = (id: string, p: Partial<TreeNode>) => onChange(nodes.map((n) => (n.id === id ? { ...n, ...p } : n)));
  const below = (id: string): string[] => nodes.filter((n) => n.parentId === id).flatMap((n) => [n.id, ...below(n.id)]);
  const remove = (n: TreeNode) => {
    const gone = new Set([n.id, ...below(n.id)]);
    if (gone.size > 1 && !window.confirm(`Delete “${n.name || 'this box'}” and the ${gone.size - 1} box(es) below it?`)) return;
    onChange(nodes.filter((x) => !gone.has(x.id)));
  };
  const add = (parentId: string, edge: 'ownership' | 'management') => {
    setMenu(null);
    onChange([...nodes, { id: newId(), parentId, name: '', kind: 'blank', role: edge === 'ownership' ? 'Shareholder' : 'Director', percent: '', nationality: '', detail: '', edge }]);
  };
  const rename = (n: TreeNode, name: string) => patch(n.id, n.kind === 'placeholder' ? { name, kind: 'person', detail: '', edge: n.edge === 'missing' ? 'ownership' : n.edge } : { name });

  return (
    <div className="sed-wrap">
      <div className="sed" style={{ width: lay.width + pad * 2, height: lay.height + pad * 2 + 14 }}>
        <svg width={lay.width + pad * 2} height={lay.height + pad * 2} className="sed-lines" aria-hidden="true">
          <g transform={`translate(${pad},${pad})`}>
            {lay.placed.map((n) => {
              const a = n.parentId ? by.get(n.parentId) : null;
              if (!a) return null;
              const x1 = a.x + BOX_W / 2, y1 = a.y + BOX_H, x2 = n.x + BOX_W / 2, y2 = n.y, my = (y1 + y2) / 2;
              return <path key={n.id} d={`M${x1} ${y1}V${my}H${x2}V${y2}`} fill="none" stroke={n.edge === 'missing' ? '#b45309' : '#6b7a99'} strokeWidth="1.6" strokeDasharray={n.edge === 'ownership' ? undefined : '5 4'} />;
            })}
          </g>
        </svg>
        {lay.placed.map((n) => {
          const root = n.parentId === null;
          const ph = n.kind === 'placeholder';
          return (
            <div key={n.id} className={`sbox ${root ? 'root' : ph ? 'ph' : n.kind === 'company' ? 'co' : ''}`} style={{ left: n.x + pad, top: n.y + pad, width: BOX_W, height: BOX_H }}>
              {!root && <button type="button" className="sdel" title="Delete this box" aria-label="Delete this box" onClick={() => remove(n)}>×</button>}
              {n.edge === 'ownership' && !root && (
                <div className="spct" title="Share held, in percent">
                  <input type="text" inputMode="decimal" value={n.percent} placeholder="–" aria-label="Ownership percentage" onChange={(e) => patch(n.id, { percent: e.target.value.replace(/[^0-9.]/g, '').slice(0, 6) })} />%
                </div>
              )}
              <textarea className="sname" rows={2} value={n.name} placeholder="Click to enter a name" aria-label="Name" onChange={(e) => rename(n, english(e.target.value))} />
              {ph
                ? <textarea className="shint" rows={3} value={n.detail} aria-label="What is missing" onChange={(e) => patch(n.id, { detail: e.target.value })} />
                : <>
                    <input className="srole" type="text" value={n.role} placeholder={root ? 'Subject company' : 'Role'} aria-label="Role" onChange={(e) => patch(n.id, { role: english(e.target.value) })} />
                    <input className="snat" type="text" value={n.nationality} placeholder={root ? 'Country of incorporation' : 'Nationality'} aria-label={root ? 'Country of incorporation' : 'Nationality'} onChange={(e) => patch(n.id, { nationality: english(e.target.value) })} />
                  </>}
              <button type="button" className="sadd" title="Add a box below" aria-label="Add a box below" onClick={() => setMenu(menu === n.id ? null : n.id)}>+</button>
              {menu === n.id && (
                <div className="smenu" role="menu">
                  <button type="button" onClick={() => add(n.id, 'ownership')}>Shareholder / owner</button>
                  <button type="button" onClick={() => add(n.id, 'management')}>Director / officer</button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
