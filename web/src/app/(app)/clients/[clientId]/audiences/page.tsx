import AudiencesView from "@/components/audiences/AudiencesView";
import { createClient } from "@/lib/supabase/server";
import { requireTenantContext } from "@/lib/tenant";

export const metadata = { title: "Audiences" };

export default async function Page({ params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params;
  const ctx = await requireTenantContext(await createClient());
  return <AudiencesView clientId={clientId} isOwner={ctx.role === "owner"} />;
}
