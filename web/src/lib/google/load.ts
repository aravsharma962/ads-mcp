import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { json, type ClientRow } from "@/lib/api";
import { computeWindows, fetchPerformance, todayIn } from "@/lib/actions/data";
import { parseActionRules } from "@/lib/actions/rules";
import { resultCount } from "@/lib/actions/verdicts";
import { DemoBlockedError, assertNotDemo, isDemo } from "@/lib/demo/guard";
import { HubError, callTool } from "@/lib/hub";
import { loadTargets } from "@/lib/targets";
import { buildGoogle, readCampaigns, readTerms, side } from "./build";
import { demoGoogle } from "./demo";
import { NotSetUpError, googleIds } from "./store";
import type { GoogleResults, PickableAccount, Side } from "./types";

type A = { ctx: { tenantId: string }; db: SupabaseClient };
type Range = { from: string; to: string };

/** The only door to the hub's Google tools. All of them read; a demo client never gets through. */
export async function googleTool(tenantId: string, client: ClientRow, tool: string, args: Record<string, unknown> = {}): Promise<any> {
  assertNotDemo(client);
  return callTool(tenantId, `google_${tool}`, args);
}

/** The hub's own sentences are written for people. Anything else becomes the fallback. */
export function googleFailure(e: unknown, fallback: string): Response {
  if (e instanceof NotSetUpError) return json({ error: e.message }, 503);
  if (e instanceof DemoBlockedError) return json({ error: e.message }, 409);
  if (e instanceof HubError && e.status === 200) return json({ error: e.message }, 409);
  return json({ error: fallback }, 502);
}

export type FoundAccount = Omit<PickableAccount, "linked" | "currency_ok"> & { login_customer_id: string | null };
const TEN = /^\d{10}$/;
export async function findAccounts(tenantId: string, client: ClientRow): Promise<{ accounts: FoundAccount[]; incomplete: boolean }> {
  const r = await googleTool(tenantId, client, "list_accounts");
  const accounts = (Array.isArray(r?.accounts) ? r.accounts : []).flatMap((a: any): FoundAccount[] => (TEN.test(a?.customer_id) ? [{
    customer_id: a.customer_id, name: String(a.name || a.customer_id).slice(0, 200), currency: String(a.currency ?? "").toUpperCase(), test: a.test === true,
    login_customer_id: TEN.test(a.login_customer_id) ? a.login_customer_id : null,
  }] : []));
  return { accounts, incomplete: r?.truncated === true || (typeof r?.unreadable === "number" && r.unreadable > 0) };
}

async function readLevel(a: A, client: ClientRow, ids: string[], range: Range, level: "campaign" | "search_term"): Promise<{ rows: unknown[]; cut: boolean }> {
  const all = await Promise.all(ids.map((customer_id) => googleTool(a.ctx.tenantId, client, "ads_insights", { customer_id, date_from: range.from, date_to: range.to, level })));
  // Currencies are checked when an account is linked; an account that changed since must not be added up.
  if (all.some((r) => typeof r?.currency === "string" && r.currency !== client.currency)) throw new HubError(200, `A linked Google Ads account does not use ${client.currency}. Remove it on the Accounts page.`);
  return { rows: all.flatMap((r) => (Array.isArray(r?.rows) ? r.rows : [])), cut: all.some((r) => r?.truncated === true) };
}

async function metaSide(a: A, client: ClientRow, range: Range): Promise<{ meta: Side | null; failed: boolean }> {
  try {
    const p = await fetchPerformance(a, client, range, "campaign");
    if (p.accounts === 0) return { meta: null, failed: false };
    return { meta: side(p.rows.reduce((s, r) => s + r.spend, 0), p.rows.reduce((s, r) => s + resultCount(r, client.business_type), 0)), failed: false };
  } catch {
    return { meta: null, failed: true };       // Google's numbers are still worth showing
  }
}

/** Null when the client has no Google account. Throws when Google cannot be read: partial totals are never shown. */
export async function loadGoogle(a: A, client: ClientRow, range: Range): Promise<GoogleResults | null> {
  const demo = isDemo(client);
  const ids = demo ? [] : await googleIds(a.db, client.id);
  if (!demo && ids.length === 0) return null;
  const made = demo ? demoGoogle(range, todayIn(client.timezone)) : null;
  const [targets, meta, campaigns, terms] = await Promise.all([
    loadTargets(a.db, client.id, client.business_type), metaSide(a, client, range),
    made ? { rows: made.campaigns, cut: false } : readLevel(a, client, ids, range, "campaign"),
    made ? { rows: made.terms, cut: false } : readLevel(a, client, ids, range, "search_term"),
  ]);
  return buildGoogle({
    type: client.business_type, targets, currency: client.currency, range, campaigns: readCampaigns(campaigns.rows), terms: readTerms(terms.rows),
    meta: meta.meta, metaFailed: meta.failed, cutOff: campaigns.cut || terms.cut, demo,
  });
}

/** Google's totals for the report's days. "failed" keeps the report usable and says so to the agency. */
export async function googleForReport(a: A, client: ClientRow): Promise<Side | "failed" | null> {
  const range = computeWindows(parseActionRules(client.action_rules).window_days, todayIn(client.timezone)).recent;
  try {
    let rows;
    if (isDemo(client)) rows = demoGoogle(range, todayIn(client.timezone)).campaigns;
    else {
      const ids = await googleIds(a.db, client.id);
      if (ids.length === 0) return null;
      rows = readCampaigns((await readLevel(a, client, ids, range, "campaign")).rows);
    }
    return side(rows.reduce((s, r) => s + r.spend, 0), rows.reduce((s, r) => s + r.conversions, 0));
  } catch {
    return "failed";
  }
}
