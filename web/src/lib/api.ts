import { cache } from "react";
import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { normalizeBusinessType, type BusinessType } from "@/lib/metrics";
import { rememberDemo } from "@/lib/demo/guard";
import { NoTenantError, resolveTenantContext, type TenantContext } from "@/lib/tenant";

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function json(data: unknown, status = 200, headers?: Record<string, string>) {
  return NextResponse.json(data, { status, headers });
}
export const notFound = () => json({ error: "Not found." }, 404);

export type Api = { ctx: TenantContext; db: SupabaseClient };

/** Resolves the tenant from the verified session only. Returns a Response on failure. */
export async function apiContext(): Promise<Api | Response> {
  const db = (await createClient()) as unknown as SupabaseClient;
  try {
    const ctx = await resolveTenantContext(db);
    if (!ctx) return json({ error: "Sign in required." }, 401);
    return { ctx, db };
  } catch (e) {
    if (e instanceof NoTenantError) return json({ error: e.message }, 403);
    throw e;
  }
}

export type ClientRow = {
  id: string;
  tenant_id: string;
  name: string;
  currency: string;
  timezone: string;
  roas_source: string;
  business_type: BusinessType;
  action_rules?: unknown;
  /** Made-up data, never connected to Meta. Absent until migration 017 has been run. */
  is_demo?: boolean;
  created_at?: string;
};

/** Tenant-scoped client lookup. A foreign or unknown id is indistinguishable: null. Asked once per page load. */
export const getOwnedClient = cache(async (db: SupabaseClient, tenantId: string, clientId: string): Promise<ClientRow | null> => {
  if (!UUID_RE.test(clientId)) return null;
  const { data } = await db.from("clients").select("*").eq("id", clientId).eq("tenant_id", tenantId).maybeSingle();
  if (!data) return null;
  rememberDemo(data as ClientRow);
  // The type is read from this tenant-checked row only; a missing or unknown value means e-commerce.
  return { ...(data as ClientRow), business_type: normalizeBusinessType((data as { business_type?: unknown }).business_type) };
});

export async function readJson(request: Request): Promise<unknown | undefined> {
  try {
    return await request.json();
  } catch {
    return undefined;
  }
}
