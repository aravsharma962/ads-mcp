import CreativeStudio from "@/components/creative/CreativeStudio";
import { createClient } from "@/lib/supabase/server";
import { requireTenantContext } from "@/lib/tenant";
import { can } from "@/lib/roles/can";

export const metadata = { title: "Creative" };

export default async function Page({ params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params;
  const ctx = await requireTenantContext(await createClient());
  return <CreativeStudio clientId={clientId} canWrite={can(ctx.role, "write_creative")} canApprove={can(ctx.role, "edit_profile")} />;
}
