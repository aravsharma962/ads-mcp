import { json } from "@/lib/api";
import { createServiceClient } from "@/lib/supabase/service";
import { createLimiter } from "@/lib/ratelimit";
import { gate } from "@/lib/creative/http";
import { checkImage, readLimited, sniffImage } from "@/lib/creative/image-bytes";
import { imagesOn, monthlyImageCap } from "@/lib/creative/image-provider";
import { checkRoom, imagesThisMonth, imageView, listImages, saveImage } from "@/lib/creative/image-store";
import { MAX_UPLOAD_BYTES, type ImagesResponse } from "@/lib/creative/image-types";
import { z } from "zod";

type Ctx = { params: Promise<{ clientId: string }> };
const burst = createLimiter({ limit: 20, windowMs: 60_000 });

export async function GET(request: Request, { params }: Ctx) {
  const g = await gate(request, params);
  if (g instanceof Response) return g;
  const [list, used] = await Promise.all([listImages(g.a.db, g.a.ctx.tenantId, g.client.id), imagesThisMonth(g.a.db, g.a.ctx.tenantId)]);
  if (!list.ok) return json({ error: list.error }, list.status);
  const body: ImagesResponse = {
    set_up: list.value !== null, images: (list.value ?? []).map(imageView), can_link: g.a.ctx.role === "owner",
    generation: { on: imagesOn(), used, cap: monthlyImageCap() },
  };
  return json(body);
}

const Source = z.enum(["uploaded", "composed"]).default("uploaded");

/** Saves the user's own picture. The body is the file itself; ?source=composed marks one from the ad maker. */
export async function POST(request: Request, { params }: Ctx) {
  const g = await gate(request, params, { mutate: true, cap: "write_creative", denied: "Your role cannot add images." });
  if (g instanceof Response) return g;
  const source = Source.safeParse(new URL(request.url).searchParams.get("source") ?? undefined);
  if (!source.success) return json({ error: "Unknown image type." }, 400);
  if (!burst.hit(g.client.id)) return json({ error: "Too many images in a short time. Wait a minute and try again." }, 429);
  const room = await checkRoom(g.a.db, g.a.ctx.tenantId, g.client.id);
  if (!room.ok) return json({ error: room.error }, room.status);
  const bytes = await readLimited(request, MAX_UPLOAD_BYTES);
  if (!bytes) return json({ error: "The image can be at most 5 MB." }, 413);
  const mime = checkImage(bytes);
  if (!mime) return json({ error: sniffImage(bytes) ? "This picture is damaged or did not arrive completely. Open it, save it again and upload that." : "Use a PNG, JPEG or WebP image." }, 415);
  const r = await saveImage(createServiceClient(), { tenantId: g.a.ctx.tenantId, clientId: g.client.id, userId: g.a.ctx.userId }, { bytes, mime, source: source.data });
  return r.ok ? json({ image: imageView(r.value) }, 201) : json({ error: r.error }, r.status);
}
