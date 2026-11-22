import { all, one } from '../../platform/db.ts';
import type { Db } from '../../platform/db.ts';

export interface TrailEntry {
  at: string;
  action: string;
  actor: string;
  revisionNo: number | null;
  comment: string;
}

/**
 * The case audit trail shown to users: workflow steps in plain words, each with the comment made at that step.
 * Built from the business records (case, revisions, submissions, decisions), which are themselves immutable.
 */
export function caseTrail(db: Db, c: any): TrailEntry[] {
  const name = (id: string) => one(db, 'SELECT display_name FROM users WHERE id = ?', id)?.display_name ?? 'unknown';
  const out: TrailEntry[] = [{ at: c.created_at, action: 'Case Created', actor: name(c.created_by), revisionNo: 1, comment: '' }];

  const revisions = all(db, `SELECT r.*, s.comment AS submit_comment, s.actor_id AS submit_actor
                             FROM cdd_revisions r LEFT JOIN cdd_submissions s ON s.revision_id = r.id
                             WHERE r.customer_id = ? ORDER BY r.revision_no`, c.id);
  revisions.forEach((r, i) => {
    const prev = revisions[i - 1];
    if (prev?.state === 'APPROVED') {
      out.push({ at: r.created_at, action: 'Amendment Started by Maker', actor: name(r.maker_id), revisionNo: r.revision_no, comment: '' });
    }
    if (r.submitted_at) {
      out.push({
        at: r.submitted_at, action: prev ? 'Resubmitted for Approval by Maker' : 'Submitted for Approval by Maker',
        actor: name(r.submit_actor ?? r.maker_id), revisionNo: r.revision_no, comment: r.submit_comment ?? '',
      });
    }
  });

  for (const d of all(db, `SELECT d.*, r.revision_no, r.route_id FROM cdd_decisions d JOIN cdd_revisions r ON r.id = d.revision_id
                           WHERE d.customer_id = ? ORDER BY d.decided_at`, c.id)) {
    const levels = d.route_id ? JSON.parse(one(db, 'SELECT steps FROM approval_routes WHERE id = ?', d.route_id).steps).length : 1;
    const action = d.decision === 'RETURN' ? 'Returned by Approver'
      : d.decision === 'REJECT' ? 'Rejected by Approver'
      : d.level < levels ? `Approved by Checker (level ${d.level} of ${levels})` : 'Approved by Checker';
    out.push({ at: d.decided_at, action, actor: name(d.actor_id), revisionNo: d.revision_no, comment: d.comment ?? '' });
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}
