import AutopilotView from "@/components/autopilot/AutopilotView";
import RecommendationsPanel from "@/components/autopilot/RecommendationsPanel";
import { createClient } from "@/lib/supabase/server";
import { requireTenantContext } from "@/lib/tenant";

export const metadata = { title: "Autopilot" };

export default async function Page({ params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params;
  const ctx = await requireTenantContext(await createClient());
  return (
    <>
      <AutopilotView clientId={clientId} isOwner={ctx.role === "owner"} />
      <RecommendationsPanel clientId={clientId} isOwner={ctx.role === "owner"} />
    </>
  );
}
