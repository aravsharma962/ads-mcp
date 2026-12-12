import type { SupabaseClient } from "@supabase/supabase-js";
import { getPlan } from "./plans";
import { listAccountIds } from "./usage";

/** Plan limits only apply when the platform sets PLAN_ENFORCEMENT to exactly "1". Until then nothing changes. */
export const planEnforced = (): boolean => process.env.PLAN_ENFORCEMENT === "1";

export type LimitCheck = { ok: true } | { ok: false; status: 409 | 503; error: string };

/**
 * May this tenant connect one more ad account? With enforcement off this returns ok without touching the database.
 * With it on, an unreadable plan or usage is a refusal (503), never a silent allow.
 */
export async function checkAccountLimit(db: SupabaseClient, tenantId: string, externalId?: string): Promise<LimitCheck> {
  if (!planEnforced()) return { ok: true };
  try {
    const plan = await getPlan(db, tenantId);
    if (plan.status === "cancelled") return { ok: false, status: 409, error: "Your subscription is cancelled, so new ad accounts cannot be connected. Contact the platform admin to reactivate your plan." };
    const used = await listAccountIds(db, tenantId);
    if (externalId && used.has(externalId)) return { ok: true };
    const max = plan.limits.ad_accounts;
    if (used.size >= max) {
      return { ok: false, status: 409, error: `Your ${plan.name} plan allows ${max} ad account${max === 1 ? "" : "s"} and ${used.size === 1 ? "1 is" : `${used.size} are`} already connected. Upgrade your plan to connect more.` };
    }
    return { ok: true };
  } catch {
    return { ok: false, status: 503, error: "Could not check your plan limit right now. Try again in a moment." };
  }
}
