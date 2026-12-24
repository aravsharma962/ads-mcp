import { json } from "@/lib/api";
import { createServiceClient } from "@/lib/supabase/service";
import { imageGate } from "@/lib/creative/image-gate";
import { publicLink } from "@/lib/creative/image-store";
import { LINK_HOURS } from "@/lib/creative/image-types";

type Ctx = { params: Promise<{ clientId: string; imageId: string }> };

/** Makes a link that anyone can open for a day, so Meta can fetch the picture. Owner only, like everything that goes to Meta. */
export async function POST(request: Request, { params }: Ctx) {
  const g = await imageGate(request, params, { mutate: true, cap: "approve", denied: "Only the agency owner can make a link for Meta." });
  if (g instanceof Response) return g;
  const url = await publicLink(createServiceClient(), g.image);
  if (!url) return json({ error: "Could not make the link. Try again." }, 502);
  return json({ url, expires_at: new Date(Date.now() + LINK_HOURS * 3_600_000).toISOString() }, 201, { "cache-control": "no-store" });
}
