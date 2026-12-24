import { z } from "zod";
import { json, notFound, readJson } from "@/lib/api";
import { getImage } from "@/lib/creative/image-store";
import { createServiceClient } from "@/lib/supabase/service";
import { videoGate } from "@/lib/video/http";
import { removeVideo, updateVideo, videoView } from "@/lib/video/store";

type Ctx = { params: Promise<{ clientId: string; videoId: string }> };
const Body = z.object({ cover_image_id: z.string().uuid() }).strict();

/** Sets the cover: a picture from this client's own image library. */
export async function PATCH(request: Request, { params }: Ctx) {
  const g = await videoGate(request, params, { mutate: true, cap: "write_creative", denied: "Your role cannot change videos." });
  if (g instanceof Response) return g;
  if (g.video.status !== "ready") return notFound();
  const parsed = Body.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Choose a cover picture." }, 400);
  const image = await getImage(g.a.db, g.a.ctx.tenantId, g.client.id, parsed.data.cover_image_id);
  if (!image.ok) return json({ error: image.error }, image.status);
  if (!image.value) return json({ error: "That picture is not in this client's library." }, 404);
  const r = await updateVideo(createServiceClient(), g.video, { cover_image_id: image.value.id });
  return r.ok ? json({ video: videoView(r.value) }) : json({ error: r.error }, r.status);
}

/** Removes a video, or cancels an upload that did not finish. Nothing is deleted in Meta. */
export async function DELETE(request: Request, { params }: Ctx) {
  const g = await videoGate(request, params, { mutate: true, cap: "write_creative", denied: "Your role cannot remove videos." });
  if (g instanceof Response) return g;
  const r = await removeVideo(createServiceClient(), g.video);
  return r.ok ? json({ ok: true }) : json({ error: r.error }, r.status);
}
