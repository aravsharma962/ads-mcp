import QualityNote from "@/components/revenue/QualityNote";
import TodayView from "@/components/today/TodayView";
import { createClient } from "@/lib/supabase/server";
import { requireTenantContext } from "@/lib/tenant";

export const metadata = { title: "Today" };

export default async function TodayPage({ params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params;
  const ctx = await requireTenantContext(await createClient());
  return <TodayView clientId={clientId} isOwner={ctx.role === "owner"} note={<QualityNote clientId={clientId} />} />;
}
