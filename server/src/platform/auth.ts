import crypto from 'node:crypto';
import { Router } from 'express';
import type { NextFunction, Request, Response } from 'express';
import { all, newId, now, one, run, tx } from './db.ts';
import type { Db } from './db.ts';
import { audit } from './audit.ts';
import { HttpError, bad, currentUser, forbidden, str } from './http.ts';
import type { AuthUser, Deps } from './http.ts';

export const MASTER_ROLE = 'PLATFORM_MASTER_CONFIGURER';
export const FIRM_ROLES = ['FIRM_ADMIN', 'CDD_MAKER', 'CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER', 'READ_ONLY_AUDITOR'] as const;

const COOKIE = 'aml_session';
const SESSION_HOURS = 8;
const IDLE_MINUTES = 60;
const SCRYPT_N = 16384;

// ---- passwords -----------------------------------------------------------------------------

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64, { N: SCRYPT_N, r: 8, p: 1 });
  return `scrypt$${SCRYPT_N}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, n, salt, hash] = stored.split('$');
  if (scheme !== 'scrypt') return false;
  const expected = Buffer.from(hash, 'base64');
  const actual = crypto.scryptSync(password, Buffer.from(salt, 'base64'), expected.length, { N: Number(n), r: 8, p: 1 });
  return crypto.timingSafeEqual(actual, expected);
}

export function passwordPolicyError(password: unknown): string | null {
  if (typeof password !== 'string') return 'Password is required';
  if (password.length < 12) return 'Password must be at least 12 characters';
  if (password.length > 200) return 'Password is too long';
  return null;
}

export const generatePassword = (): string => crypto.randomBytes(15).toString('base64url');

// ---- users ---------------------------------------------------------------------------------

export function loadUser(db: Db, id: string): AuthUser | null {
  const u = one(db, 'SELECT * FROM users WHERE id = ?', id);
  if (!u) return null;
  return {
    id: u.id, orgId: u.org_id, email: u.email, displayName: u.display_name,
    roles: all(db, 'SELECT role FROM user_roles WHERE user_id = ? ORDER BY role', id).map((r) => r.role),
    mustChangePassword: !!u.must_change_password,
  };
}

export interface NewUser {
  orgId: string | null;
  email: string;
  displayName: string;
  roles: string[];
  password: string;
  mustChangePassword: boolean;
}

/** Inserts a user. Caller validates roles and runs this inside a transaction. */
export function insertUser(db: Db, u: NewUser): string {
  if (one(db, 'SELECT 1 AS x FROM users WHERE email = ?', u.email)) {
    throw new HttpError(409, 'EMAIL_IN_USE', 'A user with this e-mail already exists');
  }
  const id = newId();
  run(
    db,
    'INSERT INTO users (id, org_id, email, display_name, password_hash, must_change_password, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    id, u.orgId, u.email, u.displayName, hashPassword(u.password), u.mustChangePassword ? 1 : 0, now(),
  );
  for (const role of new Set(u.roles)) run(db, 'INSERT INTO user_roles (user_id, role) VALUES (?, ?)', id, role);
  return id;
}

export function validEmail(v: unknown): string {
  const email = str(v, 'email', { min: 5, max: 254 }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad('email is not valid');
  return email;
}

// ---- sessions ------------------------------------------------------------------------------

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

function readCookie(req: Request): string | null {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === COOKIE) return v.join('=');
  }
  return null;
}

function setCookie(res: Response, token: string, secure: boolean, maxAgeSeconds: number): void {
  res.setHeader(
    'Set-Cookie',
    `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}${secure ? '; Secure' : ''}`,
  );
}

/** A person who holds both the maker and the checker role works in one of them at a time (the other is switched off for the session). */
export const PROFILE_ROLES = ['CDD_MAKER', 'CDD_CHECKER'];
export const profilesOf = (roles: string[]) => PROFILE_ROLES.filter((r) => roles.includes(r));
export function applyProfile(user: AuthUser, active: string | null): AuthUser {
  const profiles = profilesOf(user.roles);
  if (profiles.length < 2) return user;
  const chosen = active && profiles.includes(active) ? active : profiles[0];
  return { ...user, roles: user.roles.filter((r) => !PROFILE_ROLES.includes(r) || r === chosen) };
}

function userDto(db: Db, u: AuthUser, allRoles: string[] = u.roles) {
  const org = u.orgId ? one(db, 'SELECT name, jurisdiction FROM organizations WHERE id = ?', u.orgId) : null;
  const profiles = profilesOf(allRoles);
  return { ...u, allRoles, profiles: profiles.length > 1 ? profiles : [], activeProfile: profiles.length > 1 ? profiles.find((p) => u.roles.includes(p)) ?? null : null,
    orgName: org?.name ?? null, firmCountry: org ? 'AE' : null, firmCurrency: org ? 'AED' : null, isMaster: u.roles.includes(MASTER_ROLE) };
}

// Simple in-memory brute-force throttle (per e-mail). Resets on restart; adequate for a single server.
const failures = new Map<string, { count: number; lockedUntil: number }>();
const DUMMY_HASH = hashPassword(crypto.randomBytes(8).toString('hex'));

export function publicAuthRoutes(deps: Deps): Router {
  const { db } = deps;
  const r = Router();

  r.post('/auth/login', (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase().slice(0, 254) : '';
    const password = typeof req.body?.password === 'string' ? req.body.password.slice(0, 200) : '';
    const f = failures.get(email);
    if (f && f.lockedUntil > Date.now()) {
      throw new HttpError(429, 'TOO_MANY_ATTEMPTS', 'Too many failed sign-in attempts. Try again in a few minutes.');
    }
    const row = one(db, 'SELECT * FROM users WHERE email = ?', email);
    const passwordOk = verifyPassword(password, row?.password_hash ?? DUMMY_HASH);
    const org = row?.org_id ? one(db, 'SELECT status FROM organizations WHERE id = ?', row.org_id) : null;
    const allowed = !!row && passwordOk && row.status === 'ACTIVE' && (!row.org_id || org?.status === 'ACTIVE');
    if (!allowed) {
      const count = (f?.count ?? 0) + 1;
      failures.set(email, { count, lockedUntil: count >= 5 ? Date.now() + 10 * 60_000 : 0 });
      if (row) {
        audit(db, { orgId: row.org_id, actor: null, category: 'AUTH', action: 'LOGIN_FAILED', objectType: 'USER', objectId: row.id });
      }
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'E-mail or password is incorrect');
    }
    failures.delete(email);
    const token = crypto.randomBytes(32).toString('base64url');
    const csrf = crypto.randomBytes(24).toString('base64url');
    const t = now();
    const user = loadUser(db, row.id)!;
    tx(db, () => {
      run(db, 'DELETE FROM sessions WHERE expires_at < ?', t);
      run(
        db,
        'INSERT INTO sessions (id, user_id, csrf_token, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
        sha256(token), row.id, csrf, t, t, new Date(Date.now() + SESSION_HOURS * 3600_000).toISOString(),
      );
      audit(db, { orgId: row.org_id, actor: user, category: 'AUTH', action: 'LOGIN_SUCCESS', objectType: 'USER', objectId: row.id });
    });
    setCookie(res, token, deps.cookieSecure, SESSION_HOURS * 3600);
    res.json({ user: userDto(db, applyProfile(user, null), user.roles), csrfToken: csrf });
  });

  return r;
}

/** Every route mounted after this middleware requires a valid session; state-changing calls also need the CSRF token. */
export function authenticate(deps: Deps) {
  const { db } = deps;
  return (req: Request, res: Response, next: NextFunction) => {
    const token = readCookie(req);
    const s = token ? one(db, 'SELECT * FROM sessions WHERE id = ?', sha256(token)) : null;
    const unauth = new HttpError(401, 'UNAUTHENTICATED', 'Please sign in');
    if (!s) throw unauth;
    const t = Date.now();
    if (Date.parse(s.expires_at) < t || Date.parse(s.last_seen_at) + IDLE_MINUTES * 60_000 < t) {
      run(db, 'DELETE FROM sessions WHERE id = ?', s.id);
      throw unauth;
    }
    const u = one(db, 'SELECT status, org_id FROM users WHERE id = ?', s.user_id);
    const org = u?.org_id ? one(db, 'SELECT status FROM organizations WHERE id = ?', u.org_id) : null;
    if (!u || u.status !== 'ACTIVE' || (u.org_id && org?.status !== 'ACTIVE')) {
      run(db, 'DELETE FROM sessions WHERE id = ?', s.id);
      throw unauth;
    }
    if (!['GET', 'HEAD'].includes(req.method)) {
      const sent = req.headers['x-csrf-token'];
      if (typeof sent !== 'string' || sent.length !== s.csrf_token.length ||
          !crypto.timingSafeEqual(Buffer.from(sent), Buffer.from(s.csrf_token))) {
        throw forbidden('Missing or invalid CSRF token', 'CSRF');
      }
    }
    run(db, 'UPDATE sessions SET last_seen_at = ? WHERE id = ?', now(), s.id);
    const full = loadUser(db, s.user_id)!;
    const user = applyProfile(full, s.active_role ?? null);
    res.locals.user = user;
    res.locals.allRoles = full.roles;
    res.locals.session = s;
    if (user.mustChangePassword && !req.path.startsWith('/auth/')) {
      throw forbidden('You must change your temporary password first', 'PASSWORD_CHANGE_REQUIRED');
    }
    next();
  };
}

export function sessionAuthRoutes(deps: Deps): Router {
  const { db } = deps;
  const r = Router();

  r.get('/auth/me', (_req, res) => {
    res.json({ user: userDto(db, currentUser(res), res.locals.allRoles), csrfToken: res.locals.session.csrf_token });
  });

  // Switch between the maker and checker profiles for this session, when the firm admin has granted both.
  r.post('/auth/switch-profile', (req, res) => {
    const user = currentUser(res);
    const profiles = profilesOf(res.locals.allRoles as string[]);
    const role = typeof req.body?.role === 'string' ? req.body.role : '';
    if (profiles.length < 2 || !profiles.includes(role)) throw bad('You do not have access to that profile');
    run(db, 'UPDATE sessions SET active_role = ? WHERE id = ?', role, res.locals.session.id);
    audit(db, { orgId: user.orgId, actor: user, category: 'AUTH', action: 'PROFILE_SWITCHED', objectType: 'USER', objectId: user.id, details: { to: role } });
    const next = applyProfile(loadUser(db, user.id)!, role);
    res.json({ user: userDto(db, next, res.locals.allRoles) });
  });

  r.post('/auth/logout', (_req, res) => {
    run(db, 'DELETE FROM sessions WHERE id = ?', res.locals.session.id);
    setCookie(res, '', deps.cookieSecure, 0);
    res.status(204).end();
  });

  r.post('/auth/change-password', (req, res) => {
    const user = currentUser(res);
    const row = one(db, 'SELECT password_hash FROM users WHERE id = ?', user.id);
    if (typeof req.body?.currentPassword !== 'string' || !verifyPassword(req.body.currentPassword, row.password_hash)) {
      throw bad('Current password is incorrect');
    }
    const err = passwordPolicyError(req.body?.newPassword);
    if (err) throw bad(err);
    if (req.body.newPassword === req.body.currentPassword) throw bad('New password must be different');
    tx(db, () => {
      run(db, 'UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?', hashPassword(req.body.newPassword), user.id);
      run(db, 'DELETE FROM sessions WHERE user_id = ? AND id <> ?', user.id, res.locals.session.id);
      audit(db, { orgId: user.orgId, actor: user, category: 'AUTH', action: 'PASSWORD_CHANGED', objectType: 'USER', objectId: user.id });
    });
    res.status(204).end();
  });

  return r;
}

export function requireRole(...roles: string[]) {
  return (_req: Request, res: Response, next: NextFunction) => {
    if (!currentUser(res).roles.some((x) => roles.includes(x))) throw forbidden();
    next();
  };
}
