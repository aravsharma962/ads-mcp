import type { SupabaseClient } from "@supabase/supabase-js";
import { UUID_RE } from "@/lib/api";
import { listImages, publicLink, getImage } from "@/lib/creative/image-store";
import { LINK_HOURS } from "@/lib/creative/image-types";
import { isMissing, type Result } from "@/lib/creative/http";
import { sniffVideo } from "./bytes";
import { MAX_TOTAL_BYTES, MAX_VIDEOS, type StartedUpload, type VideoMime, type VideoView } from "./types";

export const BUCKET = "creative-videos";
export const NOT_SET_UP = "Videos are not set up yet. Ask the platform admin to run the database update 019_creative_videos.sql.";
export const LIMIT_REACHED = `This client can have ${MAX_VIDEOS} videos and ${MAX_TOTAL_BYTES / 1024 / 1024} MB in total. Remove some first.`;
/** Upload links work for two hours. After three, an unfinished or removed upload can be deleted for good. */
const STALE_MS = 3 * 3_600_000;
const HEAD_BYTES = 64;

export type VideoRow = {
  id: string; tenant_id: string; client_id: string; status: "uploading" | "ready" | "removed"; label: string; storage_path: string; mime: VideoMime;
  bytes: number; duration_seconds: number | null; width: number | null; height: number | null; cover_image_id: string | null; created_by: string | null; created_at: string;
};
type Db = SupabaseClient;
type Who = { tenantId: string; clientId: string; userId: string | null };
type Fail = { ok: false; status: number; error: string };

export const dbError = (error: unknown): Fail =>
  isMissing(error) ? { ok: false, status: 409, error: NOT_SET_UP } : { ok: false, status: 500, error: "Could not reach the saved videos. Try again." };

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
export function videoView(r: VideoRow, liveCovers?: Set<string>): VideoView {
  const cover = r.cover_image_id && (!liveCovers || liveCovers.has(r.cover_image_id)) ? r.cover_image_id : null;
  return {
    id: r.id, label: r.label, mime: r.mime, bytes: r.bytes, duration: num(r.duration_seconds), width: r.width, height: r.height, created_at: r.created_at,
    file_url: `/api/clients/${r.client_id}/creative/videos/${r.id}/file`,
    cover_url: cover && `/api/clients/${r.client_id}/creative/images/${cover}/file`,
  };
}

/** null = the table does not exist yet. */
export async function listVideos(db: Db, tenantId: string, clientId: string): Promise<Result<{ videos: VideoView[]; used: number } | null>> {
  const [list, images] = await Promise.all([
    db.from("creative_videos").select("*").eq("tenant_id", tenantId).eq("client_id", clientId).in("status", ["uploading", "ready"]).order("created_at", { ascending: false }).limit(MAX_VIDEOS * 2),
    listImages(db, tenantId, clientId),
  ]);
  if (list.error) return isMissing(list.error) ? { ok: true, value: null } : dbError(list.error);
  const rows = (list.data ?? []) as VideoRow[];
  const live = new Set(images.ok ? (images.value ?? []).map((i) => i.id) : []);
  return { ok: true, value: { videos: rows.filter((r) => r.status === "ready").map((r) => videoView(r, live)), used: rows.reduce((n, r) => n + r.bytes, 0) } };
}

/** A removed video is null, like one of another client. */
export async function getVideo(db: Db, tenantId: string, clientId: string, id: string): Promise<Result<VideoRow | null>> {
  if (!UUID_RE.test(id)) return { ok: true, value: null };
  const { data, error } = await db.from("creative_videos").select("*").eq("id", id).eq("tenant_id", tenantId).eq("client_id", clientId).maybeSingle();
  if (error) return dbError(error);
  const row = data as VideoRow | null;
  return { ok: true, value: row && row.status !== "removed" ? row : null };
}

export type NewVideo = { mime: VideoMime; bytes: number; label: string; duration?: number | null; width?: number | null; height?: number | null };

/** Reserves room, then makes a link the browser can upload to once. The path is decided here. */
export async function startUpload(svc: Db, who: Who, i: NewVideo, now = new Date()): Promise<Result<StartedUpload>> {
  await cleanUploads(svc, now, who).catch(() => 0);
  const id = crypto.randomUUID();
  const path = `${who.tenantId}/${who.clientId}/${id}`;
  const { data, error: readError } = await svc.from("creative_videos").select("bytes").eq("tenant_id", who.tenantId).eq("client_id", who.clientId).in("status", ["uploading", "ready"]).limit(MAX_VIDEOS + 1);
  if (readError) return dbError(readError);
  const have = (data ?? []) as { bytes: number }[];
  if (have.length >= MAX_VIDEOS || have.reduce((n, r) => n + r.bytes, 0) + i.bytes > MAX_TOTAL_BYTES) return { ok: false, status: 409, error: LIMIT_REACHED };
  const { error } = await svc.from("creative_videos").insert({
    id, tenant_id: who.tenantId, client_id: who.clientId, status: "uploading", label: i.label, storage_path: path, mime: i.mime, bytes: i.bytes,
    duration_seconds: i.duration ?? null, width: i.width ?? null, height: i.height ?? null, cover_image_id: null, created_by: who.userId, created_at: now.toISOString(),
  });
  if (error) return /video limit reached/.test(error.message ?? "") ? { ok: false, status: 409, error: LIMIT_REACHED } : dbError(error);
  const link = await svc.storage.from(BUCKET).createSignedUploadUrl(path);
  if (link.error || !link.data?.signedUrl) {
    await svc.from("creative_videos").delete().eq("id", id).eq("tenant_id", who.tenantId);
    return isMissing(link.error) ? dbError(link.error) : { ok: false, status: 502, error: "Could not prepare the upload. Try again." };
  }
  return { ok: true, value: { id, upload_url: link.data.signedUrl, mime: i.mime } };
}

type Stored = { kind: "file"; head: Uint8Array; size: number } | { kind: "none" } | { kind: "unknown" };

/** The real size and the first bytes of the stored file, without downloading the rest. */
async function inspect(svc: Db, path: string): Promise<Stored> {
  try {
    const { data, error } = await svc.storage.from(BUCKET).createSignedUrl(path, 60);
    if (error || !data?.signedUrl) return /not.?found/i.test(error?.message ?? "") ? { kind: "none" } : { kind: "unknown" };
    // Our own storage link, made one line above; no address from the user is ever fetched here.
    const res = await fetch(data.signedUrl, { headers: { range: `bytes=0-${HEAD_BYTES - 1}` }, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(15_000) });
    const reader = res.body?.getReader();
    if (res.status !== 206 && res.status !== 200) {
      await reader?.cancel().catch(() => undefined);
      return res.status === 400 || res.status === 404 || res.status === 416 ? { kind: "none" } : { kind: "unknown" };
    }
    const size = res.status === 206 ? Number(/\/(\d+)$/.exec(res.headers.get("content-range") ?? "")?.[1] ?? NaN) : Number(res.headers.get("content-length") ?? NaN);
    const head = new Uint8Array(HEAD_BYTES);
    let n = 0;
    while (reader && n < HEAD_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      const part = value.subarray(0, HEAD_BYTES - n);
      head.set(part, n); n += part.length;
    }
    await reader?.cancel().catch(() => undefined);
    return Number.isSafeInteger(size) ? { kind: "file", head: head.slice(0, n), size } : { kind: "unknown" };
  } catch {
    return { kind: "unknown" };
  }
}

/** Lists the video only after checking the file that really arrived. A wrong file is removed. */
export async function finishUpload(svc: Db, row: VideoRow): Promise<Result<VideoRow>> {
  if (row.status === "ready") return { ok: true, value: row };
  const file = await inspect(svc, row.storage_path);
  if (file.kind === "unknown") return { ok: false, status: 502, error: "Could not check the uploaded video. Try again." };
  if (file.kind === "none") return { ok: false, status: 409, error: "The video did not arrive. Upload it again." };
  const mime = sniffVideo(file.head);
  if (!mime || file.size !== row.bytes) {
    await removeVideo(svc, row);
    return mime ? { ok: false, status: 422, error: "The video did not arrive completely. Upload it again." } : { ok: false, status: 415, error: "This file is not an MP4 or MOV video. Save it as MP4 and upload it again." };
  }
  const { data, error } = await svc.from("creative_videos").update({ status: "ready", mime }).eq("id", row.id).eq("tenant_id", row.tenant_id).eq("client_id", row.client_id).eq("status", "uploading").select("*").maybeSingle();
  if (error) return dbError(error);
  if (data) return { ok: true, value: data as VideoRow };
  const again = await getVideo(svc, row.tenant_id, row.client_id, row.id);      // finished by a second click, or removed meanwhile
  return again.ok && again.value?.status === "ready" ? { ok: true, value: again.value } : { ok: false, status: 409, error: "This upload was cancelled. Upload the video again." };
}

export async function updateVideo(svc: Db, row: VideoRow, change: { label?: string; cover_image_id?: string | null }): Promise<Result<VideoRow>> {
  const { data, error } = await svc.from("creative_videos").update(change).eq("id", row.id).eq("tenant_id", row.tenant_id).eq("client_id", row.client_id).eq("status", "ready").select("*").maybeSingle();
  if (error) return dbError(error);
  return data ? { ok: true, value: data as VideoRow } : { ok: false, status: 404, error: "Not found." };
}

/** Deletes the file first, so a link given to Meta stops working too. Also used to cancel an upload. */
export async function removeVideo(svc: Db, row: VideoRow): Promise<Result<true>> {
  const rm = await svc.storage.from(BUCKET).remove([row.storage_path]);
  if (rm.error) return { ok: false, status: 502, error: "Could not remove the video. Try again." };
  const { error } = await svc.from("creative_videos").update({ status: "removed" }).eq("id", row.id).eq("tenant_id", row.tenant_id).eq("client_id", row.client_id);
  return error ? dbError(error) : { ok: true, value: true };
}

export async function videoLink(svc: Db, row: VideoRow, seconds: number): Promise<string | null> {
  const { data, error } = await svc.storage.from(BUCKET).createSignedUrl(row.storage_path, seconds);
  return error || !data?.signedUrl ? null : data.signedUrl;
}
export const metaLink = (svc: Db, row: VideoRow) => videoLink(svc, row, LINK_HOURS * 3600);

/** A day-long link to the chosen cover. null = none chosen, or its picture was removed: Meta then picks a frame itself. */
export async function coverLink(svc: Db, row: VideoRow): Promise<Result<string | null>> {
  if (!row.cover_image_id) return { ok: true, value: null };
  const image = await getImage(svc, row.tenant_id, row.client_id, row.cover_image_id);
  if (!image.ok) return image;
  if (!image.value) return { ok: true, value: null };
  const url = await publicLink(svc, image.value);
  return url ? { ok: true, value: url } : { ok: false, status: 502, error: "Could not open the cover picture. Try again." };
}

/** Deletes unfinished and removed uploads whose link has run out, file and row. One client, or all of them for the scheduled job. */
export async function cleanUploads(svc: Db, now: Date, only?: { tenantId: string; clientId: string }): Promise<number> {
  let q = svc.from("creative_videos").select("id,storage_path").in("status", ["uploading", "removed"]).lte("created_at", new Date(now.getTime() - STALE_MS).toISOString());
  if (only) q = q.eq("tenant_id", only.tenantId).eq("client_id", only.clientId);
  const { data, error } = await q.order("created_at", { ascending: true }).limit(100);
  if (error) { if (isMissing(error)) return 0; throw new Error("could not read the videos"); }
  const rows = (data ?? []) as { id: string; storage_path: string }[];
  if (rows.length === 0) return 0;
  const rm = await svc.storage.from(BUCKET).remove(rows.map((r) => r.storage_path));
  if (rm.error) throw new Error("could not remove the files");
  const del = await svc.from("creative_videos").delete().in("id", rows.map((r) => r.id)).in("status", ["uploading", "removed"]);
  if (del.error) throw new Error("could not remove the rows");
  return rows.length;
}

export const runVideoCleanup = async (svc: Db, now = new Date()): Promise<{ removed: number }> => ({ removed: await cleanUploads(svc, now) });
