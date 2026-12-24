import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { requireTenantContext } from "@/lib/tenant";
import { getOwnedClient } from "@/lib/api";
import ClientNav from "@/components/nav/ClientNav";

export default async function ClientLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ clientId: string }>;
}) {
  const { clientId } = await params;
  const db = await createClient();
  const ctx = await requireTenantContext(db);
  const client = await getOwnedClient(db, ctx.tenantId, clientId);
  if (!client) notFound();
  return (
    <div>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-6">
        <h1 className="text-lg font-semibold">{client.name}</h1>
        <p className="text-sm text-gray-600">{client.currency}, {client.timezone.replace(/_/g, " ")} time</p>
      </div>
      <ClientNav clientId={client.id} />
      <div className="min-w-0 pt-6">{children}</div>
    </div>
  );
}
