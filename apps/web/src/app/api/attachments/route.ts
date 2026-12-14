import { getDb } from "@/db/client";
import { listAttachments, publicAttachment, uploadAttachment } from "@/server/attachment-service";
import { DomainError } from "@/server/errors";
import { MAX_UPLOAD_BYTES } from "@/server/file-validate";
import { handle } from "@/server/http";
import { getStore } from "@/server/storage";

export const dynamic = "force-dynamic";

export const GET = (req: Request) => handle(async (actor) => {
  const rows = await listAttachments(getDb(), actor, new URL(req.url).searchParams.get("recordId") ?? "");
  return rows.map(publicAttachment);
});

export const POST = (req: Request) => handle(async (actor) => {
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!form || !(file instanceof File)) throw new DomainError("VALIDATION", "Choose a file to upload.");
  if (file.size > MAX_UPLOAD_BYTES) throw new DomainError("VALIDATION", `The file is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`);
  const row = await uploadAttachment(getDb(), getStore(), actor, {
    recordId: String(form.get("recordId") ?? ""), kind: String(form.get("kind") ?? "") as never,
    filename: file.name, data: Buffer.from(await file.arrayBuffer()),
  });
  return publicAttachment(row);
});
