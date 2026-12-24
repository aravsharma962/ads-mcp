import { json, notFound, UUID_RE } from "@/lib/api";
import type { Guarded } from "@/lib/experiments/http";
import { gate } from "./http";
import { getImage, type ImageRow } from "./image-store";

/** `gate`, then the image itself. Another client's, an unknown and a removed image are all a 404. */
export async function imageGate(request: Request, params: Promise<{ clientId: string; imageId: string }>, opts: Parameters<typeof gate>[2]): Promise<(Guarded & { image: ImageRow }) | Response> {
  const g = await gate(request, params, opts);
  if (g instanceof Response) return g;
  const { imageId } = await params;
  if (!UUID_RE.test(imageId)) return notFound();
  const r = await getImage(g.a.db, g.a.ctx.tenantId, g.client.id, imageId);
  if (!r.ok) return json({ error: r.error }, r.status);
  return r.value ? { ...g, image: r.value } : notFound();
}
