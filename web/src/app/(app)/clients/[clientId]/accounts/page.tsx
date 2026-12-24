import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { requireTenantContext } from "@/lib/tenant";
import { getOwnedClient } from "@/lib/api";
import { isNotice } from "@/lib/google/notices";
import AccountsManager from "@/components/AccountsManager";
import GoogleAccounts from "@/components/google/GoogleAccounts";

type Props = { params: Promise<{ clientId: string }>; searchParams: Promise<{ google?: string | string[] }> };

export default async function AccountsPage({ params, searchParams }: Props) {
  const { clientId } = await params;
  const db = await createClient();
  const ctx = await requireTenantContext(db);
  const client = await getOwnedClient(db, ctx.tenantId, clientId);
  if (!client) notFound();
  if (client.is_demo) {
    return <p className="max-w-xl text-gray-700">The demo client has no ad account, so nothing here can reach Meta or Google. To connect a real account, add a client on the Clients page and open its Accounts page.</p>;
  }
  const { data } = await db.from("client_accounts").select("external_id").eq("client_id", client.id).eq("platform", "meta");
  const ids = ((data ?? []) as { external_id: string }[]).map((r) => r.external_id);
  const notice = (await searchParams).google;
  return (
    <div className="space-y-12">
      <AccountsManager clientId={client.id} currency={client.currency} initial={ids} canEdit={ctx.role === "owner"} />
      <GoogleAccounts clientId={client.id} currency={client.currency} notice={isNotice(notice) ? notice : null} />
    </div>
  );
}
