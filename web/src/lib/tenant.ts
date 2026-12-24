import { cache } from "react";
import { redirect } from "next/navigation";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { ROLES, type AnyRole } from "@/lib/roles/can";

/** Stored role. Owner-only checks elsewhere compare against "owner", so new roles never gain owner powers. */
export type Role = AnyRole;
export type TenantContext = { userId: string; tenantId: string; role: Role };

export class NoTenantError extends Error {
  constructor() {
    super("Your account is not linked to an agency. Contact your agency owner.");
    this.name = "NoTenantError";
  }
}

/** Reads the caller's membership. The tenant comes only from this row. */
export async function getMembership(
  supabase: Pick<SupabaseClient, "from">,
  userId: string,
): Promise<{ tenantId: string; role: Role } | null> {
  const { data } = await supabase
    .from("memberships")
    .select("tenant_id, role")
    .eq("user_id", userId)
    .maybeSingle();
  if (!data) return null;
  const row = data as { tenant_id: string; role: string };
  if (typeof row.role !== "string" || !(ROLES as readonly string[]).includes(row.role)) return null;
  return { tenantId: row.tenant_id, role: row.role as Role };
}

/** Returns null when there is no verified session; throws NoTenantError without membership. */
export async function resolveTenantContext(
  supabase: Pick<SupabaseClient, "from" | "auth">,
): Promise<TenantContext | null> {
  const { data } = await supabase.auth.getUser();
  const user = data?.user;
  if (!user) return null;
  const m = await getMembership(supabase, user.id);
  if (!m) throw new NoTenantError();
  return { userId: user.id, tenantId: m.tenantId, role: m.role };
}

/** One page load asks once, however many layouts and parts need the answer. Never shared between requests. */
const tenantOncePerPage = cache(resolveTenantContext);

/** For pages and layouts: redirects to /login when signed out. */
export async function requireTenantContext(
  supabase?: Pick<SupabaseClient, "from" | "auth">,
): Promise<TenantContext> {
  const sb = supabase ?? (await createClient());
  const ctx = await tenantOncePerPage(sb);
  if (!ctx) redirect("/login");
  return ctx;
}
