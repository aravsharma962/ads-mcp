import { z } from "zod";
import { json, readJson } from "@/lib/api";
import { createServiceClient } from "@/lib/supabase/service";
import { createLimiter } from "@/lib/ratelimit";
import { gate } from "@/lib/creative/http";
import { checkImage } from "@/lib/creative/image-bytes";
import { buildImagePrompt, checkImagePrompt, IMAGE_PROMPT_MAX, IMAGE_PROMPT_MIN } from "@/lib/creative/image-policy";
import { generateImage, ImageRefusedError, imagesOn, monthlyImageCap } from "@/lib/creative/image-provider";
import { checkRoom, imageView, releaseImage, reserveImage, saveImage } from "@/lib/creative/image-store";
import { IMAGE_SHAPES } from "@/lib/creative/image-types";

export const maxDuration = 120;
type Ctx = { params: Promise<{ clientId: string }> };
const burst = createLimiter({ limit: 4, windowMs: 60_000 });
const Body = z.object({ prompt: z.string().trim().min(IMAGE_PROMPT_MIN).max(IMAGE_PROMPT_MAX), shape: z.enum(IMAGE_SHAPES).default("square") }).strict();

/** One AI picture, counted against the agency's monthly allowance before the paid call is made. */
export async function POST(request: Request, { params }: Ctx) {
  const g = await gate(request, params, { mutate: true, cap: "write_creative", denied: "Your role cannot make images." });
  if (g instanceof Response) return g;
  const parsed = Body.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: `Describe the picture in ${IMAGE_PROMPT_MIN} to ${IMAGE_PROMPT_MAX} characters.` }, 400);
  const check = checkImagePrompt(parsed.data.prompt);
  if (!check.ok) return json({ error: check.reasons.join(" ") }, 422);
  if (!imagesOn()) return json({ error: "Making images with AI is switched off. You can upload your own picture." }, 409);
  const { tenantId, userId } = g.a.ctx;
  const room = await checkRoom(g.a.db, tenantId, g.client.id);
  if (!room.ok) return json({ error: room.error }, room.status);
  if (!burst.hit(g.client.id)) return json({ error: "Too many images in a short time. Wait a minute and try again." }, 429);

  const svc = createServiceClient(), cap = monthlyImageCap();
  const taken = await reserveImage(svc, tenantId, cap);
  if (!taken.ok) return json({ error: taken.error }, taken.status);
  if (taken.value === null) return json({ error: `Your agency has used its ${cap} AI images for this month. You can still upload pictures.` }, 429);

  let bytes: Uint8Array;
  try {
    bytes = await generateImage(buildImagePrompt(parsed.data.prompt), parsed.data.shape);
  } catch (e) {
    if (e instanceof ImageRefusedError) {
      await releaseImage(svc, tenantId, taken.value);
      return json({ error: e.message }, 502);
    }
    // It may have been charged, so it stays counted.
    return json({ error: "The image service did not finish. This try still counts towards the monthly limit." }, 502);
  }
  const mime = checkImage(bytes);
  if (!mime) return json({ error: "The image service returned something that is not a picture. Try again." }, 502);
  const r = await saveImage(svc, { tenantId, clientId: g.client.id, userId }, { bytes, mime, source: "generated", prompt: parsed.data.prompt });
  return r.ok ? json({ image: imageView(r.value) }, 201) : json({ error: r.error }, r.status);
}
