import crypto from 'node:crypto';
import { all, newId, now, one, run, tx } from '../../platform/db.ts';
import type { Db } from '../../platform/db.ts';
import { audit } from '../../platform/audit.ts';
import type { AuthUser } from '../../platform/http.ts';
import type { DocumentStore } from '../m01-cdd/documents.ts';
import { listCddEvidenceV1, readCddEvidenceContentV1 } from '../m01-cdd/contracts.ts';
import type { ArchiveStore } from './archive-store.ts';

/**
 * Retention classes (specification M10, "illustrative"). `hasSource: false` means nothing in the
 * implemented modules produces that kind of record yet, so nothing is archived in it.
 */
export const RETENTION_CLASSES = [
  { id: 'CDD_RECORD', label: 'CDD forms and approved CDD exports', hasSource: false },
  { id: 'RISK_ASSESSMENT', label: 'Risk assessment PDFs', hasSource: false },
  { id: 'EMIRATES_ID', label: 'Emirates ID evidence', hasSource: true },
  { id: 'PASSPORT', label: 'Passport evidence', hasSource: true },
  { id: 'FINANCIAL', label: 'Statements, financial documents, source of funds / wealth', hasSource: true },
  { id: 'TRADE_LICENCE', label: 'Trade licences', hasSource: true },
  { id: 'OTHER', label: 'Other documents', hasSource: true },
] as const;
/** The kind of document decides its retention class. */
const CLASS_BY_DOC_TYPE: Record<string, string> = {
  passport: 'PASSPORT', emirates_id: 'EMIRATES_ID', national_id: 'EMIRATES_ID', trade_license: 'TRADE_LICENCE',
  bank_statement: 'FINANCIAL', investment_portfolio: 'FINANCIAL', shares_holding: 'FINANCIAL', company_financials: 'FINANCIAL', other_financial: 'FINANCIAL',
};
export const CLASS_IDS = RETENTION_CLASSES.map((c) => c.id);
export const START_EVENTS = ['CDD_APPROVAL', 'DOCUMENT_UPLOAD'] as const;
/** Owner decision: editable default, NOT a verified legal rule. */
export const DEFAULT_RETENTION_YEARS = 100;
/** Approved and rejected onboarding records are archived indefinitely; 100 years is the longest period the archive supports. */
export const INDEFINITE_YEARS = 100;

export interface ArchiveCtx { db: Db; store: DocumentStore; archive: ArchiveStore }

export function ensurePolicies(db: Db, orgId: string): void {
  for (const c of RETENTION_CLASSES) {
    run(db, `INSERT OR IGNORE INTO m10_retention_policies (org_id, class_id, retention_years, start_event, legally_reviewed, updated_by, updated_at)
             VALUES (?, ?, ?, 'CDD_APPROVAL', 0, NULL, ?)`, orgId, c.id, DEFAULT_RETENTION_YEARS, now());
  }
}

export function policiesFor(db: Db, orgId: string) {
  ensurePolicies(db, orgId);
  const rows = new Map(all(db, 'SELECT * FROM m10_retention_policies WHERE org_id = ?', orgId).map((p) => [p.class_id, p]));
  return RETENTION_CLASSES.map((c) => {
    const p = rows.get(c.id);
    return {
      classId: c.id, label: c.label, hasSource: c.hasSource, retentionYears: p.retention_years as number,
      startEvent: p.start_event as (typeof START_EVENTS)[number], legallyReviewed: !!p.legally_reviewed, updatedAt: p.updated_at as string,
    };
  });
}

export function categoryMap(db: Db, orgId: string): Record<string, string> {
  return Object.fromEntries(all(db, 'SELECT category_id, class_id FROM m10_category_map WHERE org_id = ?', orgId).map((m) => [m.category_id, m.class_id]));
}

export function addYears(iso: string, years: number): string {
  const d = new Date(iso);
  d.setUTCFullYear(d.getUTCFullYear() + years);
  return d.toISOString();
}

const sha256 = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');

export interface RunSummary {
  id: string | null; trigger: string; eligible: number; archived: number; alreadyArchived: number; failed: number;
  failures: { documentId: string; reason: string }[];
}

/**
 * Copies approved CDD evidence into the archive. Each file is read through M01's contract, checked against
 * the checksum M01 recorded, encrypted, written, read back and checked again before it is counted as archived.
 * The original stays where it is. Nothing is copied unless M10 is enabled and this function is called
 * (automatically on CDD approval, or by an explicit migration started by a Compliance Officer).
 */
export function runArchive(ctx: ArchiveCtx, orgId: string, opts: { revisionId?: string; trigger: 'AUTO_ON_APPROVAL' | 'AUTO_ON_REJECTION' | 'MANUAL_MIGRATION'; actor: AuthUser | null }): RunSummary {
  const { db, store, archive } = ctx;
  const startedAt = now();
  const evidence = listCddEvidenceV1(db, orgId, { revisionId: opts.revisionId });
  const policies = new Map(policiesFor(db, orgId).map((p) => [p.classId, p]));
  const map = categoryMap(db, orgId);
  const failures: RunSummary['failures'] = [];
  const stored: any[] = [];
  let alreadyArchived = 0;

  for (const ev of evidence) {
    if (one(db, "SELECT 1 AS x FROM m10_archive_items WHERE org_id = ? AND source_module = 'M01' AND source_document_id = ?", orgId, ev.documentId)) {
      alreadyArchived++;
      continue;
    }
    try {
      const content = readCddEvidenceContentV1(db, store, orgId, ev.documentId);
      if (!content) { failures.push({ documentId: ev.documentId, reason: 'SOURCE_MISSING' }); continue; }
      if (sha256(content) !== ev.sha256) { failures.push({ documentId: ev.documentId, reason: 'SOURCE_CHECKSUM_MISMATCH' }); continue; }
      const classId = CLASS_BY_DOC_TYPE[ev.docType ?? ''] ?? map[ev.categoryId] ?? 'OTHER';
      const policy = policies.get(classId as any)!;
      const id = newId();
      const obj = archive.put(orgId, classId, new Date(), content, id);
      if (sha256(archive.get(obj, id)) !== ev.sha256) { failures.push({ documentId: ev.documentId, reason: 'ARCHIVE_VERIFY_FAILED' }); continue; }
      const startAt = policy.startEvent === 'DOCUMENT_UPLOAD' ? ev.uploadedAt : ev.approvedAt;
      stored.push({ id, ev, classId, obj, policy, startAt });
    } catch {
      failures.push({ documentId: ev.documentId, reason: 'STORE_ERROR' });
    }
  }

  const summary: RunSummary = {
    id: null, trigger: opts.trigger, eligible: evidence.length, archived: stored.length, alreadyArchived, failed: failures.length, failures,
  };
  // An approval with nothing new to archive leaves no run behind.
  if (opts.trigger !== 'MANUAL_MIGRATION' && stored.length === 0 && failures.length === 0) return summary;

  const runId = newId();
  tx(db, () => {
    run(db, `INSERT INTO m10_archive_runs (id, org_id, trigger_type, started_by, started_at, finished_at, eligible, archived, already_archived, failed, failures)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      runId, orgId, opts.trigger, opts.actor?.id ?? null, startedAt, now(), evidence.length, stored.length, alreadyArchived, failures.length, JSON.stringify(failures));
    for (const s of stored) {
      run(db, `INSERT INTO m10_archive_items (id, org_id, source_module, source_document_id, customer_id, customer_number, revision_id, category_id, class_id,
                 file_name, mime_type, size_bytes, sha256, storage_mode, storage_key, enc_iv, enc_tag, run_id, archived_at,
                 retention_start_event, retention_start_at, retention_years, retain_until)
               VALUES (?, ?, 'M01', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        s.id, orgId, s.ev.documentId, s.ev.customerId, s.ev.customerNumber, s.ev.revisionId, s.ev.categoryId, s.classId,
        s.ev.fileName, s.ev.mimeType, s.ev.sizeBytes, s.ev.sha256, archive.mode, s.obj.key, s.obj.iv, s.obj.tag, runId, now(),
        s.policy.startEvent, s.startAt, s.policy.retentionYears, addYears(s.startAt, s.policy.retentionYears));
      audit(db, { orgId, actor: opts.actor, category: 'CDD', action: 'ARCHIVE_ITEM_STORED', objectType: 'ARCHIVE_ITEM', objectId: s.id,
        details: { documentId: s.ev.documentId, classId: s.classId, runId, checksumVerified: true } });
    }
    audit(db, { orgId, actor: opts.actor, category: 'CDD', action: 'ARCHIVE_RUN_COMPLETED', objectType: 'ARCHIVE_RUN', objectId: runId,
      details: { trigger: opts.trigger, eligible: evidence.length, archived: stored.length, alreadyArchived, failed: failures.length } });
  });
  return { ...summary, id: runId };
}

export function itemStatus(db: Db, item: any): 'ON_LEGAL_HOLD' | 'RETENTION_PERIOD_ENDED' | 'RETAINED' {
  if (one(db, 'SELECT 1 AS x FROM m10_legal_holds WHERE org_id = ? AND customer_id = ? AND released_at IS NULL', item.org_id, item.customer_id)) return 'ON_LEGAL_HOLD';
  return item.retain_until <= now() ? 'RETENTION_PERIOD_ENDED' : 'RETAINED';
}

/** Decrypts one archived file and confirms it still matches the checksum recorded when it was archived. */
export function readItem(archive: ArchiveStore, item: any): Buffer | null {
  try {
    const content = archive.get({ key: item.storage_key, iv: item.enc_iv, tag: item.enc_tag }, item.id);
    return sha256(content) === item.sha256 ? content : null;
  } catch {
    return null;
  }
}

/** Contract `ArchiveItems.v1`: what the archive holds for one customer, for reports. Never exposes storage keys or file content. */
export function archivedItemsForCustomerV1(db: Db, orgId: string, customerId: string) {
  return all(db, 'SELECT * FROM m10_archive_items WHERE org_id = ? AND customer_id = ? ORDER BY archived_at', orgId, customerId).map((i) => ({
    fileName: i.file_name as string, classId: i.class_id as string, archivedAt: i.archived_at as string, retainUntil: i.retain_until as string,
    status: itemStatus(db, i), sha256: i.sha256 as string,
  }));
}
