import { all, one, run, tx } from './db.ts';
import type { Db } from './db.ts';
import { audit } from './audit.ts';
import { FIRM_ROLES, generatePassword, hashPassword, insertUser, validEmail } from './auth.ts';
import { bad, conflict, forbidden, notFound, oneOf, str } from './http.ts';
import type { AuthUser } from './http.ts';

/** Shared user administration used by both the Master Configurer and the delegated Firm Admin. */

export function listOrgUsers(db: Db, orgId: string) {
  return all(db, 'SELECT * FROM users WHERE org_id = ? ORDER BY display_name', orgId).map((u) => ({
    id: u.id, email: u.email, displayName: u.display_name, status: u.status,
    mustChangePassword: !!u.must_change_password, createdAt: u.created_at,
    roles: all(db, 'SELECT role FROM user_roles WHERE user_id = ? ORDER BY role', u.id).map((r) => r.role),
  }));
}

/** How many users the firm may have, and how many it has (active users only). maxUsers null = no limit. */
export function userAllowance(db: Db, orgId: string): { maxUsers: number | null; used: number } {
  return { maxUsers: (one(db, 'SELECT max_users FROM organizations WHERE id = ?', orgId)?.max_users ?? null) as number | null, used: one(db, "SELECT COUNT(*) AS n FROM users WHERE org_id = ? AND status = 'ACTIVE'", orgId).n as number };
}

function firmRoles(v: unknown): string[] {
  if (!Array.isArray(v) || v.length === 0) throw bad('Select at least one role');
  return [...new Set(v.map((x) => oneOf(x, FIRM_ROLES, 'role')))];
}

/** Creates a firm user with a server-generated temporary password, returned exactly once. */
export function createOrgUser(db: Db, actor: AuthUser, orgId: string, body: any) {
  const email = validEmail(body?.email);
  const displayName = str(body?.displayName, 'displayName', { max: 120 });
  const roles = firmRoles(body?.roles);
  const temporaryPassword = generatePassword();
  const id = tx(db, () => {
    const cap = one(db, 'SELECT max_users FROM organizations WHERE id = ?', orgId)?.max_users as number | null | undefined;
    if (cap != null) {
      const used = one(db, "SELECT COUNT(*) AS n FROM users WHERE org_id = ? AND status = 'ACTIVE'", orgId).n as number;
      if (used >= cap) throw conflict('USER_LIMIT_REACHED', `This organization is allowed ${cap} user${cap === 1 ? '' : 's'} and all are in use. Ask the vendor (Master Admin) to raise the limit.`);
    }
    const userId = insertUser(db, { orgId, email, displayName, roles, password: temporaryPassword, mustChangePassword: true });
    audit(db, { orgId, actor, category: 'CONFIG', action: 'USER_CREATED', objectType: 'USER', objectId: userId, details: { roles } });
    return userId;
  });
  return { id, temporaryPassword };
}

export function updateOrgUser(db: Db, actor: AuthUser, orgId: string, userId: string, body: any) {
  const u = one(db, 'SELECT * FROM users WHERE id = ? AND org_id = ?', userId, orgId);
  if (!u) throw notFound();
  if (userId === actor.id) throw forbidden('You cannot change your own roles or status');
  tx(db, () => {
    const details: Record<string, unknown> = {};
    if (body?.roles !== undefined) {
      const roles = firmRoles(body.roles);
      details.previousRoles = all(db, 'SELECT role FROM user_roles WHERE user_id = ? ORDER BY role', userId).map((r) => r.role);
      details.roles = roles;
      run(db, 'DELETE FROM user_roles WHERE user_id = ?', userId);
      for (const role of roles) run(db, 'INSERT INTO user_roles (user_id, role) VALUES (?, ?)', userId, role);
    }
    if (body?.status !== undefined) {
      const status = oneOf(body.status, ['ACTIVE', 'DISABLED'] as const, 'status');
      details.previousStatus = u.status;
      details.status = status;
      run(db, 'UPDATE users SET status = ? WHERE id = ?', status, userId);
      if (status === 'DISABLED') run(db, 'DELETE FROM sessions WHERE user_id = ?', userId);
    }
    if (body?.displayName !== undefined) {
      run(db, 'UPDATE users SET display_name = ? WHERE id = ?', str(body.displayName, 'displayName', { max: 120 }), userId);
      details.displayNameChanged = true;
    }
    audit(db, { orgId, actor, category: 'CONFIG', action: 'USER_UPDATED', objectType: 'USER', objectId: userId, details });
  });
}

export function resetOrgUserPassword(db: Db, actor: AuthUser, orgId: string, userId: string) {
  if (!one(db, 'SELECT 1 AS x FROM users WHERE id = ? AND org_id = ?', userId, orgId)) throw notFound();
  const temporaryPassword = generatePassword();
  tx(db, () => {
    run(db, 'UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?', hashPassword(temporaryPassword), userId);
    run(db, 'DELETE FROM sessions WHERE user_id = ?', userId);
    audit(db, { orgId, actor, category: 'CONFIG', action: 'USER_PASSWORD_RESET', objectType: 'USER', objectId: userId });
  });
  return { temporaryPassword };
}
