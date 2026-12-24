import { assertSameOrigin } from "@/lib/security/origin";
import { apiContext, json } from "@/lib/api";
import { createDemoClient, removeDemoClient } from "@/lib/demo/client";
import { createServiceClient } from "@/lib/supabase/service";

async function owner(request: Request) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  return a.ctx.role === "owner" ? a : json({ error: "Only the agency owner can add or remove the demo client." }, 403);
}

/** Owner only. Adds the agency's demo client, or answers with the one that is already there. Takes no input. */
export async function POST(request: Request) {
  const a = await owner(request);
  if (a instanceof Response) return a;
  const r = await createDemoClient(createServiceClient(), a.ctx.tenantId);
  return r.ok ? json({ id: r.id }, r.created ? 201 : 200) : json({ error: r.error }, r.status);
}

/** Owner only. Removes the agency's demo client. Takes no input, so no other client can be named. */
export async function DELETE(request: Request) {
  const a = await owner(request);
  if (a instanceof Response) return a;
  const r = await removeDemoClient(createServiceClient(), a.ctx.tenantId);
  return r.ok ? json({ ok: true }) : json({ error: r.error }, r.status);
}
