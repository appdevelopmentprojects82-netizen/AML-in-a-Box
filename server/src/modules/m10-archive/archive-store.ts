import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * Archive storage port. The only implementation is a local, encrypted TEST archive folder (owner decision).
 * A cloud object-store adapter is NOT IMPLEMENTED: no provider, hosting country or key owner has been chosen.
 */
export interface StoredObject { key: string; iv: string; tag: string }

export interface ArchiveStore {
  readonly mode: string;
  describe(): string;
  /** Encrypts and writes one object. `aad` binds the ciphertext to its archive record. */
  put(orgId: string, classId: string, at: Date, content: Buffer, aad: string): StoredObject;
  /** Decrypts one object. Throws if the file is missing or was altered. */
  get(obj: StoredObject, aad: string): Buffer;
}

const KEY_RE = /^[0-9a-f-]{36}\/\d{4}\/\d{4}-\d{2}-\d{2}\/[a-z-]+\/[0-9a-f-]{36}\.bin$/;

export class LocalEncryptedArchiveStore implements ArchiveStore {
  readonly mode = 'LOCAL_TEST_ARCHIVE';
  root: string;
  keyFile: string;
  private key: Buffer;

  /** The key is generated on first use. It never appears in source, logs or the database. */
  constructor(root: string, keyFile: string) {
    this.root = path.resolve(root);
    this.keyFile = path.resolve(keyFile);
    fs.mkdirSync(this.root, { recursive: true });
    if (!fs.existsSync(this.keyFile)) {
      fs.mkdirSync(path.dirname(this.keyFile), { recursive: true });
      fs.writeFileSync(this.keyFile, crypto.randomBytes(32), { flag: 'wx', mode: 0o600 });
    }
    this.key = fs.readFileSync(this.keyFile);
    if (this.key.length !== 32) throw new Error('archive key file is not a 32-byte key');
  }

  describe(): string {
    return `Local TEST archive (not a cloud service): encrypted files in ${this.root} on the machine running this application.`;
  }

  private file(key: string): string {
    if (!KEY_RE.test(key)) throw new Error('invalid archive key');
    return path.join(this.root, ...key.split('/'));
  }

  put(orgId: string, classId: string, at: Date, content: Buffer, aad: string): StoredObject {
    const day = at.toISOString().slice(0, 10);
    // Object keys hold the tenant id, dates, the class and a random id only: no names or ID numbers.
    const key = `${orgId}/${day.slice(0, 4)}/${day}/${classId.toLowerCase().replaceAll('_', '-')}/${crypto.randomUUID()}.bin`;
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(aad));
    const data = Buffer.concat([cipher.update(content), cipher.final()]);
    const file = this.file(key);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data, { flag: 'wx' });
    return { key, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64') };
  }

  get(obj: StoredObject, aad: string): Buffer {
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, Buffer.from(obj.iv, 'base64'));
    decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(Buffer.from(obj.tag, 'base64'));
    return Buffer.concat([decipher.update(fs.readFileSync(this.file(obj.key))), decipher.final()]);
  }
}
