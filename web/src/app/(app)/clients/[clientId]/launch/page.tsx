import { notFound } from "next/navigation";
import LaunchView from "@/components/launch/LaunchView";
import { getOwnedClient } from "@/lib/api";
import { isDemo } from "@/lib/demo/guard";
import { clientTexts, looksLikeClinic, looksLikeProperty } from "@/lib/launch/property";
import { getLatestProfile } from "@/lib/profile/store";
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
  const about = clientTexts(client.name, await getLatestProfile(db, ctx.tenantId, client.id));
  const type = client.business_type;
  const targets = await loadTargets(db, client.id, type);
  const plan = type === "ecommerce"
    ? { noun: "sale", target: null, objective: "OUTCOME_SALES" as const }
    : { noun: type === "saas_b2b" ? "signup" : "lead", target: targets.cpl?.max ?? null, objective: "OUTCOME_LEADS" as const };
  const view = <LaunchView clientId={client.id} isOwner={ctx.role === "owner"} plan={plan} property={looksLikeProperty(about)} clinic={looksLikeClinic(about)} />;
  if (!isDemo(client)) return view;
  return (
    <>
      <p role="note" className="mb-6 max-w-[58ch] bg-marker-soft p-4">You can try the planner here, but a demo client cannot create campaigns. That needs a real client with a connected ad account.</p>
      {view}
    </>
  );
}
