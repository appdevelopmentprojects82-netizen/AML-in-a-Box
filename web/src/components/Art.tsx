import type { ReactNode } from 'react';

/**
 * Original artwork for the module tiles: layered gradients with fine line illustrations, drawn as SVG so it stays sharp at any size
 * and needs no image files. Each module has its own colour and motif.
 */
const W = 264, H = 352;
const line = { fill: 'none', stroke: 'rgba(255,255,255,.78)', strokeWidth: 1.6, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
const soft = { fill: 'none', stroke: 'rgba(255,255,255,.28)', strokeWidth: 1 };
const { fill: _f1, ...ln } = line; const { fill: _f2, ...sf } = soft;
const gold = { fill: 'none', stroke: '#e3c37e', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };

const { fill: _f3, ...gl } = gold;
function Frame({ id, from, to, glow, children }: { id: string; from: string; to: string; glow: string; children: ReactNode }) {
  return (
    <svg className="art" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <linearGradient id={`bg-${id}`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor={from} /><stop offset="1" stopColor={to} /></linearGradient>
        <radialGradient id={`gl-${id}`} cx=".5" cy=".38" r=".6"><stop offset="0" stopColor={glow} stopOpacity=".55" /><stop offset="1" stopColor={glow} stopOpacity="0" /></radialGradient>
        <pattern id={`gr-${id}`} width="22" height="22" patternUnits="userSpaceOnUse"><path d="M22 0H0V22" fill="none" stroke="rgba(255,255,255,.05)" strokeWidth="1" /></pattern>
      </defs>
      <rect width={W} height={H} fill={`url(#bg-${id})`} />
      <rect width={W} height={H} fill={`url(#gr-${id})`} />
      <rect width={W} height={H} fill={`url(#gl-${id})`} />
      <circle cx="224" cy="40" r="90" fill="rgba(255,255,255,.04)" /><circle cx="30" cy="250" r="70" fill="rgba(255,255,255,.035)" />
      {children}
    </svg>
  );
}

const ARTS: Record<string, () => ReactNode> = {
  // Onboarding: a person card, ticks and a ribbon
  M01: () => (
    <Frame id="M01" from="#0d2b57" to="#1b5fb4" glow="#6fb0ff">
      <rect x="62" y="70" width="140" height="150" rx="14" fill="rgba(255,255,255,.08)" {...ln} />
      <circle cx="132" cy="116" r="22" {...line} /><path d="M92 196c4-26 22-40 40-40s36 14 40 40" {...line} />
      <path d="M84 214h96" {...soft} />
      <circle cx="198" cy="84" r="20" fill="#e3c37e" /><path d="M189 84l7 7 13-14" fill="none" stroke="#3b2a08" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M40 250h60M40 262h38" {...soft} />
    </Frame>
  ),
  // Screening: magnifier over a globe
  M02: () => (
    <Frame id="M02" from="#052f3a" to="#0f7c86" glow="#5fe3d4">
      <circle cx="120" cy="140" r="62" {...line} /><ellipse cx="120" cy="140" rx="26" ry="62" {...soft} /><path d="M58 140h124M70 108h100M70 172h100" {...soft} />
      <circle cx="160" cy="170" r="38" fill="rgba(5,47,58,.55)" {...gl} /><path d="M188 198l32 32" {...gl} strokeWidth={4} />
      <circle cx="150" cy="160" r="3.2" fill="#e3c37e" /><circle cx="170" cy="176" r="3.2" fill="#e3c37e" /><circle cx="156" cy="184" r="3.2" fill="#e3c37e" />
    </Frame>
  ),
  // Risk: gauge
  M03: () => (
    <Frame id="M03" from="#3a1530" to="#b2432f" glow="#ffb261">
      <path d="M52 190a80 80 0 0 1 160 0" {...soft} strokeWidth={14} stroke="rgba(255,255,255,.12)" />
      <path d="M52 190a80 80 0 0 1 56-76" fill="none" stroke="#5fd39a" strokeWidth="14" strokeLinecap="round" />
      <path d="M112 112a80 80 0 0 1 56 8" fill="none" stroke="#f2c14e" strokeWidth="14" strokeLinecap="round" />
      <path d="M172 122a80 80 0 0 1 40 68" fill="none" stroke="#ef5b4b" strokeWidth="14" strokeLinecap="round" />
      <path d="M132 190l44-46" {...gl} strokeWidth={3.5} /><circle cx="132" cy="190" r="9" fill="#e3c37e" />
      <path d="M70 226h124M84 240h96" {...soft} />
    </Frame>
  ),
  // 360 Database: orbit rings with nodes
  M15: () => (
    <Frame id="M15" from="#1a1650" to="#5b3fc4" glow="#a99bff">
      <ellipse cx="132" cy="140" rx="86" ry="34" {...soft} /><ellipse cx="132" cy="140" rx="86" ry="34" {...soft} transform="rotate(60 132 140)" /><ellipse cx="132" cy="140" rx="86" ry="34" {...soft} transform="rotate(-60 132 140)" />
      <circle cx="132" cy="140" r="26" fill="rgba(255,255,255,.1)" {...ln} /><path d="M120 140h24M132 128v24" {...gl} />
      {[[48, 120], [216, 160], [100, 74], [168, 208], [190, 84], [78, 196]].map(([x, y], i) => <g key={i}><circle cx={x} cy={y} r="6" fill="#e3c37e" /><path d={`M${x} ${y}L132 140`} {...sf} /></g>)}
    </Frame>
  ),
  // Internal watchlist: eye over a name card
  M04: () => (
    <Frame id="M04" from="#3a0d0d" to="#a33a2a" glow="#ff9a7a">
      <rect x="64" y="86" width="136" height="104" rx="10" fill="rgba(255,255,255,.08)" {...ln} />
      <path d="M82 118h64M82 136h96M82 154h72" {...soft} strokeWidth={2} />
      <path d="M52 222c24-34 52-50 80-50s56 16 80 50c-24 34-52 50-80 50s-56-16-80-50z" fill="rgba(0,0,0,.25)" {...gl} />
      <circle cx="132" cy="222" r="17" fill="#e3c37e" /><circle cx="132" cy="222" r="7" fill="#3a0d0d" />
    </Frame>
  ),
  // goAML SAR/STR: document with seal
  M07: () => (
    <Frame id="M07" from="#34101c" to="#8a2a43" glow="#ff8da8">
      <path d="M78 66h86l30 30v128a8 8 0 0 1-8 8H78a8 8 0 0 1-8-8V74a8 8 0 0 1 8-8z" fill="rgba(255,255,255,.08)" {...ln} /><path d="M164 66v30h30" {...ln} />
      <path d="M88 118h74M88 136h90M88 154h62M88 172h80" {...soft} strokeWidth={2} />
      <circle cx="170" cy="204" r="26" fill="#e3c37e" /><path d="M158 204l9 9 16-18" fill="none" stroke="#3a1a0a" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M156 226l-6 22 20-8 14 12 2-24" fill="#c99a49" opacity=".9" />
    </Frame>
  ),
  // Document reader: page with a scan beam
  M16: () => (
    <Frame id="M16" from="#241046" to="#7a35b6" glow="#d29bff">
      <rect x="74" y="64" width="116" height="156" rx="10" fill="rgba(255,255,255,.08)" {...ln} />
      <path d="M90 94h60M90 112h84M90 130h72M90 148h80M90 166h50" {...soft} strokeWidth={2} />
      <rect x="58" y="136" width="148" height="3" rx="2" fill="#e3c37e" /><rect x="58" y="128" width="148" height="20" fill="rgba(227,195,126,.14)" />
      <path d="M58 90V64h26M206 90V64h-26M58 196v26h26M206 196v26h-26" {...gold} />
    </Frame>
  ),
  // Policies: shield with book
  M09: () => (
    <Frame id="M09" from="#0a3324" to="#1f8a5b" glow="#7fe6b3">
      <path d="M132 64l64 22v50c0 44-26 74-64 90-38-16-64-46-64-90V86z" fill="rgba(255,255,255,.08)" {...ln} />
      <path d="M104 116h56a6 6 0 0 1 6 6v52a6 6 0 0 1-6 6h-56a6 6 0 0 1-6-6v-52a6 6 0 0 1 6-6z" {...gold} /><path d="M132 116v64M110 134h14M140 134h14M110 150h14M140 150h14" {...soft} strokeWidth={1.6} />
    </Frame>
  ),
  // Archive: vault
  M10: () => (
    <Frame id="M10" from="#1b2431" to="#4a5a73" glow="#9fb4d6">
      <rect x="54" y="68" width="156" height="156" rx="18" fill="rgba(255,255,255,.07)" {...ln} />
      <circle cx="132" cy="146" r="48" {...ln} /><circle cx="132" cy="146" r="30" {...sf} /><circle cx="132" cy="146" r="8" fill="#e3c37e" />
      {[0, 60, 120, 180, 240, 300].map((a) => <path key={a} d="M132 146L132 108" {...gold} strokeWidth={2.4} transform={`rotate(${a} 132 146)`} />)}
      <path d="M72 224v12M192 224v12" {...line} />
    </Frame>
  ),
  // Reports: bars and a line
  M13: () => (
    <Frame id="M13" from="#06324a" to="#127fa8" glow="#6fd8ff">
      <path d="M58 220h150" {...soft} />
      {[[70, 70], [100, 104], [130, 84], [160, 124], [190, 150]].map(([x, h], i) => <rect key={i} x={x - 9} y={220 - h} width="18" height={h} rx="4" fill={i === 3 ? '#e3c37e' : 'rgba(255,255,255,.22)'} {...(i === 3 ? {} : { stroke: 'rgba(255,255,255,.6)', strokeWidth: 1.2 })} />)}
      <path d="M62 150l36-30 30 14 34-44 40 26" {...gold} />
    </Frame>
  ),
  // Alerts and investigations: radar with a flagged point
  M06: () => (
    <Frame id="M06" from="#3a0d1c" to="#a02a45" glow="#ff9db3">
      <circle cx="132" cy="140" r="60" {...ln} /><circle cx="132" cy="140" r="38" {...sf} /><circle cx="132" cy="140" r="16" {...sf} />
      <path d="M132 140L176 104" {...gold} /><circle cx="168" cy="112" r="7" fill="#e3c37e" />
      <path d="M62 140h140M132 70v140" {...sf} />
      <path d="M88 232h88M104 246h56" {...soft} />
    </Frame>
  ),
  // Training: a mortar-board over an open book
  M11: () => (
    <Frame id="M11" from="#0b3b32" to="#1f8f78" glow="#8ff0d3">
      <path d="M132 76l78 34-78 34-78-34z" fill="rgba(255,255,255,.1)" {...ln} /><path d="M86 130v34c0 14 20 26 46 26s46-12 46-26v-34" {...ln} />
      <path d="M210 110v44" {...gold} /><circle cx="210" cy="158" r="5" fill="#e3c37e" />
      <path d="M70 226h124M70 240h86" {...soft} />
    </Frame>
  ),
  // My queue: a stack of cards with a tick
  QUEUE: () => (
    <Frame id="QUEUE" from="#2a1b52" to="#5f46b4" glow="#b9a5ff">
      <rect x="66" y="64" width="130" height="38" rx="9" fill="rgba(255,255,255,.1)" {...ln} /><rect x="66" y="112" width="130" height="38" rx="9" fill="rgba(255,255,255,.1)" {...ln} /><rect x="66" y="160" width="130" height="38" rx="9" fill="rgba(255,255,255,.1)" {...ln} />
      <path d="M82 83h52M82 131h38M82 179h60" {...sf} strokeWidth={3} />
      <circle cx="176" cy="83" r="9" fill="#e3c37e" /><path d="M171 83l4 4 7-8" fill="none" stroke="#3b2a08" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M66 224h130" {...gold} />
    </Frame>
  ),
  // Master tiles
  ORG: () => (
    <Frame id="ORG" from="#14233b" to="#35507d" glow="#8db4f2">
      <path d="M62 228V96l50-24v156M112 228V120l80 20v88" fill="rgba(255,255,255,.07)" {...ln} /><path d="M78 116h18M78 138h18M78 160h18M78 182h18M130 156h18M130 178h18M158 162h18M158 184h18" {...sf} strokeWidth={3} />
      <path d="M50 228h160" {...gold} />
    </Frame>
  ),
  CFG: () => (
    <Frame id="CFG" from="#1d2431" to="#566178" glow="#c0cae0">
      <circle cx="132" cy="140" r="52" {...line} /><path d="M132 112v30l22 14" {...gold} /><path d="M132 78v12M132 190v12M70 140h12M182 140h12" {...soft} strokeWidth={2.4} />
    </Frame>
  ),
  GLB: () => (
    <Frame id="GLB" from="#4a2a08" to="#a8741f" glow="#ffd88a">
      <circle cx="132" cy="142" r="64" {...line} /><ellipse cx="132" cy="142" rx="28" ry="64" {...soft} /><path d="M68 142h128M80 108h104M80 176h104" {...soft} />
      <path d="M170 98l10 8 12-4M104 160l8 10 14-2" {...gold} />
    </Frame>
  ),
  // Not built yet
  DEV: () => (
    <Frame id="DEV" from="#1a2332" to="#38465e" glow="#7f93b5">
      <rect x="80" y="130" width="104" height="80" rx="12" fill="rgba(255,255,255,.07)" {...ln} /><path d="M104 130v-16a28 28 0 0 1 56 0v16" {...ln} /><circle cx="132" cy="170" r="8" fill="#e3c37e" /><path d="M132 178v14" {...gl} />
    </Frame>
  ),
};

export const ARTS_BY_MODULE: Record<string, string> = {
  M01: 'M01', M06: 'M06', M11: 'M11', QUEUE: 'QUEUE', M02: 'M02', M03: 'M03', M04: 'M04', M15: 'M15', M07: 'M07', M16: 'M16', M09: 'M09', M10: 'M10', M13: 'M13',
  'master-orgs': 'ORG', 'master-lists': 'GLB', 'master-country': 'GLB', 'master-audit': 'CFG',
};
export function ModuleArt({ id }: { id: string }) {
  return <>{(ARTS[ARTS_BY_MODULE[id] ?? 'DEV'] ?? ARTS.DEV)()}</>;
}
