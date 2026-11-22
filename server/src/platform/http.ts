import type { Response } from 'express';
import type { Db } from './db.ts';
import type { DocumentStore } from '../modules/m01-cdd/documents.ts';
import type { EventBus } from './events.ts';
import type { ApprovalRouting } from './routing.ts';

export interface AuthUser {
  id: string;
  orgId: string | null;
  email: string;
  displayName: string;
  roles: string[];
  mustChangePassword: boolean;
}

export interface Deps {
  db: Db;
  store: DocumentStore;
  events: EventBus;
  routing: ApprovalRouting;
  cookieSecure: boolean;
}

export class HttpError extends Error {
  status: number;
  code: string;
  details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const bad = (message: string, details?: unknown) => new HttpError(400, 'VALIDATION_ERROR', message, details);
export const notFound = () => new HttpError(404, 'NOT_FOUND', 'Not found');
export const forbidden = (message = 'You are not permitted to do this', code = 'FORBIDDEN') =>
  new HttpError(403, code, message);
export const conflict = (code: string, message: string) => new HttpError(409, code, message);

export const currentUser = (res: Response): AuthUser => res.locals.user as AuthUser;

/** Tenant id always comes from the authenticated session, never from the request. */
export function tenantOf(res: Response): string {
  const u = currentUser(res);
  if (!u.orgId) throw forbidden('Firm users only');
  return u.orgId;
}

export function str(v: unknown, name: string, opts: { min?: number; max?: number } = {}): string {
  const min = opts.min ?? 1;
  const max = opts.max ?? 200;
  if (typeof v !== 'string') throw bad(`${name} must be text`);
  const s = v.trim();
  if (s.length < min || s.length > max) throw bad(`${name} must be ${min}-${max} characters`);
  return s;
}

export function oneOf<T extends string>(v: unknown, allowed: readonly T[], name: string): T {
  if (typeof v !== 'string' || !allowed.includes(v as T)) throw bad(`${name} must be one of: ${allowed.join(', ')}`);
  return v as T;
}

export function int(v: unknown, name: string, min: number, max: number): number {
  const n = typeof v === 'string' && v !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < min || n > max) throw bad(`${name} must be an integer ${min}-${max}`);
  return n;
}
