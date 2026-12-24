import { NOT_SET_UP, NotSetUpError } from "@/lib/alerts/db";
import { apiContext, getOwnedClient, json, notFound } from "@/lib/api";
import { checkNow } from "@/lib/overview/checks";
import { PROBLEM_TEXT } from "@/lib/overview/types";
import { can } from "@/lib/roles/can";
import { assertSameOrigin } from "@/lib/security/origin";
import { createServiceClient } from "@/lib/supabase/service";

export const maxDuration = 60;
type Ctx = { params: Promise<{ clientId: string }> };

/** Owner or manager. Reads one client's numbers now and applies its rules. Changes nothing in Meta. */
export async function POST(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  if (!can(a.ctx.role, "edit_profile")) return json({ error: "Only an owner or manager can start a check." }, 403);
  try {
    const r = await checkNow(createServiceClient(), client);
    if (!r) return json({ error: "This client was checked in the last 5 minutes. Try again shortly." }, 429);
    if (!r.ok) return json({ error: PROBLEM_TEXT[r.problem ?? "read_failed"] }, 502);
    return json({ ok: true, new_alerts: r.new_alerts, proposals: r.proposals });
  } catch (e) {
    return e instanceof NotSetUpError ? json({ error: NOT_SET_UP }, 503) : json({ error: "Could not check this client. Try again in a moment." }, 500);
  }
}
