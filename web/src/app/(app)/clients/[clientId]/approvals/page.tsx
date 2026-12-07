import ApprovalsView from "@/components/approvals/ApprovalsView";
import { createClient } from "@/lib/supabase/server";
import { requireTenantContext } from "@/lib/tenant";

export const metadata = { title: "Approvals" };

export default async function Page({ params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params;
  const ctx = await requireTenantContext(await createClient());
  return <ApprovalsView clientId={clientId} isOwner={ctx.role === "owner"} />;
}
