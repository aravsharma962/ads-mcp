import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { ClientRow } from "@/lib/api";
import type { Result } from "@/lib/creative/http";
import { DEMO_BLOCKED, isDemo } from "@/lib/demo/guard";
import { callTool } from "@/lib/hub";
import { videoIdInText, videoStatusInText } from "@/lib/launch/id-in-text";
import { Account, NOT_ENABLED, launchEnabled, plainError } from "@/lib/launch/launch";
import { findSend, type SendRow } from "./for-ad";
import { dbError, metaLink } from "./store";
import type { MetaVideoState } from "./types";

export const VideoStep = z.object({ action: z.enum(["send", "status"]), account: Account, video: z.string().uuid() }).strict();
export type VideoStep = z.infer<typeof VideoStep>;

/** Meta fetches the file before it answers. The builder gives up after 30 seconds, so this is long enough for a clear answer. */
const SEND_TIMEOUT_MS = 45_000;
/** A send that is older than this has ended one way or the other. */
const SENDING_MS = 90_000;
const COPY_NOTE = "A second copy in Meta's video library costs nothing and does not run by itself.";
const FAILED = "Meta could not use this video. Save it again as MP4 (H.264), upload it and try once more.";
const NOT_ACCEPTED = "Meta did not accept this video. Check that it plays, then try again.";

type A = { ctx: { tenantId: string }; db: SupabaseClient };
type Fail = { ok: false; status: number; error: string };
const fail = (status: number, error: string): Fail => ({ ok: false, status, error });
const text = (e: unknown) => (e instanceof Error ? e.message : String(e));
const unclear = (m: string) => plainError(m).status === 503 && !/rejected the platform key|not configured/i.test(m) || /time(?:d\s*)?out/i.test(m);

/** Owner only (checked by the route). Sends a library video to the account's video library, once, or asks Meta how far it is. */
export async function videoStep(a: A, svc: SupabaseClient, client: ClientRow, i: VideoStep, now = () => new Date()): Promise<Result<MetaVideoState>> {
  if (isDemo(client)) return fail(409, DEMO_BLOCKED);
  if (!launchEnabled()) return fail(409, NOT_ENABLED);
  const ref = { tenantId: a.ctx.tenantId, clientId: client.id, account: i.account, video: i.video };
  const [accounts, found] = await Promise.all([a.db.from("client_accounts").select("external_id").eq("client_id", client.id).eq("platform", "meta"), findSend(a.db, ref)]);
  if (!((accounts.data ?? []) as { external_id: string }[]).some((r) => r.external_id === i.account)) return fail(404, "That ad account is not connected to this client.");
  if (!found.ok) return found;
  const { video, send } = found.value;

  const save = async (id: string, change: Partial<SendRow>) => {
    const { error } = await svc.from("creative_video_sends").update({ ...change, updated_at: now().toISOString() }).eq("id", id).eq("tenant_id", ref.tenantId);
    return !error;
  };

  if (send?.meta_video_id && send.status !== "failed") return check(a, i, send, save);
  if (i.action === "status") return { ok: true, value: send?.status === "failed" ? { state: "failed", message: FAILED } : { state: "none" } };

  // Claim the send first, so two clicks or two tabs cannot send the same video twice.
  const at = now().toISOString();
  let id: string;
  if (send) {
    if (send.status === "sending" && now().getTime() - Date.parse(send.updated_at) < SENDING_MS) return fail(409, "This video is being sent to Meta right now. Wait a minute, then try again.");
    const { data, error } = await svc.from("creative_video_sends").update({ status: "sending", meta_video_id: null, updated_at: at }).eq("id", send.id).eq("tenant_id", ref.tenantId).eq("updated_at", send.updated_at).select("id");
    if (error) return dbError(error);
    if (!data?.length) return fail(409, "This video is being sent to Meta right now. Wait a minute, then try again.");
    id = send.id;
  } else {
    id = crypto.randomUUID();
    const { error } = await svc.from("creative_video_sends").insert({ id, tenant_id: ref.tenantId, client_id: ref.clientId, video_id: video.id, account: i.account, meta_video_id: null, status: "sending", created_at: at, updated_at: at });
    if (error) return error.code === "23505" ? fail(409, "This video is being sent to Meta right now. Wait a minute, then try again.") : dbError(error);
  }

  const url = await metaLink(svc, video);
  if (!url) { await save(id, { status: "failed" }); return fail(502, "Could not open the video file. Try again."); }
  try {
    const res = await callTool(ref.tenantId, "meta_build", {
      external_id: i.account, tool: "ads_upload_ad_video", arguments: { file_url: url, name: video.label || "Video", wait_ready: false },
    }, SEND_TIMEOUT_MS);
    const metaId = videoIdInText(res?.data);
    if (!metaId) { await save(id, { status: "unknown" }); return fail(502, `Meta may have the video, but its answer could not be read. Try again. ${COPY_NOTE}`); }
    if (!(await save(id, { status: "processing", meta_video_id: metaId }))) return fail(500, `Meta has the video, but this could not be saved here. Try again. ${COPY_NOTE}`);
    return { ok: true, value: { state: "processing" } };
  } catch (e) {
    const m = text(e);
    if (unclear(m)) { await save(id, { status: "unknown" }); return fail(503, `Meta did not answer in time, so the video may or may not have arrived. Try again in a minute. ${COPY_NOTE}`); }
    await save(id, { status: "failed" });
    const p = plainError(m);
    return fail(p.status, p.status === 502 ? NOT_ACCEPTED : p.body.error);
  }
}

async function check(a: A, i: VideoStep, send: SendRow, save: (id: string, change: Partial<SendRow>) => Promise<boolean>): Promise<Result<MetaVideoState>> {
  let state: string | null;
  try {
    const res = await callTool(a.ctx.tenantId, "meta_build", { external_id: i.account, tool: "ads_get_video_details", arguments: { video_id: send.meta_video_id!, fields: ["id", "status"] } });
    state = videoStatusInText(res?.data, send.meta_video_id!);
  } catch (e) {
    const m = text(e);
    if (/does not exist|unsupported get request/i.test(m)) {
      await save(send.id, { status: "failed" });
      return { ok: true, value: { state: "failed", message: "Meta no longer has this video. Send it again." } };
    }
    const p = plainError(m);
    return fail(p.status === 409 ? 409 : 503, p.status === 409 ? p.body.error : "Could not ask Meta about the video right now. Try again in a minute.");
  }
  if (state === null) return fail(502, "Meta's answer about the video could not be read. Try again in a minute.");
  if (state === "ready") {
    if (send.status !== "ready" && !(await save(send.id, { status: "ready" }))) return fail(500, "Could not save the answer. Try again.");
    return { ok: true, value: { state: "ready" } };
  }
  if (["error", "expired", "upload_failed"].includes(state)) {
    await save(send.id, { status: "failed" });
    return { ok: true, value: { state: "failed", message: FAILED } };
  }
  if (send.status === "ready") await save(send.id, { status: "processing" });
  return { ok: true, value: { state: "processing" } };
}
