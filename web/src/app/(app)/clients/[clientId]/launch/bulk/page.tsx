import { notFound } from "next/navigation";
import BulkView from "@/components/bulk/BulkView";
import { getOwnedClient } from "@/lib/api";
import { isDemo } from "@/lib/demo/guard";
import { clientTexts, looksLikeClinic, looksLikeProperty } from "@/lib/launch/property";
import { getLatestProfile } from "@/lib/profile/store";
import { createClient } from "@/lib/supabase/server";
import { loadTargets } from "@/lib/targets";
import { requireTenantContext } from "@/lib/tenant";

export const metadata = { title: "Bulk ads" };

export default async function Page({ params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params;
  const db = await createClient();
  const ctx = await requireTenantContext(db);
  const client = await getOwnedClient(db, ctx.tenantId, clientId);
  if (!client) notFound();
  const type = client.business_type;
  const [profile, targets] = await Promise.all([getLatestProfile(db, ctx.tenantId, client.id), loadTargets(db, client.id, type)]);
  const about = clientTexts(client.name, profile);
  const plan = type === "ecommerce"
    ? { noun: "sale", target: null, objective: "OUTCOME_SALES" as const }
    : { noun: type === "saas_b2b" ? "signup" : "lead", target: targets.cpl?.max ?? null, objective: "OUTCOME_LEADS" as const };
  return <BulkView clientId={client.id} isOwner={ctx.role === "owner"} plan={plan} property={looksLikeProperty(about)} clinic={looksLikeClinic(about)} demo={isDemo(client)} />;
}
