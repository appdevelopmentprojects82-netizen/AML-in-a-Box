import { all, newId, now, one, run } from './db.ts';
import type { Db } from './db.ts';
import type { AuthUser } from './http.ts';

/**
 * Approval-routing port. A module (today only M03, the risk module) may decide which approval levels a submitted CDD
 * revision needs, and may later object if that decision no longer holds. M01 calls this port and knows nothing about
 * the module behind it; with no provider, or a provider that returns null, the firm's standard route applies.
 */
export type Steps = { roles: string[] }[];
export interface RouteRequest { db: Db; orgId: string; customerId: string; revisionId: string; actor: AuthUser }
export interface RouteDecision { steps: Steps; reason: string }
export interface RoutingProvider {
  /** Called inside the submit transaction. Return null to use the standard route. */
  resolve(r: RouteRequest): RouteDecision | null;
  /** Called before an approval. Return a message to refuse it (the case was routed on facts that have since changed), or null. */
  verify(r: RouteRequest & { routeId: string | null }): string | null;
}

export class ApprovalRouting {
  private provider: RoutingProvider | null = null;
  register(p: RoutingProvider): void { this.provider = p; }
  resolve(r: RouteRequest): RouteDecision | null { return this.provider?.resolve(r) ?? null; }
  verify(r: RouteRequest & { routeId: string | null }): string | null { return this.provider?.verify(r) ?? null; }
}

/** Finds or creates the snapshot route row for these steps (purpose RISK). Call inside a transaction. */
export function ensureRiskRoute(db: Db, orgId: string, steps: Steps, actorId: string): { id: string; version: number; steps: Steps } {
  const json = JSON.stringify(steps);
  const found = all(db, "SELECT * FROM approval_routes WHERE org_id = ? AND purpose = 'RISK'", orgId).find((r) => r.steps === json);
  if (found) return { id: found.id, version: found.version, steps };
  const id = newId();
  const version = (one(db, 'SELECT MAX(version) AS v FROM approval_routes WHERE org_id = ?', orgId).v ?? 0) + 1;
  run(db, "INSERT INTO approval_routes (id, org_id, version, steps, created_by, created_at, purpose) VALUES (?, ?, ?, ?, ?, ?, 'RISK')", id, orgId, version, json, actorId, now());
  return { id, version, steps };
}

export const stepsText = (steps: Steps, name: (role: string) => string): string =>
  steps.map((s, i) => `level ${i + 1}: ${s.roles.map(name).join(' or ')}`).join(', then ');
