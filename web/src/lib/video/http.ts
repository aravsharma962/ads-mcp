import { json, notFound } from "@/lib/api";
import { gate } from "@/lib/creative/http";
import type { Guarded } from "@/lib/experiments/http";
import { getVideo, type VideoRow } from "./store";

/** `gate`, then the video itself. Another client's, an unknown and a removed video are all a 404. */
export async function videoGate(request: Request, params: Promise<{ clientId: string; videoId: string }>, opts: Parameters<typeof gate>[2]): Promise<(Guarded & { video: VideoRow }) | Response> {
  const g = await gate(request, params, opts);
  if (g instanceof Response) return g;
  const r = await getVideo(g.a.db, g.a.ctx.tenantId, g.client.id, (await params).videoId);
  if (!r.ok) return json({ error: r.error }, r.status);
  return r.value ? { ...g, video: r.value } : notFound();
}
