import LaunchView from "@/components/launch/LaunchView";
import { createClient } from "@/lib/supabase/server";
import { requireTenantContext } from "@/lib/tenant";

export const metadata = { title: "Launch" };

export default async function Page({ params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params;
  const ctx = await requireTenantContext(await createClient());
  return <LaunchView clientId={clientId} isOwner={ctx.role === "owner"} />;
}
