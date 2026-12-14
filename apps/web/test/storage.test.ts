import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LINK_TTL_MS, signFileLink, verifyFileLink } from "../src/server/file-links";
import { safeFilename, sniffFile } from "../src/server/file-validate";
import { LocalEncryptedStore } from "../src/server/storage";

const KEY = "ab".repeat(32);
const KEY_ID = "11111111-2222-3333-4444-555555555555";

describe("LocalEncryptedStore (NFR-8)", () => {
  it("round-trips, and the file on disk contains no plaintext", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "store-"));
    const store = new LocalEncryptedStore(dir, KEY);
    const secret = Buffer.from("%PDF-1.4 Patient: Jane Doe diagnosis: flu");
    await store.put(KEY_ID, secret);
    expect(await store.get(KEY_ID)).toEqual(secret);
    const raw = await readFile(path.join(dir, (await readdir(dir))[0]!));
    expect(raw.includes(Buffer.from("Jane Doe"))).toBe(false);
  });
  it("two writes of the same data differ (random IV)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "store-"));
    const store = new LocalEncryptedStore(dir, KEY);
    await store.put(KEY_ID, Buffer.from("same"));
    const a = await readFile(path.join(dir, KEY_ID));
    await store.put(KEY_ID, Buffer.from("same"));
    expect((await readFile(path.join(dir, KEY_ID))).equals(a)).toBe(false);
  });
  it("detects tampering instead of serving altered bytes", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "store-"));
    const store = new LocalEncryptedStore(dir, KEY);
    await store.put(KEY_ID, Buffer.from("original proof"));
    const f = path.join(dir, KEY_ID);
    const raw = await readFile(f);
    raw[raw.length - 1]! ^= 0xff;
    await writeFile(f, raw);
    await expect(store.get(KEY_ID)).rejects.toThrow();
  });
  it("the wrong key cannot read it", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "store-"));
    await new LocalEncryptedStore(dir, KEY).put(KEY_ID, Buffer.from("x"));
    await expect(new LocalEncryptedStore(dir, "cd".repeat(32)).get(KEY_ID)).rejects.toThrow();
  });
  it("rejects bad keys and path-traversal storage keys", async () => {
    expect(() => new LocalEncryptedStore("/tmp", "short")).toThrow(/64 hex/);
    const store = new LocalEncryptedStore(await mkdtemp(path.join(tmpdir(), "store-")), KEY);
    await expect(store.put("../../etc/passwd", Buffer.from("x"))).rejects.toThrow(/Invalid storage key/);
    await expect(store.get("..")).rejects.toThrow();
  });
});

describe("file type detection (NFR-8)", () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20)]);
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(20)]);
  it("accepts JPG, PNG and PDF by content", () => {
    expect(sniffFile(png)?.contentType).toBe("image/png");
    expect(sniffFile(jpg)?.contentType).toBe("image/jpeg");
    expect(sniffFile(Buffer.from("%PDF-1.7\n..."))?.contentType).toBe("application/pdf");
  });
  it("rejects everything else, whatever it is named", () => {
    for (const bad of ["<html><script>alert(1)</script>", "<svg xmlns='http://www.w3.org/2000/svg'/>", "MZ\x90\x00 exe", "plain text", ""])
      expect(sniffFile(Buffer.from(bad))).toBeNull();
  });
  it("sanitises display names", () => {
    expect(safeFilename("../../etc/passwd", "pdf")).toBe("passwd.pdf");
    expect(safeFilename("C:\\temp\\note.PNG", "png")).toBe("note.PNG");
    expect(safeFilename("sick note (Dr M).pdf", "pdf")).toBe("sick note _Dr M_.pdf");
    expect(safeFilename("", "jpg")).toBe("proof.jpg");
    expect(safeFilename("..", "jpg")).toBe("proof.jpg");
  });
});

describe("signed links (NFR-8)", () => {
  const secret = "s".repeat(40), now = 1_000_000;
  const q = (p: string) => new URL(`http://x${p}`).searchParams;
  it("valid until expiry, bound to one file and the secret", () => {
    const { path: p, expiresAt } = signFileLink("A", secret, now);
    expect(expiresAt).toBe(now + LINK_TTL_MS);
    const s = q(p);
    expect(verifyFileLink("A", s.get("exp"), s.get("sig"), secret, now + 1000)).toBe(true);
    expect(verifyFileLink("A", s.get("exp"), s.get("sig"), secret, now + LINK_TTL_MS + 1)).toBe(false);
    expect(verifyFileLink("B", s.get("exp"), s.get("sig"), secret, now)).toBe(false);
    expect(verifyFileLink("A", s.get("exp"), s.get("sig"), "o".repeat(40), now)).toBe(false);
    expect(verifyFileLink("A", String(now + 9e9), s.get("sig"), secret, now)).toBe(false); // extended expiry
    expect(verifyFileLink("A", null, null, secret, now)).toBe(false);
  });
});
