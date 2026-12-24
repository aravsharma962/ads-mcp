import RevenueView from "@/components/revenue/RevenueView";
import QualityPanel from "@/components/revenue/QualityPanel";
import MetaFeedbackPanel from "@/components/revenue/MetaFeedbackPanel";
import { createClient } from "@/lib/supabase/server";
import { requireTenantContext } from "@/lib/tenant";
import { can } from "@/lib/roles/can";

export const metadata = { title: "Revenue" };

export default async function Page({ params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params;
  const ctx = await requireTenantContext(await createClient());
  const isOwner = can(ctx.role, "manage_revenue");
  return (
    <div className="space-y-10">
      <RevenueView clientId={clientId} isOwner={isOwner} />
      <QualityPanel clientId={clientId} />
      {isOwner && <MetaFeedbackPanel clientId={clientId} />}
    </div>
  );
}
