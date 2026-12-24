import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import PrintButton from "@/components/reports/PrintButton";
import ReportDocument from "@/components/reports/ReportDocument";
import { createLimiter } from "@/lib/ratelimit";
import { openLink } from "@/lib/reports/links";
import { createServiceClient } from "@/lib/supabase/service";

export const dynamic = "force-dynamic";
// The same for every token, so the page says nothing about which links exist.
export const metadata: Metadata = { title: "Ads report", robots: { index: false, follow: false, nocache: true }, referrer: "no-referrer" };

const perIp = createLimiter({ limit: 30, windowMs: 60_000 });

/** Public, read only. Shows the stored copy of a report and nothing live. */
export default async function SharedReportPage({ params }: { params: Promise<{ token: string }> }) {
  const h = await headers();
  const ip = (h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip")?.trim() || "unknown").slice(0, 64).toLowerCase();
  if (!perIp.hit(ip)) return <main className="mx-auto max-w-xl px-5 py-16"><p role="alert">This page was opened too many times. Wait a minute and try again.</p></main>;
  const report = await openLink(createServiceClient(), (await params).token);
  if (!report) notFound();
  return (
    <main className="mx-auto max-w-3xl px-5 py-8">
      <ReportDocument report={report} />
      <div className="mt-10 print:hidden"><PrintButton /></div>
    </main>
  );
}
