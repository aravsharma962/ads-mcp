import { notFound } from "next/navigation";
import AlertSettingsForm from "@/components/alerts/AlertSettingsForm";
import { createClient } from "@/lib/supabase/server";
import { requireTenantContext } from "@/lib/tenant";

export const metadata = { title: "Alerts on your phone" };

export default async function AlertSettingsPage() {
  const ctx = await requireTenantContext(await createClient());
  if (ctx.role !== "owner") notFound();
  return (
    <div className="max-w-2xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Alerts on your phone</h1>
        <p className="mt-2 text-gray-700">What you are told about is set per client, on the client&apos;s Alerts page.</p>
      </div>
      <AlertSettingsForm />
    </div>
  );
}
