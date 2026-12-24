import { notFound } from "next/navigation";
import LaunchView from "@/components/launch/LaunchView";
import { getOwnedClient } from "@/lib/api";
import { createClient } from "@/lib/supabase/server";
import { loadTargets } from "@/lib/targets";
import { requireTenantContext } from "@/lib/tenant";

export const metadata = { title: "New campaign" };

export default async function Page({ params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params;
  const db = await createClient();
  const ctx = await requireTenantContext(db);
  const client = await getOwnedClient(db, ctx.tenantId, clientId);
  if (!client) notFound();
  const type = client.business_type;
  const targets = await loadTargets(db, client.id, type);
  const plan = type === "ecommerce"
    ? { noun: "sale", target: null, objective: "OUTCOME_SALES" as const }
    : { noun: type === "saas_b2b" ? "signup" : "lead", target: targets.cpl?.max ?? null, objective: "OUTCOME_LEADS" as const };
  return <LaunchView clientId={client.id} isOwner={ctx.role === "owner"} plan={plan} />;
}
