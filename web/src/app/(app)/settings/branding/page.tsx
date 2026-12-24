import { notFound } from "next/navigation";
import BrandingForm from "@/components/reports/BrandingForm";
import WebhookForm from "@/components/reports/WebhookForm";
import { createClient } from "@/lib/supabase/server";
import { requireTenantContext } from "@/lib/tenant";

export const metadata = { title: "Report branding" };

export default async function BrandingPage() {
  const ctx = await requireTenantContext(await createClient());
  if (ctx.role !== "owner") notFound();
  return (
    <div className="max-w-2xl space-y-14">
      <BrandingForm />
      <WebhookForm />
    </div>
  );
}
