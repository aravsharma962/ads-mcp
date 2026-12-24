import type { SupabaseClient } from "@supabase/supabase-js";
import { dbError, isMissing, NOT_SET_UP, type Result } from "./http";
import { LINK_HOURS, type ImageMime, type ImageSource, type ImageView } from "./image-types";

export const BUCKET = "creative-images";
export const MAX_IMAGES = 300;

export type ImageRow = {
  id: string; tenant_id: string; client_id: string; source: ImageSource; storage_path: string; mime: ImageMime; bytes: number;
  prompt: string | null; created_by: string | null; created_at: string; deleted_at: string | null;
};
type Db = SupabaseClient;
type Who = { tenantId: string; clientId: string; userId: string | null };

export const imageView = (r: ImageRow): ImageView => ({
  id: r.id, source: r.source, mime: r.mime, bytes: r.bytes, prompt: r.prompt, created_at: r.created_at,
  file_url: `/api/clients/${r.client_id}/creative/images/${r.id}/file`,
});

/** null = the table does not exist yet. */
export async function listImages(db: Db, tenantId: string, clientId: string): Promise<Result<ImageRow[] | null>> {
  const { data, error } = await db.from("creative_images").select("*").eq("tenant_id", tenantId).eq("client_id", clientId).order("created_at", { ascending: false }).limit(1000);
  if (error) return isMissing(error) ? { ok: true, value: null } : dbError(error);
  return { ok: true, value: ((data ?? []) as ImageRow[]).filter((r) => !r.deleted_at) };
}

export async function getImage(db: Db, tenantId: string, clientId: string, id: string): Promise<Result<ImageRow | null>> {
  const { data, error } = await db.from("creative_images").select("*").eq("id", id).eq("tenant_id", tenantId).eq("client_id", clientId).maybeSingle();
  if (error) return dbError(error);
  const row = data as ImageRow | null;
  return { ok: true, value: row && !row.deleted_at ? row : null };
}

/** Room for one more image, and the database part is in place. Checked before anything is stored or paid for. */
export async function checkRoom(db: Db, tenantId: string, clientId: string): Promise<Result<true>> {
  const r = await listImages(db, tenantId, clientId);
  if (!r.ok) return r;
  if (r.value === null) return { ok: false, status: 409, error: NOT_SET_UP };
  if (r.value.length >= MAX_IMAGES) return { ok: false, status: 409, error: `This client has ${MAX_IMAGES} images, which is the limit. Remove some first.` };
  return { ok: true, value: true };
}

/** Puts the file in the private bucket under tenant/client/id, then records it. A file without a record is removed again. */
export async function saveImage(svc: Db, who: Who, i: { bytes: Uint8Array; mime: ImageMime; source: ImageSource; prompt?: string | null }): Promise<Result<ImageRow>> {
  const id = crypto.randomUUID();
  const path = `${who.tenantId}/${who.clientId}/${id}`;
  const files = svc.storage.from(BUCKET);
  const up = await files.upload(path, i.bytes, { contentType: i.mime, upsert: false });
  if (up.error) return isMissing(up.error) ? dbError(up.error) : { ok: false, status: 502, error: "Could not save the image. Try again." };
  const { data, error } = await svc.from("creative_images").insert({
    id, tenant_id: who.tenantId, client_id: who.clientId, source: i.source, storage_path: path, mime: i.mime, bytes: i.bytes.byteLength,
    prompt: i.prompt ? i.prompt.slice(0, 1000) : null, created_by: who.userId, created_at: new Date().toISOString(), deleted_at: null,
  }).select("*").single();
  if (error || !data) {
    await files.remove([path]).catch(() => undefined);
    return dbError(error);
  }
  return { ok: true, value: data as ImageRow };
}

/** Deletes the file first, so a link given to Meta stops working too. */
export async function deleteImage(svc: Db, row: ImageRow): Promise<Result<true>> {
  const rm = await svc.storage.from(BUCKET).remove([row.storage_path]);
  if (rm.error) return { ok: false, status: 502, error: "Could not remove the image. Try again." };
  const { error } = await svc.from("creative_images").update({ deleted_at: new Date().toISOString() }).eq("id", row.id).eq("tenant_id", row.tenant_id).eq("client_id", row.client_id);
  return error ? dbError(error) : { ok: true, value: true };
}

export async function readImage(svc: Db, row: ImageRow): Promise<Blob | null> {
  const { data, error } = await svc.storage.from(BUCKET).download(row.storage_path);
  return error || !data ? null : data;
}

/** A link anyone can open until it runs out. */
export async function publicLink(svc: Db, row: ImageRow): Promise<string | null> {
  const { data, error } = await svc.storage.from(BUCKET).createSignedUrl(row.storage_path, LINK_HOURS * 3600);
  return error || !data?.signedUrl ? null : data.signedUrl;
}

export async function imagesThisMonth(db: Db, tenantId: string, now = new Date()): Promise<number> {
  const month = `${now.toISOString().slice(0, 7)}-01`;
  const { data } = await db.from("creative_image_usage").select("used").eq("tenant_id", tenantId).eq("month", month).maybeSingle();
  return Number((data as { used?: number } | null)?.used ?? 0);
}

/** Takes one image from the monthly allowance inside the database. value null = used up. */
export async function reserveImage(svc: Db, tenantId: string, cap: number): Promise<Result<string | null>> {
  const { data, error } = await svc.rpc("reserve_creative_image", { p_tenant: tenantId, p_cap: cap });
  if (error) return dbError(error);
  return { ok: true, value: typeof data === "string" ? data : null };
}
export async function releaseImage(svc: Db, tenantId: string, month: string): Promise<void> {
  try { await svc.rpc("release_creative_image", { p_tenant: tenantId, p_month: month }); } catch { /* the allowance stays used; never too many images */ }
}
