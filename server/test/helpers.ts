import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { MASTER_ROLE, generatePassword, insertUser } from '../src/platform/auth.ts';
import { tx } from '../src/platform/db.ts';

export const PDF = Buffer.from('%PDF-1.4\n% synthetic test document, no real data\n');

export class Client {
  base: string;
  cookie = '';
  csrf = '';
  constructor(base: string) { this.base = base; }

  async req(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const isForm = body instanceof FormData;
    const res = await fetch(this.base + url, {
      method,
      headers: {
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...(method !== 'GET' && this.csrf ? { 'x-csrf-token': this.csrf } : {}),
        ...(body !== undefined && !isForm ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) this.cookie = setCookie.split(';')[0];
    const type = res.headers.get('content-type') ?? '';
    const data: any = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
    return { status: res.status, body: data, headers: res.headers };
  }
  get(url: string) { return this.req('GET', url); }
  post(url: string, body: unknown = {}) { return this.req('POST', url, body); }

  async login(email: string, password: string) {
    const r = await this.req('POST', '/auth/login', { email, password });
    if (r.status === 200) this.csrf = r.body.csrfToken;
    return r;
  }

  upload(url: string, fields: Record<string, string>, fileName: string, content: Buffer) {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    form.set('file', new Blob([new Uint8Array(content)]), fileName);
    return this.req('POST', url, form);
  }

  /** Several files in one request, the way the upload form sends them. */
  uploadMany(url: string, fields: Record<string, string>, files: { name: string; content: Buffer }[]) {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    for (const f of files) form.append('files', new Blob([new Uint8Array(f.content)]), f.name);
    return this.req('POST', url, form);
  }
}

export async function startApp(dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aml-test-'))) {
  const ctx = createApp({ dataDir });
  const server: Server = ctx.app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  return {
    ...ctx, dataDir, base,
    client: () => new Client(base),
    stop: async () => { server.close(); server.closeAllConnections(); await once(server, 'close'); ctx.close(); },
  };
}

/** Creates the vendor master directly (as the bootstrap script does) with a random password. */
export function bootstrapMaster(db: Parameters<typeof tx>[0]) {
  const password = generatePassword();
  const email = 'master@vendor.test';
  tx(db, () => insertUser(db, { orgId: null, email, displayName: 'Test Master', roles: [MASTER_ROLE], password, mustChangePassword: false }));
  return { email, password };
}

/** Master creates a firm user through the API; the user signs in and replaces the temporary password. */
export async function onboardUser(app: Awaited<ReturnType<typeof startApp>>, master: Client, orgId: string, email: string, roles: string[]) {
  const created = await master.post(`/master/organizations/${orgId}/users`, { email, displayName: `${email.split('@')[0]} (test)`, roles });
  if (created.status !== 201) throw new Error(`user create failed: ${JSON.stringify(created.body)}`);
  const c = app.client();
  await c.login(email, created.body.temporaryPassword);
  const password = generatePassword();
  const changed = await c.post('/auth/change-password', { currentPassword: created.body.temporaryPassword, newPassword: password });
  if (changed.status !== 204) throw new Error(`password change failed: ${JSON.stringify(changed.body)}`);
  return { client: c, email, password, temporaryPassword: created.body.temporaryPassword as string, id: created.body.id as string };
}

export const TEST_TEMPLATE = {
  sections: [
    { id: 'identity', title: 'Identity', repeatable: false, fields: [
      { id: 'full_name', label: 'Full name', type: 'text', required: true, showInList: true },
      { id: 'date_of_birth', label: 'Date of birth', type: 'date', required: true },
      { id: 'nationality', label: 'Nationality', type: 'country', required: false },
      { id: 'email', label: 'E-mail', type: 'email', required: false },
      { id: 'income', label: 'Income', type: 'number', required: false, min: 0 },
    ] },
    { id: 'parties', title: 'Related parties', repeatable: true, minItems: 0, maxItems: 3, fields: [
      { id: 'name', label: 'Name', type: 'text', required: true },
      { id: 'role', label: 'Role', type: 'select', required: true, options: [{ value: 'ubo', label: 'UBO' }, { value: 'director', label: 'Director' }] },
    ] },
  ],
  documentCategories: [
    { id: 'identity_document', label: 'Identity document', required: true },
    { id: 'other', label: 'Other', required: false },
  ],
};
