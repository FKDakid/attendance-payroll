import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { DomainError } from "./errors";

/** Private object storage. Keys are server-generated UUIDs; callers never pass user input as a path. */
export interface FileStore {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
}

/**
 * AES-256-GCM encryption at rest on local disk: file = iv(12) | auth tag(16) | ciphertext.
 * The auth tag means a tampered file fails to decrypt instead of being served.
 * To move to S3-compatible storage later, implement FileStore with the same three methods
 * (use SSE-KMS there) and return it from getStore(); nothing else changes.
 */
export class LocalEncryptedStore implements FileStore {
  private readonly key: Buffer;
  constructor(private readonly dir: string, keyHex: string) {
    if (!/^[0-9a-fA-F]{64}$/.test(keyHex)) throw new Error("FILE_ENCRYPTION_KEY must be 64 hex characters (32 bytes). Generate one with: openssl rand -hex 32");
    this.key = Buffer.from(keyHex, "hex");
  }
  private file(key: string): string {
    if (!/^[0-9a-f-]{36}$/.test(key)) throw new Error("Invalid storage key");
    return path.join(this.dir, key);
  }
  async put(key: string, data: Buffer): Promise<void> {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.key, iv);
    const enc = Buffer.concat([c.update(data), c.final()]);
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    await writeFile(this.file(key), Buffer.concat([iv, c.getAuthTag(), enc]), { mode: 0o600 });
  }
  async get(key: string): Promise<Buffer> {
    const raw = await readFile(this.file(key));
    const d = createDecipheriv("aes-256-gcm", this.key, raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]);
  }
  async delete(key: string): Promise<void> {
    await rm(this.file(key), { force: true });
  }
}

/** For tests. */
export class MemoryStore implements FileStore {
  readonly files = new Map<string, Buffer>();
  async put(key: string, data: Buffer) { this.files.set(key, Buffer.from(data)); }
  async get(key: string) { const b = this.files.get(key); if (!b) throw new Error("not found"); return b; }
  async delete(key: string) { this.files.delete(key); }
}

let cached: FileStore | undefined;
export function getStore(): FileStore {
  if (!cached) {
    const key = process.env.FILE_ENCRYPTION_KEY;
    // Shown to the user as a clear setup problem instead of a generic "something went wrong".
    if (!key) throw new DomainError("CONFIG", "File storage is not set up: FILE_ENCRYPTION_KEY is missing from apps/web/.env.local. Restart the server after adding it.");
    try {
      cached = new LocalEncryptedStore(process.env.STORAGE_DIR ?? path.resolve(process.cwd(), ".data/files"), key);
    } catch (e) {
      throw new DomainError("CONFIG", `File storage is not set up: ${(e as Error).message} Fix apps/web/.env.local and restart the server.`);
    }
  }
  return cached;
}
