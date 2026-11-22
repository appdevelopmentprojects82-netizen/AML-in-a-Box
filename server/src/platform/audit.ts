import crypto from 'node:crypto';
import { all, newId, now, one, run } from './db.ts';
import type { Db } from './db.ts';
import type { AuthUser } from './http.ts';

export interface AuditInput {
  orgId: string | null;
  actor: Pick<AuthUser, 'id' | 'displayName'> | null;
  /** CONFIG = vendor-visible configuration; CDD = firm records and their archive (never shown to the vendor); AUTH = sign-in. */
  category: 'CONFIG' | 'CDD' | 'AUTH';
  action: string;
  objectType: string;
  objectId?: string | null;
  /** Never put CDD answers, ID numbers, file names, comments or credentials here. IDs and field keys only. */
  details?: Record<string, unknown>;
}

const GENESIS = '0'.repeat(64);

function digest(prevHash: string, e: Record<string, unknown>): string {
  return crypto.createHash('sha256').update(prevHash).update(JSON.stringify(e)).digest('hex');
}

/**
 * Appends one event to the hash-chained audit log. The timestamp is always the server clock (UTC).
 * Call inside the same transaction as the change it records.
 */
export function audit(db: Db, input: AuditInput): void {
  const prev = one(db, 'SELECT hash FROM audit_events ORDER BY seq DESC LIMIT 1')?.hash ?? GENESIS;
  const e = {
    id: newId(),
    at: now(),
    org_id: input.orgId,
    actor_id: input.actor?.id ?? null,
    actor_label: input.actor?.displayName ?? 'system',
    category: input.category,
    action: input.action,
    object_type: input.objectType,
    object_id: input.objectId ?? null,
    details: JSON.stringify(input.details ?? {}),
  };
  run(
    db,
    `INSERT INTO audit_events (id, at, org_id, actor_id, actor_label, category, action, object_type, object_id, details, prev_hash, hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    e.id, e.at, e.org_id, e.actor_id, e.actor_label, e.category, e.action, e.object_type, e.object_id, e.details,
    prev, digest(prev, e),
  );
}

/** Recomputes the chain. Returns the seq of the first broken event, or null if intact. */
export function verifyAuditChain(db: Db): number | null {
  let prev = GENESIS;
  for (const r of all(db, 'SELECT * FROM audit_events ORDER BY seq')) {
    const { seq, prev_hash, hash, ...e } = r;
    if (prev_hash !== prev || digest(prev, e) !== hash) return seq;
    prev = hash;
  }
  return null;
}

export function auditDto(r: any) {
  return {
    id: r.id, at: r.at, actor: r.actor_label, category: r.category, action: r.action,
    objectType: r.object_type, objectId: r.object_id, details: JSON.parse(r.details),
  };
}
