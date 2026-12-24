"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { ReportResponse } from "@/lib/actions/types";
import PrintButton from "@/components/reports/PrintButton";
import ReportDocument from "@/components/reports/ReportDocument";
import ShareLinks from "@/components/reports/ShareLinks";
import { MAX_STEPS, MAX_STEP_CHARS, splitSteps, toClientReport } from "@/lib/reports/client-report";
import { useApi } from "./useApi";
import CopyButton from "./CopyButton";

/** The report exactly as a client gets it, with the agency's own tools around it. The tools are never printed or shared. */
export default function ReportView({ clientId, isOwner = false }: { clientId: string; isOwner?: boolean }) {
  const { data, error, loading } = useApi<ReportResponse>(`/api/clients/${clientId}/report`, "Could not load the report.");
  const [text, setText] = useState("");
  const [withGoogle, setWithGoogle] = useState(true);
  const steps = useMemo(() => splitSteps(text), [text]);
  const tooMuch = steps.length > MAX_STEPS || steps.some((s) => s.length > MAX_STEP_CHARS);

  if (loading && !data) return <p role="status" className="text-gray-600">Loading the report...</p>;
  if (error) return <p role="alert" className="rounded-md bg-over-soft p-4 text-over-ink">{error}</p>;
  if (!data) return null;
  if (data.ad_account === false) {
    return (
      <div className="py-2">
        <h2 className="text-3xl font-bold">Connect an ad account to make a report</h2>
        <p className="mt-3 text-gray-700">The report compares the last days with the days before, against this client's target.</p>
        <Link href={`/clients/${clientId}/accounts`} className="mt-6 inline-block rounded-md bg-black px-5 py-3 font-semibold text-white hover:opacity-90">Connect an account</Link>
      </div>
    );
  }
  return (
    <div className="space-y-12">
      <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-3 print:hidden">
          <PrintButton primary />
          <CopyButton text={data.whatsapp_text} label="Copy WhatsApp text" className="min-h-[44px] rounded-md px-4 text-base font-semibold hover:bg-gray-50" />
          {isOwner && <Link href="/settings/branding" className="font-semibold underline underline-offset-4">{data.branding?.name || data.branding?.logo ? "Change logo and colour" : "Add your logo"}</Link>}
        </div>
        {data.google && (
          <label className="flex min-h-[44px] items-center gap-3 print:hidden"><input type="checkbox" checked={withGoogle} onChange={(e) => setWithGoogle(e.target.checked)} className="h-5 w-5" />Show Google Ads in this report</label>
        )}
        {data.google_failed && <p role="status" className="bg-marker-soft p-4 print:hidden">The Google Ads numbers could not be loaded, so they are left out of this report. Reload the page to try again.</p>}
        <ReportDocument report={toClientReport(data, tooMuch ? [] : steps, withGoogle)} inApp />
      </div>
      <section aria-label="Your next steps" className="print:hidden">
        <label className="block text-lg font-semibold" htmlFor="report-steps">What will you do next?</label>
        <p id="report-steps-help" className="mt-1 text-gray-700">Your client reads this in the report. Write one step per line, or leave it empty.</p>
        <textarea id="report-steps" aria-describedby="report-steps-help" rows={4} value={text} onChange={(e) => setText(e.target.value)} className="mt-2 block w-full rounded-md border px-3 py-2.5" />
        {tooMuch && <p role="alert" className="mt-2 rounded-md bg-over-soft p-3 text-over-ink">Use at most {MAX_STEPS} steps of {MAX_STEP_CHARS} characters. The steps are left out until then.</p>}
        <div className="mt-4 bg-gray-100 p-4">
          <h3 className="font-semibold">Suggestions only you see</h3>
          <ul className="mt-1 list-disc pl-5">{data.next_actions.map((a, i) => <li key={i}>{a}</li>)}</ul>
          <button type="button" onClick={() => setText(data.next_actions.join("\n"))} className="mt-2 font-semibold underline underline-offset-4">Use these as my steps</button>
        </div>
      </section>
      {isOwner && <ShareLinks clientId={clientId} steps={tooMuch ? [] : steps} withGoogle={withGoogle} />}
    </div>
  );
}
