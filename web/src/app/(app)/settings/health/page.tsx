import { notFound } from "next/navigation";
import { collectHealth, type HealthState } from "@/lib/health/checks";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { requireTenantContext } from "@/lib/tenant";

export const metadata = { title: "Setup check" };
export const dynamic = "force-dynamic";

const LABEL: Record<HealthState, string> = { yes: "Yes", no: "No", off: "Off", unknown: "Not known" };
const TONE: Record<HealthState, string> = { yes: "text-under-ink", no: "text-over-ink", off: "text-gray-700", unknown: "text-gray-700" };

/** Owner only. Says yes or no for each part, never a value. */
export default async function HealthPage() {
  const ctx = await requireTenantContext(await createClient());
  if (ctx.role !== "owner") notFound();
  const groups = await collectHealth(createServiceClient(), ctx.tenantId);
  const missing = groups.flatMap((g) => g.items).filter((i) => i.state === "no").length;
  return (
    <div className="max-w-3xl space-y-8">
      <div>
        <h1 className="text-2xl font-semibold">Setup check</h1>
        <p className="mt-2 text-gray-700">{missing === 0 ? "Nothing is missing." : `${missing} ${missing === 1 ? "part needs" : "parts need"} attention.`} Reload the page to check again.</p>
      </div>
      {groups.map((g) => (
        <section key={g.title} aria-label={g.title}>
          <h2 className="font-semibold">{g.title}</h2>
          <ul className="mt-2 divide-y border-y">
            {g.items.map((i) => (
              <li key={i.id} className="py-3">
                <div className="flex items-baseline justify-between gap-4">
                  <span className="min-w-0 break-words">{i.label}</span>
                  <span className={`shrink-0 font-semibold ${TONE[i.state]}`}>{LABEL[i.state]}</span>
                </div>
                {i.next && <p className="mt-1 max-w-[62ch] break-words text-sm text-gray-700">{i.next}</p>}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
