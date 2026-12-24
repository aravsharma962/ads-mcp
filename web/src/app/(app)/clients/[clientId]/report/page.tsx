import ReportView from "@/components/actions/ReportView";
import DailySummaries from "@/components/reports/DailySummaries";
import { createClient } from "@/lib/supabase/server";
import { requireTenantContext } from "@/lib/tenant";

export const metadata = { title: "Report" };

export default async function Page({ params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params;
  const ctx = await requireTenantContext(await createClient());
  return (
    <div className="max-w-3xl space-y-14">
      <ReportView clientId={clientId} isOwner={ctx.role === "owner"} />
      <DailySummaries clientId={clientId} />
    </div>
  );
}
