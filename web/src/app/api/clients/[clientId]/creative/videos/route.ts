import { z } from "zod";
import { json, readJson } from "@/lib/api";
import { gate } from "@/lib/creative/http";
import { isDemo } from "@/lib/demo/guard";
import { createLimiter } from "@/lib/ratelimit";
import { createServiceClient } from "@/lib/supabase/service";
import { demoVideos } from "@/lib/video/demo";
import { listVideos, startUpload } from "@/lib/video/store";
import { LABEL_MAX, MAX_VIDEO_BYTES, VIDEO_MIMES, type VideosResponse } from "@/lib/video/types";

type Ctx = { params: Promise<{ clientId: string }> };
const burst = createLimiter({ limit: 10, windowMs: 60_000 });

export async function GET(request: Request, { params }: Ctx) {
  const g = await gate(request, params);
  if (g instanceof Response) return g;
  const r = await listVideos(g.a.db, g.a.ctx.tenantId, g.client.id);
  if (!r.ok) return json({ error: r.error }, r.status);
  const videos = r.value?.videos ?? [];
  const body: VideosResponse = {
    set_up: r.value !== null, videos: r.value && videos.length === 0 && isDemo(g.client) ? demoVideos() : videos, used_bytes: r.value?.used ?? 0,
    can_send: g.a.ctx.role === "owner" && !isDemo(g.client),
  };
  return json(body);
}

const side = z.number().int().min(1).max(20_000).nullish();
const Body = z.object({
  mime: z.enum(VIDEO_MIMES), bytes: z.number().int().min(1), label: z.string().transform((s) => s.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").trim()).pipe(z.string().max(LABEL_MAX)).default(""),
  duration: z.number().positive().max(86_400).nullish(), width: side, height: side,
}).strict();

/** Reserves a place and answers with a one-time upload link. The file goes straight to storage, never through this app. */
export async function POST(request: Request, { params }: Ctx) {
  const g = await gate(request, params, { mutate: true, cap: "write_creative", denied: "Your role cannot add videos." });
  if (g instanceof Response) return g;
  const parsed = Body.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Use an MP4 or MOV video." }, 400);
  if (parsed.data.bytes > MAX_VIDEO_BYTES) return json({ error: "The video can be at most 50 MB." }, 413);
  if (!burst.hit(g.client.id)) return json({ error: "Too many videos in a short time. Wait a minute and try again." }, 429);
  const r = await startUpload(createServiceClient(), { tenantId: g.a.ctx.tenantId, clientId: g.client.id, userId: g.a.ctx.userId }, parsed.data);
  return r.ok ? json(r.value, 201, { "cache-control": "no-store" }) : json({ error: r.error }, r.status);
}
