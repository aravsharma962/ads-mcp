import { NOT_SET_UP, NotSetUpError } from "@/lib/alerts/db";
import { listAlerts, listRules } from "@/lib/alerts/store";
import type { AlertsResponse } from "@/lib/alerts/types";
import { factText } from "@/lib/alerts/text";
import type { Noun } from "@/lib/alerts/rules";
import { resultLabel } from "@/lib/actions/verdicts";
import { apiContext, getOwnedClient, json, notFound } from "@/lib/api";
import { hasBand } from "@/lib/metrics";
import { can } from "@/lib/roles/can";
import { loadTargets } from "@/lib/targets";

type Ctx = { params: Promise<{ clientId: string }> };

/** Everyone in the agency may read the alerts and rules of its own clients. Never calls Meta. */
export async function GET(_req: Request, { params }: Ctx) {
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  const base = {
    can_edit: can(a.ctx.role, "edit_profile"), is_owner: a.ctx.role === "owner", schedule_ready: !!process.env.CRON_SECRET, demo: client.is_demo === true,
    currency: client.currency, noun: resultLabel(client.business_type) as Noun, timezone: client.timezone,
  };
  try {
    const [alerts, rules, targets, snap] = await Promise.all([
      listAlerts(a.db, client.id), listRules(a.db, client.id), loadTargets(a.db, client.id, client.business_type),
      a.db.from("client_snapshots").select("checked_at, problem").eq("client_id", client.id).maybeSingle(),
    ]);
    const s = snap.data as { checked_at: string | null; problem: AlertsResponse["problem"] } | null;
    const target = client.business_type === "ecommerce" ? targets.roas?.min : targets.cpl?.max;
    const body: AlertsResponse = {
      ...base, set_up: true, rules, has_target: hasBand(client.business_type === "ecommerce" ? targets.roas : targets.cpl) && !!target,
      alerts: alerts.map((x) => ({ id: x.id, ad_name: x.ad_name, whole_account: x.ad_id === "", status: x.status, text: factText(x.facts), created_at: x.created_at, closed_by: x.closed_by, proposal: x.proposal, proposal_note: x.proposal_note })),
      checked_at: s?.checked_at ?? null, problem: s?.problem ?? null,
    };
    return json(body);
  } catch (e) {
    if (e instanceof NotSetUpError) return json({ ...base, set_up: false, message: NOT_SET_UP, rules: [], alerts: [], has_target: false, checked_at: null, problem: null } satisfies AlertsResponse);
    return json({ error: "Could not load the alerts." }, 500);
  }
}
