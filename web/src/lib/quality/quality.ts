import { checkCost } from "@/lib/actions/target-check";
import type { LeadStatus, PeriodStats } from "@/lib/actions/types";
import { cpa, cpl, type Metric } from "@/lib/metrics-lib/formulas";
import type { EventName } from "@/lib/revenue/types";
import { shortMoney } from "@/components/today/money";
import type { QualityRow, QualitySource, QualityVerdict } from "./types";

/**
 * Good leads per ad.
 *
 * How people are counted, so nobody is counted twice:
 * 1. ENTYLO events and hand-marked website leads can describe the same person and share no id, so they are NEVER added.
 *    Each ad uses one source: ENTYLO when it reported a later stage (qualified, appointment, sale) for that ad, else the
 *    hand marks when someone marked a lead of that ad, else whichever has leads.
 * 2. ENTYLO sends one event per stage. Events with the same lead_ref are one person, who counts once per column, and
 *    counts as qualified after an appointment or a sale too (as "won" does in Leads).
 * 3. Events without a lead_ref cannot be joined to a person. Their stages are not added up: the largest later stage is
 *    taken, which can only undercount.
 * 4. A person belongs to one ad: the first one named in their events.
 */
export type QualityEvent = { dedup_key: string; lead_ref: string | null; ad_id: string | null; event_name: EventName; event_time: string };
export type MarkedLead = { ad_id: string | null; status: LeadStatus };
export type QualityAd = { ad_id: string; name: string; spend: number };

type Tally = { leads: number; qualified: number; sales: number; judged: boolean };
const val = (m: Metric): number | null => (m.ok ? m.value : null);

function tallyEvents(events: QualityEvent[]): { byAd: Map<string, Tally>; people: Map<string | null, number> } {
  type Person = { ad: string | null; stages: Set<EventName> };
  const known = new Map<string, Person>();
  const loose = new Map<string | null, Record<EventName, Set<string>>>();
  const inOrder = [...events].sort((a, b) => Date.parse(a.event_time) - Date.parse(b.event_time));
  for (const e of inOrder) {
    if (e.lead_ref) {
      const p = known.get(e.lead_ref) ?? { ad: null, stages: new Set<EventName>() };
      p.ad ??= e.ad_id;
      p.stages.add(e.event_name);
      known.set(e.lead_ref, p);
    } else {
      const l = loose.get(e.ad_id) ?? { lead: new Set(), qualified: new Set(), appointment: new Set(), sale: new Set() };
      l[e.event_name].add(e.dedup_key);
      loose.set(e.ad_id, l);
    }
  }
  const byAd = new Map<string, Tally>();
  const people = new Map<string | null, number>();
  const add = (ad: string | null, leads: number, qualified: number, sales: number) => {
    people.set(ad, (people.get(ad) ?? 0) + leads);
    if (ad === null) return;
    const t = byAd.get(ad) ?? { leads: 0, qualified: 0, sales: 0, judged: false };
    t.leads += leads; t.qualified += qualified; t.sales += sales; t.judged ||= qualified > 0;
    byAd.set(ad, t);
  };
  for (const p of known.values()) add(p.ad, 1, [...p.stages].some((s) => s !== "lead") ? 1 : 0, p.stages.has("sale") ? 1 : 0);
  for (const [ad, l] of loose) {
    const qualified = Math.max(l.qualified.size, l.appointment.size, l.sale.size);
    add(ad, Math.max(l.lead.size, qualified), qualified, l.sale.size);
  }
  return { byAd, people };
}

function tallyMarks(leads: MarkedLead[]): Map<string, Tally> {
  const out = new Map<string, Tally>();
  for (const l of leads) {
    if (!l.ad_id) continue;
    const t = out.get(l.ad_id) ?? { leads: 0, qualified: 0, sales: 0, judged: false };
    t.leads++;
    if (l.status === "qualified" || l.status === "won") t.qualified++;
    if (l.status === "won") t.sales++;
    if (l.status !== "new") t.judged = true;
    out.set(l.ad_id, t);
  }
  return out;
}

const NO_STATS: PeriodStats = { spend: 0, impressions: 0, link_clicks: 0, results: 0, frequency: null, ctr: null, cost_per_result: null };

/** The same 2x, 3x and 1.5x with 8 results rules as the cost target. `judged` false: nobody has said which leads are good. */
export function qualityVerdict(i: { limit: number | null; spend: number; qualified: number; judged: boolean }): QualityVerdict {
  if (i.limit === null || !(i.limit > 0)) return "no_limit";
  if (!i.judged) return "not_enough";
  const recent = { ...NO_STATS, spend: i.spend, results: i.qualified, cost_per_result: val(cpa(i.spend, i.qualified)) };
  switch (checkCost({ limit: i.limit, recent, previous: NO_STATS, anyResults: true }).state) {
    case "on_target": return "good";
    case "over": return "a_little_over";
    case "over_far": case "wasted": return "too_costly";
    default: return "not_enough";
  }
}

export function computeQuality(i: { ads: QualityAd[]; events: QualityEvent[]; marks: MarkedLead[]; limit: number | null }): { rows: QualityRow[]; unmatched: number } {
  const { byAd: fromEvents, people } = tallyEvents(i.events);
  const fromMarks = tallyMarks(i.marks);
  // ENTYLO "reports quality" for this client once any later stage has arrived; only then does a lead without one mean anything.
  const entyloJudges = i.events.some((e) => e.event_name !== "lead");
  const known = new Set(i.ads.map((a) => a.ad_id));
  const rows = i.ads.map((a): QualityRow => {
    const e = fromEvents.get(a.ad_id), m = fromMarks.get(a.ad_id);
    const source: QualitySource = e?.judged ? "entylo" : m?.judged ? "marks" : e ? "entylo" : m ? "marks" : "none";
    const t = (source === "entylo" ? e : source === "marks" ? m : null) ?? { leads: 0, qualified: 0, sales: 0, judged: false };
    const judged = t.judged || (source === "entylo" && entyloJudges);
    const spend = a.spend > 0 ? a.spend : null;
    return {
      ad_id: a.ad_id, name: a.name, spend: a.spend, source, leads: t.leads, qualified: t.qualified, sales: t.sales,
      qualified_rate: judged && t.leads > 0 ? t.qualified / t.leads : null,
      cost_per_lead: val(cpl(spend, t.leads)), cost_per_qualified_lead: val(cpa(spend, t.qualified)), cost_per_sale: val(cpa(spend, t.sales)),
      verdict: qualityVerdict({ limit: i.limit, spend: a.spend, qualified: t.qualified, judged }),
    };
  });
  const order: Record<QualityVerdict, number> = { too_costly: 0, a_little_over: 1, good: 2, not_enough: 3, no_limit: 4 };
  rows.sort((x, y) => order[x.verdict] - order[y.verdict] || y.spend - x.spend);
  let unmatched = 0;
  for (const [ad, n] of people) if (ad === null || !known.has(ad)) unmatched += n;
  return { rows, unmatched };
}

/** One sentence about the costliest ad that is clearly over the limit. null when there is none, or no limit is set. */
export function qualityNote(rows: QualityRow[], limit: number | null, currency: string): string | null {
  if (limit === null) return null;
  const worst = rows.filter((r) => r.verdict === "too_costly").sort((a, b) => b.spend - a.spend)[0];
  if (!worst) return null;
  const m = (n: number) => shortMoney(n, currency);
  if (worst.cost_per_qualified_lead === null) return `${worst.name} spent ${m(worst.spend)} and has brought no qualified leads yet. Your limit is ${m(limit)} for one.`;
  const withLeads = rows.filter((r) => r.cost_per_lead !== null);
  const leads = withLeads.reduce((s, r) => s + r.leads, 0);
  const average = leads > 0 ? withLeads.reduce((s, r) => s + r.spend, 0) / leads : null;
  const cheap = withLeads.length > 1 && average !== null && worst.cost_per_lead !== null && worst.cost_per_lead < average;
  return `${worst.name} ${cheap ? "is cheap per lead but costs" : "costs"} ${m(worst.cost_per_qualified_lead)} per qualified lead. Your limit is ${m(limit)}.`;
}
