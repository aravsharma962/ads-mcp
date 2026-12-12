import { apiContext, getOwnedClient, json, notFound } from "@/lib/api";
import { eventBounds, fetchPerformance, hubFailure } from "@/lib/actions/data";
import { validateRange } from "@/lib/performance";
import { computeRevenue } from "@/lib/revenue/analytics";
import { loadEvents } from "@/lib/revenue/store";
import type { RevenueResponse } from "@/lib/revenue/types";

type Ctx = { params: Promise<{ clientId: string }> };

/** Any member can read. Spend comes from the ad platform, outcomes from ENTYLO events; both for the same days. */
export async function GET(request: Request, { params }: Ctx) {
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  const sp = new URL(request.url).searchParams;
  const range = validateRange(sp.get("from"), sp.get("to"));
  if (!range) return json({ error: "Choose valid from and to dates (at most 366 days)." }, 400);

  try {
    const [byCampaign, byAd] = await Promise.all([
      fetchPerformance(a, client, range, "campaign"),
      fetchPerformance(a, client, range, "ad"),
    ]);
    const { events, truncated } = await loadEvents(a.db, client.id, eventBounds(range, client.timezone));
    const currency = byCampaign.currency || client.currency;

    const adToCampaign = new Map<string, string>();
    for (const r of byAd.rows) {
      const adId = r.ad_id ?? r.id;
      if (adId && r.campaign_id) adToCampaign.set(adId, r.campaign_id);
    }
    const campaigns = byCampaign.rows.map((r) => ({ id: r.campaign_id ?? r.id, name: r.name || r.campaign_id || r.id, spend: r.spend }));

    const out = computeRevenue({ currency, campaigns, adToCampaign, events });
    const warnings = [...out.warnings];
    if (byCampaign.accounts === 0) warnings.unshift("No ad account is connected, so spend and costs are not available.");
    if (truncated) warnings.push("There are more events than can be shown for this period. Narrow the dates.");
    const body: RevenueResponse = { ...out, warnings, window: range, ad_account: byCampaign.accounts > 0, truncated };
    return json(body);
  } catch (e) {
    return hubFailure(e);
  }
}
