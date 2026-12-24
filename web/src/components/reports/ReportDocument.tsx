import { shortMoney } from "@/components/today/money";
import { count } from "@/lib/google/words";
import type { ClientAd, ClientReport, Pair } from "@/lib/reports/client-report";
import { niceDay } from "@/lib/reports/daily-text";

/** While a report is on the page, printing leaves out everything that is not part of it. Lives here so no other page is affected. */
const PRINT_CSS = `@media print {
  @page { size: A4; margin: 14mm; }
  body:has(.client-report) *:not(:has(.client-report)):not(.client-report):not(.client-report *) { display: none !important; }
  .client-report { font-size: 11pt; print-color-adjust: exact; -webkit-print-color-adjust: exact; }
  .client-report section, .client-report tr { break-inside: avoid; }
  .client-report h2, .client-report h3 { break-after: avoid; }
}`;

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const plural = (n: number, noun: string) => `${Math.round(n).toLocaleString("en-IN")} ${noun}${n === 1 ? "" : "s"}`;

function compared({ now, before }: Pair): string {
  if (now === null) return "";
  if (before === null || before === 0) return "No earlier data";
  const p = Math.round((now / before - 1) * 100);
  return p === 0 ? "About the same" : p > 0 ? `${p}% more` : `${-p}% less`;
}

function Ads({ title, ads, r, H }: { title: string; ads: ClientAd[]; r: ClientReport; H: "h2" | "h3" }) {
  if (ads.length === 0) return null;
  const m = (n: number) => shortMoney(n, r.currency);
  return (
    <section aria-label={title}>
      <H className="text-lg font-semibold">{title}</H>
      <ul className="mt-2 border-t">
        {ads.map((a, i) => (
          <li key={i} className="flex items-baseline justify-between gap-5 border-b py-2.5">
            <span className="min-w-0">
              <span className="block break-words font-semibold">{a.name}</span>
              <span className="block text-sm text-gray-600">{m(a.spend)} spent, {a.results === 0 ? `no ${r.result_label}s` : plural(a.results, r.result_label)}</span>
            </span>
            <span className="shrink-0 text-right font-semibold">{a.cost === null ? `No ${r.result_label}s` : <>{m(a.cost)}<span className="block text-sm font-normal text-gray-600">per {r.result_label}</span></>}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Lines({ title, items, H }: { title: string; items: string[]; H: "h2" | "h3" }) {
  if (items.length === 0) return null;
  return (
    <section aria-label={title}>
      <H className="text-lg font-semibold">{title}</H>
      <ul className="mt-2 list-disc space-y-1.5 pl-5">{items.map((c, i) => <li key={i} className="break-words">{c}</li>)}</ul>
    </section>
  );
}

/** The report a client reads: on the Report page, on a shared link and on paper. Everything it shows is in `report`. */
export default function ReportDocument({ report: r, inApp = false }: { report: ClientReport; inApp?: boolean }) {
  const b = r.branding;
  const m = (n: number | null) => (n === null ? "None" : shortMoney(n, r.currency));
  const [Top, Sub] = inApp ? (["h2", "h3"] as const) : (["h1", "h2"] as const);
  const rows: [string, string, string, string][] = [
    ["Spend", m(r.spend.now), r.spend.before === null ? "" : m(r.spend.before), compared(r.spend)],
    [`${cap(r.result_label)}s`, (r.results.now ?? 0).toLocaleString("en-IN"), r.results.before === null ? "" : r.results.before.toLocaleString("en-IN"), compared(r.results)],
    [`Cost per ${r.result_label}`, m(r.cost.now), r.cost.before === null ? "" : m(r.cost.before), compared(r.cost)],
  ];
  return (
    <article className="client-report space-y-9 text-gray-900">
      <style dangerouslySetInnerHTML={{ __html: PRINT_CSS }} />
      <header>
        {(b.logo || b.name) && (
          <div className="mb-5 flex items-center gap-3 border-b-[3px] pb-4" style={{ borderColor: b.accent }}>
            {/* A checked data: image, so next/image has nothing to optimise. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {b.logo && <img src={b.logo} alt={b.name ? "" : "Agency logo"} className="max-h-12 max-w-[180px] object-contain" />}
            {b.name && <span className="text-lg font-semibold" style={{ color: b.accent }}>{b.name}</span>}
          </div>
        )}
        <p className="font-semibold">Report for {r.client_name}</p>
        <p className="text-gray-600">{niceDay(r.period.from, false)} to {niceDay(r.period.to)}</p>
        <Top className="mt-4 text-balance text-3xl font-bold leading-[1.15] tracking-tight">{r.headline}</Top>
        {r.outcome === "no_target" && inApp && <p className="mt-2 text-gray-700 print:hidden">No target is set for this client, so the report cannot say if it was met.</p>}
      </header>
      <section aria-label="Numbers">
        {r.google && <Sub className="mb-1 text-lg font-semibold">Meta ads</Sub>}
        <table className="w-full text-left">
          <thead className="text-sm"><tr><th className="py-2 pr-2"><span className="sr-only">Number</span></th><th className="py-2 pr-2">This period</th><th className="hidden py-2 pr-2 sm:table-cell print:table-cell">Before</th><th className="py-2">Change</th></tr></thead>
          <tbody>
            {rows.map(([k, now, before, change]) => (
              <tr key={k} className="border-b">
                <td className="py-2.5 pr-2">{k}</td><td className="py-2.5 pr-2 text-lg font-semibold">{now}</td>
                <td className="hidden py-2.5 pr-2 text-gray-600 sm:table-cell print:table-cell">{before}</td><td className="py-2.5 text-gray-700">{change}</td>
              </tr>
            ))}
            {r.goal && <tr className="border-b"><td className="py-2.5 pr-2">Target</td><td colSpan={3} className="py-2.5 font-semibold">{r.goal}</td></tr>}
          </tbody>
        </table>
        <p className="mt-2 text-sm text-gray-600">Compared with {niceDay(r.previous.from, false)} to {niceDay(r.previous.to)}.</p>
      </section>
      {r.google && (
        <section aria-label="Google Ads">
          <Sub className="text-lg font-semibold">Google Ads</Sub>
          <dl className="mt-1">
            {[["Spend", m(r.google.spend)], ["Conversions", count(r.google.conversions)], ["Cost per conversion", m(r.google.cost)]].map(([k, v]) => (
              <div key={k} className="flex justify-between gap-4 border-b py-2.5"><dt>{k}</dt><dd className="text-lg font-semibold">{v}</dd></div>
            ))}
          </dl>
          <p className="mt-2 text-sm text-gray-600">Meta and Google may both count the same person, so their results are not added together. The headline at the top is about Meta ads.</p>
        </section>
      )}
      <Ads title="Best ads" ads={r.best} r={r} H={Sub} />
      <Ads title="Weakest ads" ads={r.worst} r={r} H={Sub} />
      <Lines title="What we changed" items={r.changes} H={Sub} />
      <Lines title="What we will do next" items={r.next_steps} H={Sub} />
      {b.contact && <footer className="border-t pt-4 text-gray-700">{b.contact}</footer>}
    </article>
  );
}
