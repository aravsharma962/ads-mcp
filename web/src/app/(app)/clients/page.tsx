import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { requireTenantContext } from "@/lib/tenant";
import NewClientForm from "@/components/NewClientForm";
import DemoClient from "@/components/DemoClient";

export default async function ClientsPage() {
  const db = await createClient();
  const ctx = await requireTenantContext(db);
  const { data } = await db
    .from("clients")
    .select("*")   // every column, so the page still loads before migration 017 adds is_demo
    .eq("tenant_id", ctx.tenantId)
    .order("created_at", { ascending: false });
  const clients = (data ?? []) as { id: string; name: string; currency: string; timezone: string; is_demo?: boolean }[];
  const demo = clients.find((c) => c.is_demo === true);
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Clients</h1>
      {clients.length === 0 ? (
        <p className="rounded-lg border border-dashed bg-white p-6 text-gray-600">No clients yet.{ctx.role === "owner" ? " Create your first client below." : " Ask your agency owner to add one."}</p>
      ) : (
        <ul className="divide-y rounded-lg border bg-white">
          {clients.map((c) => (
            <li key={c.id}>
              <Link href={`/clients/${c.id}`} className="flex items-center justify-between px-4 py-3.5 hover:bg-gray-50">
                <span className="font-medium">{c.name}{c.is_demo && <span className="ml-2 rounded bg-marker-soft px-2 py-0.5 text-xs text-gray-900">Demo data</span>}</span>
                <span className="text-sm text-gray-500">{c.currency}, {c.timezone}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {ctx.role === "owner" && (
        <>
          <NewClientForm />
          <DemoClient demoId={demo?.id ?? null} />
          <p className="text-sm text-gray-700">Not sure what is switched on? <Link href="/settings/health" className="font-semibold underline underline-offset-4">Check your setup</Link></p>
        </>
      )}
    </div>
  );
}
