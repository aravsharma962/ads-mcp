import Link from "next/link";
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
    <div className="space-y-5">
      <div>
        <Link href="/clients" className="text-sm text-gray-500 hover:text-gray-900">&larr; All clients</Link>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">{client.name}</h1>
        <p className="text-sm text-gray-500">Figures in {client.currency}, dates in {client.timezone} time</p>
      </div>
      <div className="space-y-5 lg:grid lg:grid-cols-[13rem_minmax(0,1fr)] lg:gap-10 lg:space-y-0">
        <ClientNav clientId={client.id} />
        <div className="min-w-0">{children}</div>
      </div>
    </div>
  );
}
