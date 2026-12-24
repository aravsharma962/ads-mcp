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
    <div>
      {client.is_demo && <p role="note" className="mb-4 rounded-md bg-marker-soft px-4 py-2.5 text-sm font-medium text-gray-900">Demo data. Not a real account.</p>}
      {/* The newest migration adds is_demo to every client row, so a row without it means updates are missing. */}
      {client.is_demo === undefined && (
        <p role="note" className="mb-4 rounded-md bg-marker-soft px-4 py-2.5 text-sm text-gray-900">
          Some database updates have not been run yet, so parts of this page can be empty or show an error.{" "}
          {ctx.role === "owner" ? <Link href="/settings/health" className="font-semibold underline underline-offset-4">Open the setup check to see which ones</Link> : "Ask the agency owner to run them."}
        </p>
      )}
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-6">
        <h1 className="text-lg font-semibold">{client.name}</h1>
        <p className="text-sm text-gray-600">{client.currency}, {client.timezone.replace(/_/g, " ")} time</p>
      </div>
      <ClientNav clientId={client.id} />
      <div className="min-w-0 pt-6">{children}</div>
    </div>
  );
}
