import RevenueView from "@/components/revenue/RevenueView";
import { createClient } from "@/lib/supabase/server";
import { requireTenantContext } from "@/lib/tenant";
import { can } from "@/lib/roles/can";

export const metadata = { title: "Revenue" };

export default async function Page({ params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params;
  const ctx = await requireTenantContext(await createClient());
  return <RevenueView clientId={clientId} isOwner={can(ctx.role, "manage_revenue")} />;
}
