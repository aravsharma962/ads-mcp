import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { requireTenantContext } from "@/lib/tenant";
import NewClientForm from "@/components/NewClientForm";
import DemoClient from "@/components/DemoClient";
import ClientsOverview from "@/components/overview/ClientsOverview";
import { NOT_SET_UP } from "@/lib/alerts/db";
import { loadOverview } from "@/lib/overview/load";
import { can } from "@/lib/roles/can";

export default async function ClientsPage() {
  const db = await createClient();
  const ctx = await requireTenantContext(db);
  const now = new Date();
  const { rows, setUp } = await loadOverview(db, ctx.tenantId, now);
  const demo = rows.find((r) => r.demo);
  const isOwner = ctx.role === "owner";
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h1 className="text-2xl font-semibold">Clients</h1>
        {isOwner && rows.length > 0 && <Link href="/settings/alerts" className="font-semibold underline underline-offset-4">Get alerts on your phone</Link>}
      </div>
      {!setUp && rows.length > 0 && <p role="note" className="max-w-[70ch] bg-marker-soft p-4 text-gray-900">{NOT_SET_UP}</p>}
      {rows.length === 0 ? (
        <p className="rounded-lg border border-dashed bg-white p-6 text-gray-600">No clients yet.{isOwner ? " Create your first client below." : " Ask your agency owner to add one."}</p>
      ) : (
        <ClientsOverview rows={rows} now={now.getTime()} canCheck={can(ctx.role, "edit_profile")} setUp={setUp} scheduleReady={!!process.env.CRON_SECRET} />
      )}
      {isOwner && (
        <>
          <NewClientForm />
          <DemoClient demoId={demo?.id ?? null} />
          <p className="text-sm text-gray-700">Not sure what is switched on? <Link href="/settings/health" className="font-semibold underline underline-offset-4">Check your setup</Link></p>
        </>
      )}
    </div>
  );
}
