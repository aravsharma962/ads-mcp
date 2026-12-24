import { assertSameOrigin } from "@/lib/security/origin";
import { apiContext, getOwnedClient, json, notFound } from "@/lib/api";
import { can } from "@/lib/roles/can";
import { createServiceClient } from "@/lib/supabase/service";
import { capiEnabled, sendQueued } from "@/lib/revenue/meta-feedback";

type Ctx = { params: Promise<{ clientId: string }> };
export const maxDuration = 60;

/** Owner only: sends what is waiting for this client now. */
export async function POST(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  if (!can(a.ctx.role, "manage_revenue")) return json({ error: "Only the agency owner can send results to Meta." }, 403);
  if (!capiEnabled()) return json({ error: "Sending lead results to Meta is not switched on for this platform yet." }, 409);
  try {
    return json(await sendQueued(createServiceClient(), a.ctx.tenantId, client.id));
  } catch {
    return json({ error: "Could not finish sending. Try again in a moment." }, 500);
  }
}
