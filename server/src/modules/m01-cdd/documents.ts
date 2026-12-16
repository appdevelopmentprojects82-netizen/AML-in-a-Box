import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * Document storage adapter. M01 depends only on this interface; M10 (cloud archive) would be a
 * second implementation, enabled explicitly. Nothing is ever copied anywhere else.
 */
export interface DocumentStore {
  readonly mode: string;
  /** Plain-language description shown to users so they know exactly where files are kept. */
  describe(): string;
  put(orgId: string, content: Buffer): string;
  isAvailable(key: string, sizeBytes: number): boolean;
  read(key: string): fs.ReadStream;
  /** Whole file in memory (files are capped at MAX_UPLOAD_BYTES). */
  readAll(key: string): Buffer;
  remove(key: string): void;
}

const KEY_RE = /^[0-9a-f-]{36}\/[0-9a-f-]{36}$/;

/** Storage mode C (owner-approved): a folder on the machine that runs the application. */
export class LocalFolderStore implements DocumentStore {
  readonly mode = 'LOCAL_APP_FOLDER';
  root: string;
  constructor(root: string) {
    this.root = path.resolve(root);
    fs.mkdirSync(this.root, { recursive: true });
  }
  describe(): string {
    return `Folder on the machine running this application: ${this.root}. Files are not sent to any cloud service.`;
  }
  private file(key: string): string {
    if (!KEY_RE.test(key)) throw new Error('invalid storage key');
    return path.join(this.root, ...key.split('/'));
  }
  put(orgId: string, content: Buffer): string {
    // Keys are random ids only: no customer names, ID numbers or original file names on disk.
    const key = `${orgId}/${crypto.randomUUID()}`;
    fs.mkdirSync(path.join(this.root, orgId), { recursive: true });
    fs.writeFileSync(this.file(key), content, { flag: 'wx' });
    return key;
  }
  isAvailable(key: string, sizeBytes: number): boolean {
    try {
      return fs.statSync(this.file(key)).size === sizeBytes;
    } catch {
      return false;
    }
  }
  read(key: string): fs.ReadStream {
    return fs.createReadStream(this.file(key));
  }
  readAll(key: string): Buffer {
    return fs.readFileSync(this.file(key));
  }
  remove(key: string): void {
    fs.rmSync(this.file(key), { force: true });
  }
}

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

const ZIP = [0x50, 0x4b, 0x03, 0x04];
const ALLOWED: { ext: string[]; mime: string; magic: number[]; inline: boolean }[] = [
  { ext: ['.pdf'], mime: 'application/pdf', magic: [0x25, 0x50, 0x44, 0x46], inline: true },
  { ext: ['.jpg', '.jpeg'], mime: 'image/jpeg', magic: [0xff, 0xd8, 0xff], inline: true },
  { ext: ['.png'], mime: 'image/png', magic: [0x89, 0x50, 0x4e, 0x47], inline: true },
  { ext: ['.docx'], mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', magic: ZIP, inline: false },
  { ext: ['.xlsx'], mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', magic: ZIP, inline: false },
];

export const ALLOWED_EXTENSIONS = ALLOWED.flatMap((a) => a.ext);

/** Allowlist by extension AND leading file signature. This is not malware scanning (see KNOWN_LIMITATIONS). */
export function detectFileType(originalName: string, content: Buffer): { mime: string } | null {
  const ext = path.extname(originalName).toLowerCase();
  const t = ALLOWED.find((a) => a.ext.includes(ext));
  if (!t || !t.magic.every((b, i) => content[i] === b)) return null;
  return { mime: t.mime };
}

export const isInlineViewable = (mime: string): boolean => ALLOWED.some((a) => a.mime === mime && a.inline);

export function safeFileName(name: string): string {
  const base = name.replace(/^.*[\\/]/, '').replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '_').trim();
  return (base || 'document').slice(-150);
}

/**
 * Document categories and what each can hold. A document is uploaded by choosing a category and then its type.
 * (Older forms use other category ids; for those the document type is optional.)
 */
export const DOC_CATEGORIES: { id: string; label: string; types: { id: string; label: string }[] }[] = [
  { id: 'identity', label: 'Identity Documents', types: [
    { id: 'passport', label: 'Passport' }, { id: 'emirates_id', label: 'Emirates ID' }, { id: 'national_id', label: 'National ID' },
    { id: 'residence_visa', label: 'Residence Visa' }, { id: 'work_permit', label: 'Work Permit' }, { id: 'green_card', label: 'Green Card' } ] },
  { id: 'incorporation', label: 'Company Incorporation Documents', types: [
    { id: 'trade_license', label: 'Trade License' }, { id: 'certificate_of_incorporation', label: 'Certificate of Incorporation' },
    { id: 'certificate_of_incumbency', label: 'Certificate of Incumbency' }, { id: 'good_standing_certificate', label: 'Good Standing Certificate' }, { id: 'moa_aoa', label: 'MoA & AoA' } ] },
  { id: 'financial', label: 'Financial Statements', types: [
    { id: 'bank_statement', label: 'Bank statement' }, { id: 'investment_portfolio', label: 'Investment portfolio' }, { id: 'shares_holding', label: 'Shares holding position' },
    { id: 'company_financials', label: 'Company financials' }, { id: 'other_financial', label: 'Other financial statement' } ] },
  { id: 'visit_reports', label: 'Client Visit Call Reports', types: [{ id: 'client_visit_report', label: 'Client visit report' }, { id: 'call_report', label: 'Call report' }] },
  { id: 'misc', label: 'Miscellaneous', types: [{ id: 'other', label: 'Other document' }] },
];
export const docTypesOf = (categoryId: string) => DOC_CATEGORIES.find((c) => c.id === categoryId)?.types ?? null;
