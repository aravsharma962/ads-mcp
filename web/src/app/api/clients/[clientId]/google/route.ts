import { apiContext, getOwnedClient, json, notFound } from "@/lib/api";
import { isDemo } from "@/lib/demo/guard";
import { googleFailure, googleTool } from "@/lib/google/load";
import { NotSetUpError, connectedAt, linkedAccounts } from "@/lib/google/store";
import type { GoogleStatus } from "@/lib/google/types";
import { createServiceClient } from "@/lib/supabase/service";

type Ctx = { params: Promise<{ clientId: string }> };

/** Any member: is Google Ads connected, and which accounts belong to this client. */
export async function GET(_req: Request, { params }: Ctx) {
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  const none: GoogleStatus = { set_up: false, configured: null, connected: false, connected_at: null, can_manage: a.ctx.role === "owner", accounts: [] };
  if (isDemo(client)) return json({ ...none, set_up: true, configured: true, connected: true, can_manage: false, accounts: [{ customer_id: "demo", name: "Demo dental clinic", currency: client.currency }], demo: true });
  try {
    const [since, accounts] = await Promise.all([connectedAt(createServiceClient(), a.ctx.tenantId), linkedAccounts(a.db, client.id)]);
    // Only somebody who could press Connect needs to know if the platform has the Google keys. Null: could not ask.
    const configured = since ? true : a.ctx.role === "owner"
      ? await googleTool(a.ctx.tenantId, client, "status").then((r) => r?.configured === true, () => null) : null;
    return json({ ...none, set_up: true, configured, connected: since !== null, connected_at: since, accounts });
  } catch (e) {
    if (e instanceof NotSetUpError) return json(none);
    return googleFailure(e, "Could not load the Google Ads connection.");
  }
}
