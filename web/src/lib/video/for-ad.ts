import type { SupabaseClient } from "@supabase/supabase-js";
import type { Result } from "@/lib/creative/http";
import { coverLink, dbError, getVideo, type VideoRow } from "./store";

export type SendRow = {
  id: string; tenant_id: string; client_id: string; video_id: string; account: string; meta_video_id: string | null;
  status: "sending" | "processing" | "ready" | "failed" | "unknown"; created_at: string; updated_at: string;
};
type Ref = { tenantId: string; clientId: string; account: string; video: string };
export const VIDEO_GONE = "That video is not in this client's library. Choose another one.";

/** The library video and its record for one ad account, both of this tenant and client. */
export async function findSend(db: SupabaseClient, r: Ref): Promise<Result<{ video: VideoRow; send: SendRow | null }>> {
  const [video, send] = await Promise.all([
    getVideo(db, r.tenantId, r.clientId, r.video),
    db.from("creative_video_sends").select("*").eq("video_id", r.video).eq("account", r.account).eq("tenant_id", r.tenantId).eq("client_id", r.clientId).maybeSingle(),
  ]);
  if (!video.ok) return video;
  if (video.value?.status !== "ready") return { ok: false, status: 404, error: VIDEO_GONE };
  if (send.error) return dbError(send.error);
  return { ok: true, value: { video: video.value, send: send.data as SendRow | null } };
}

/** What a video ad needs: Meta's id for the video and a day-long link to its cover. */
export async function readyForAd(db: SupabaseClient, svc: SupabaseClient, r: Ref): Promise<Result<{ metaVideoId: string; cover: string | null }>> {
  const found = await findSend(db, r);
  if (!found.ok) return found;
  const { video, send } = found.value;
  if (send?.status !== "ready" || !send.meta_video_id) return { ok: false, status: 409, error: "Meta is not ready with this video yet. Send it to Meta first and wait until it says ready." };
  const cover = await coverLink(svc, video);
  return cover.ok ? { ok: true, value: { metaVideoId: send.meta_video_id, cover: cover.value } } : cover;
}
