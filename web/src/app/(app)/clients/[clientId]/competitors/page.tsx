import CompetitorsView from "@/components/competitors/CompetitorsView";
import { createClient } from "@/lib/supabase/server";
import { requireTenantContext } from "@/lib/tenant";
import { can } from "@/lib/roles/can";

export const metadata = { title: "Competitors" };

export default async function Page({ params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params;
  const ctx = await requireTenantContext(await createClient());
  return <CompetitorsView clientId={clientId} canWrite={can(ctx.role, "write_competitors")} />;
}
