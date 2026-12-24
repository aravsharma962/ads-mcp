import type { SupabaseClient } from "@supabase/supabase-js";
import type { ReportBranding } from "@/lib/actions/types";
import { safeAccent } from "./colour";
import { check } from "./db";
import { LOGO_MIMES } from "./logo";

export type BrandingRow = { display_name: string | null; accent: string | null; logo_mime: string | null; logo_base64: string | null; contact_line: string | null };

export async function loadBrandingRow(db: SupabaseClient, tenantId: string): Promise<BrandingRow | null> {
  const { data, error } = await db.from("report_branding").select("display_name, accent, logo_mime, logo_base64, contact_line").eq("tenant_id", tenantId).maybeSingle();
  check(error, "Could not load the report branding.");
  return (data as BrandingRow | null) ?? null;
}

const logoUri = (r: BrandingRow): string | null =>
  r.logo_base64 && (LOGO_MIMES as readonly string[]).includes(r.logo_mime ?? "") ? `data:${r.logo_mime};base64,${r.logo_base64}` : null;

export function toBranding(r: BrandingRow | null): ReportBranding | null {
  return r ? { name: r.display_name || null, accent: safeAccent(r.accent), logo: logoUri(r), contact: r.contact_line || null } : null;
}

/** For reports: a branding problem (or a migration that was not run) must never stop the report itself. */
export async function brandingOrNull(db: SupabaseClient, tenantId: string): Promise<ReportBranding | null> {
  try { return toBranding(await loadBrandingRow(db, tenantId)); } catch { return null; }
}

/** Service role only; the caller has checked the owner. Fields left out keep their value. */
export async function saveBranding(svc: SupabaseClient, tenantId: string, patch: Partial<BrandingRow>): Promise<void> {
  const { error } = await svc.from("report_branding").upsert({ tenant_id: tenantId, ...patch, updated_at: new Date().toISOString() }, { onConflict: "tenant_id" });
  check(error, "Could not save the report branding.");
}
