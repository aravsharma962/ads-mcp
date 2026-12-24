import type { SupabaseClient } from "@supabase/supabase-js";
import { dbError, isMissing, type Result } from "@/lib/creative/http";
import type { AdRow, AdView, PastedAd } from "./adlibrary";

type Db = SupabaseClient;
type Who = { tenantId: string; clientId: string; userId: string | null };

export const adView = (r: AdRow): AdView => ({ id: r.id, library_id: r.library_id, advertiser: r.advertiser, started_on: r.started_on, ad_text: r.ad_text, format: r.format, created_at: r.created_at });

/** Longest running first (a start date that is not known goes last). null = the table does not exist yet. */
export async function listAds(db: Db, tenantId: string, clientId: string, competitorId: string): Promise<Result<AdRow[] | null>> {
  const { data, error } = await db.from("competitor_ads").select("*").eq("tenant_id", tenantId).eq("client_id", clientId).eq("competitor_id", competitorId).limit(1000);
  if (error) return isMissing(error) ? { ok: true, value: null } : dbError(error);
  return { ok: true, value: ((data ?? []) as AdRow[]).sort((a, b) => ((a.started_on ?? "9999") < (b.started_on ?? "9999") ? -1 : 1)) };
}

/** Saves ads that are not there yet. The database's unique key settles two people pasting at once. */
export async function insertAds(svc: Db, who: Who, competitorId: string, ads: PastedAd[]): Promise<Result<{ added: number; known: number }>> {
  const now = new Date().toISOString();
  let added = 0, known = 0;
  for (const a of ads) {
    const { error } = await svc.from("competitor_ads").insert({ ...a, tenant_id: who.tenantId, client_id: who.clientId, competitor_id: competitorId, created_by: who.userId, created_at: now });
    if (!error) added++;
    else if (error.code === "23505") known++;
    else return dbError(error);
  }
  return { ok: true, value: { added, known } };
}
