import type { SupabaseClient } from "@supabase/supabase-js";
import type { ClientRow } from "@/lib/api";
import { eventBounds, loadActionsData } from "@/lib/actions/data";
import { buildReport } from "@/lib/actions/report";
import type { ReportResponse } from "@/lib/actions/types";
import { googleForReport } from "@/lib/google/load";
import { brandingOrNull } from "./branding";
import { loadChanges } from "./changes";

/** The live report: used by the Report page and, once, when a share link is made. Throws on hub failure. */
export async function loadReport(a: { ctx: { tenantId: string }; db: SupabaseClient }, client: ClientRow): Promise<ReportResponse> {
  const [d, google] = await Promise.all([loadActionsData(a, client), googleForReport(a, client)]);
  const [branding, changes] = await Promise.all([
    brandingOrNull(a.db, a.ctx.tenantId),
    loadChanges(a.db, client.id, eventBounds(d.windows.recent, client.timezone)),
  ]);
  const report = buildReport({
    clientName: client.name, type: client.business_type, currency: d.currency, windows: d.windows,
    recentTotals: d.recent.totals, previousTotals: d.previous.totals, actions: d.actions, targets: d.targets, adAccount: d.adAccount,
  });
  return { ...report, ad_account: d.adAccount, branding, changes, ...(google === "failed" ? { google_failed: true } : google ? { google } : {}) };
}
