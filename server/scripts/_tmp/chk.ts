const base = 'http://127.0.0.1:4000/api/v1';
async function login(email: string) {
  const res = await fetch(base + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'password' }) });
  const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0]; const b: any = await res.json().catch(() => ({}));
  return { status: res.status, cookie, csrf: b.csrfToken, roles: b.user?.roles };
}
for (const e of ['maker1@test.com', 'checker1@test.com']) { const l = await login(e); console.log(e, l.status, l.roles); }
const m = await login('masteradmin@test.com');
const r = await fetch(base + '/master/country-risk', { headers: { cookie: m.cookie } });
const j: any = await r.json(); console.log('country risk', r.status, JSON.stringify({ ...j, history: undefined }).slice(0, 500));
console.log('history', JSON.stringify((j.history ?? j.log ?? []).slice(0, 2)).slice(0, 500));
const rr = await fetch(base + '/master/country-risk/refresh', { method: 'POST', headers: { cookie: m.cookie, 'x-csrf-token': m.csrf } });
const rj: any = await rr.json(); console.log('refresh', rr.status, rj.outcome, rj.message, rj.status?.source, rj.status?.entries, JSON.stringify(rj.status?.counts));
