import type { ReactNode } from 'react';

/** 24 px outline icons (1.6 px stroke, current colour) from the Kestrel UI kit, one per module. */
const P: Record<string, ReactNode> = {
  queue: <><path d="M4 6h10M4 12h10M4 18h7" /><path d="m16 17 2 2 4-4" /></>,
  alerts: <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="4.5" /><path d="m12 12 6-6" /></>,
  onboarding: <><circle cx="9" cy="8" r="4" /><path d="M2 21c0-4 3-6 7-6s7 2 7 6" /><path d="M19 8v6M16 11h6" /></>,
  reader: <><path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2" /><path d="M7 9h10M7 12h10M7 15h6" /></>,
  screening: <><circle cx="11" cy="11" r="7" /><path d="m21 21-5-5" /><path d="M8 11h6" /></>,
  database: <><ellipse cx="12" cy="5" rx="8" ry="3" /><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5" /><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" /></>,
  risk: <><path d="M4 18a8 8 0 1 1 16 0" /><path d="m12 18 4-6" /></>,
  watchlist: <><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>,
  goaml: <><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" /><path d="M14 3v6h6" /><path d="M12 17v-6M9 14l3-3 3 3" /></>,
  reports: <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />,
  policies: <><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z" /><path d="m9 12 2 2 4-4" /></>,
  training: <><path d="m2 9 10-5 10 5-10 5z" /><path d="M6 11v5c0 1.5 3 3 6 3s6-1.5 6-3v-5" /></>,
  home: <><path d="M3 11.5 12 4l9 7.5" /><path d="M5.5 10v9.5a.5.5 0 0 0 .5.5h4v-6h4v6h4a.5.5 0 0 0 .5-.5V10" /></>,
  users: <><circle cx="9" cy="8" r="4" /><path d="M2 21c0-4 3-6 7-6s7 2 7 6" /><path d="M17 4.5a4 4 0 0 1 0 7M19 15c2 .8 3 2.6 3 6" /></>,
};
export const ICON_FOR: Record<string, string> = {
  QUEUE: 'queue', M01: 'onboarding', M02: 'screening', M06: 'alerts', M04: 'watchlist', M03: 'risk', M15: 'database', M07: 'goaml', M16: 'reader', M09: 'policies', M11: 'training', M13: 'reports',
  'master-orgs': 'database', 'master-lists': 'screening', 'master-country': 'risk', 'master-audit': 'reports', 'firm-users': 'users', 'firm-audit': 'reports', 'firm-holidays': 'policies',
};
export function Icon({ name, size = 26 }: { name: string; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{P[name] ?? P.database}</svg>;
}
export const Arrow = ({ size = 16 }: { size?: number }) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>;
export const Sparkle = () => <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2l2.2 7.8L22 12l-7.8 2.2L12 22l-2.2-7.8L2 12l7.8-2.2z" /></svg>;
export const Bell = () => <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2a6 6 0 0 0-6 6c0 6.5-3 8.5-3 8.5h18S18 14.5 18 8a6 6 0 0 0-6-6z" /><path d="M10 20a2 2 0 0 0 4 0z" /></svg>;
/** The Kestrel Intelligence logo (3D "relief" version, for light backgrounds). `mark` is the bird alone; the others include the name. */
export const Mark = ({ height = 46, layout = 'horizontal' }: { height?: number; layout?: 'horizontal' | 'stacked' | 'mark' }) => (
  <img src={`/brand/kestrel-${layout === 'mark' ? 'mark' : `logo-${layout}`}.png`} alt="Kestrel Intelligence" height={height} style={{ height, width: 'auto', display: 'block' }} />
);
