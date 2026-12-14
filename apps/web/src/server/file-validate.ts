/** NFR-8: only JPG, PNG and PDF. The type is detected from the bytes; the client's claim is ignored. */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export interface Sniffed { contentType: "image/jpeg" | "image/png" | "application/pdf"; ext: "jpg" | "png" | "pdf" }

export function sniffFile(buf: Buffer): Sniffed | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { contentType: "image/jpeg", ext: "jpg" };
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { contentType: "image/png", ext: "png" };
  if (buf.subarray(0, 1024).toString("latin1").includes("%PDF-")) return { contentType: "application/pdf", ext: "pdf" };
  return null;
}

/** Display name only: no path parts, no control characters, bounded length. */
export function safeFilename(name: string, ext: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const clean = base.replace(/[^A-Za-z0-9._ -]/g, "_").replace(/\.{2,}/g, ".").trim().slice(0, 100);
  if (!clean || clean === "." ) return `proof.${ext}`;
  return /\.(jpe?g|png|pdf)$/i.test(clean) ? clean : `${clean}.${ext}`;
}
