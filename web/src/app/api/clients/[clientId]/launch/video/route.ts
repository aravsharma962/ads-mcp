import { assertSameOrigin } from "@/lib/security/origin";
import { apiContext, getOwnedClient, json, notFound, readJson } from "@/lib/api";
import { createServiceClient } from "@/lib/supabase/service";
import { VideoStep, videoStep } from "@/lib/video/meta";

export const maxDuration = 60;
type Ctx = { params: Promise<{ clientId: string }> };

/** Owner only. Sends a library video to Meta, or asks how far Meta is with it. Creates no ad and spends nothing. */
export async function POST(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  if (a.ctx.role !== "owner") return json({ error: "Only the agency owner can send videos to Meta." }, 403);
  const parsed = VideoStep.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Choose a video and an ad account." }, 400);
  const r = await videoStep(a, createServiceClient(), client, parsed.data);
  return r.ok ? json(r.value) : json({ error: r.error }, r.status);
}
