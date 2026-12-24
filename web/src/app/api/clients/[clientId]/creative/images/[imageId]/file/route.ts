import { json } from "@/lib/api";
import { createServiceClient } from "@/lib/supabase/service";
import { imageGate } from "@/lib/creative/image-gate";
import { readImage } from "@/lib/creative/image-store";

type Ctx = { params: Promise<{ clientId: string; imageId: string }> };

/** The picture itself, for signed-in members of the agency only. */
export async function GET(request: Request, { params }: Ctx) {
  const g = await imageGate(request, params, {});
  if (g instanceof Response) return g;
  const file = await readImage(createServiceClient(), g.image);
  if (!file) return json({ error: "Could not load the image right now." }, 502);
  return new Response(file.stream(), {
    headers: {
      "content-type": g.image.mime, "x-content-type-options": "nosniff", "content-disposition": "inline",
      "content-security-policy": "default-src 'none'; sandbox", "cache-control": "private, max-age=300", vary: "Cookie",
    },
  });
}
