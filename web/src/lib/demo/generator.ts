import type { Level } from "@/lib/performance";

/**
 * Made-up but believable numbers for the demo client: a dental clinic running lead ads in Gurugram and Delhi.
 * Pure and deterministic: the same client, day and list of changes always give the same numbers. Campaign and ad set
 * rows are sums of the ad rows, and a range is the sum of its days (reach is estimated per range, as in Meta).
 */
export type DemoChange = { action: "pause" | "resume" | "scale" | "reduce"; object_id: string; /** Local date of the change. It takes effect the day after. */ date: string };
export type DemoRow = {
  id: string; name: string; campaign_id: string; adset_id: string | null; ad_id: string | null; thumbnail_url: null;
  spend: number; impressions: number; link_clicks: number; landing_page_views: number; add_to_cart: number; purchases: number; purchase_value: number;
  leads: number; reach: number; frequency: number | null; ctr: number | null; cpc: number | null; cpm: number | null; roas: null;
};

type AdSpec = {
  id: string; name: string; adset: string; /** INR a day. */ spend: number; /** INR per lead; null = never brings a lead. */ cpl: number | null;
  ctr: number; cpm: number; /** Times each person sees it in 7 days. */ freq: number; /** First day, relative to the day the demo was made. */ start: number; tiring?: boolean;
};

export const DEMO_CAMPAIGNS = [
  { id: "demo-campaign-1", name: "Dental implants, leads" },
  { id: "demo-campaign-2", name: "Smile makeover, leads" },
];
export const DEMO_ADSETS = [
  { id: "demo-adset-1", campaign: "demo-campaign-1", name: "Gurugram 10 km, age 35 to 60" },
  { id: "demo-adset-2", campaign: "demo-campaign-1", name: "Interested in dental care, Delhi NCR" },
  { id: "demo-adset-3", campaign: "demo-campaign-2", name: "Delhi, women 25 to 45" },
  { id: "demo-adset-4", campaign: "demo-campaign-2", name: "Similar to past enquiries" },
];
const HISTORY_DAYS = 120;
export const DEMO_ADS: AdSpec[] = [
  { id: "demo-ad-1", name: "Patient story reel", adset: "demo-adset-1", spend: 900, cpl: 255, ctr: 1.9, cpm: 170, freq: 1.6, start: -90 },
  { id: "demo-ad-2", name: "Clinic tour video", adset: "demo-adset-2", spend: 1000, cpl: 690, ctr: 0.9, cpm: 210, freq: 1.8, start: -80 },
  { id: "demo-ad-3", name: "Festive offer banner", adset: "demo-adset-2", spend: 450, cpl: null, ctr: 0.5, cpm: 190, freq: 1.7, start: -21 },
  { id: "demo-ad-4", name: "Before the wedding carousel", adset: "demo-adset-3", spend: 700, cpl: 355, ctr: 2.0, cpm: 180, freq: 2.7, start: -100, tiring: true },
  { id: "demo-ad-5", name: "Doctor explains video", adset: "demo-adset-4", spend: 700, cpl: 455, ctr: 1.4, cpm: 175, freq: 1.9, start: -70 },
  { id: "demo-ad-6", name: "EMI from 2,999 image", adset: "demo-adset-4", spend: 600, cpl: 330, ctr: 1.6, cpm: 165, freq: 2.55, start: -60 },
  { id: "demo-ad-7", name: "Free check-up reel (new)", adset: "demo-adset-4", spend: 300, cpl: 380, ctr: 1.5, cpm: 175, freq: 1.3, start: -2 },
];

const DAY = 86_400_000;
const dayNo = (iso: string) => Math.round(Date.parse(iso + "T00:00:00Z") / DAY);
const isoOf = (n: number) => new Date(n * DAY).toISOString().slice(0, 10);
const campaignOf = (adset: string) => DEMO_ADSETS.find((s) => s.id === adset)!.campaign;

/** 0..1 from a text (FNV-1a with a final mix). */
function rand(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export type DemoDay = { ad_id: string; day: number; spend: number; impressions: number; clicks: number; visits: number; leads: number };

/** Budget (paise per day) of an ad set before any change. */
const baseBudget = (adset: string) => DEMO_ADS.filter((a) => a.adset === adset).reduce((s, a) => s + a.spend, 0) * 100;
export const raised = (old: number) => Math.round((old * 120) / 100);
export const lowered = (old: number) => Math.ceil((old * 80) / 100);

/** Ad status and ad set budget after the changes made before `before` (a day number); all changes when it is absent. */
export function demoState(changes: DemoChange[], before = Infinity): { paused: Set<string>; budget: Map<string, number> } {
  const paused = new Set<string>();
  const budget = new Map(DEMO_ADSETS.map((s) => [s.id, baseBudget(s.id)]));
  for (const c of changes) {
    if (dayNo(c.date) >= before) continue;
    if (c.action === "pause") paused.add(c.object_id);
    else if (c.action === "resume") paused.delete(c.object_id);
    else if (budget.has(c.object_id)) budget.set(c.object_id, (c.action === "scale" ? raised : lowered)(budget.get(c.object_id)!));
  }
  return { paused, budget };
}

/** Every ad and day from the start of the demo's history up to `to`. `changes` must be oldest first. */
export function demoDays(i: { clientId: string; anchor: string; to: string; today: string; changes: DemoChange[] }): DemoDay[] {
  const anchor = dayNo(i.anchor);
  const last = Math.min(dayNo(i.to), dayNo(i.today));
  const out: DemoDay[] = [];
  const carry = new Map(DEMO_ADS.map((a) => [a.id, rand(`${i.clientId}|${a.id}|first`)]));
  for (let day = anchor - HISTORY_DAYS; day <= last; day++) {
    const { paused, budget } = demoState(i.changes, day);
    const weekend = [0, 6].includes(new Date(day * DAY).getUTCDay()) ? 0.93 : 1.03;
    for (const ad of DEMO_ADS) {
      const t = day - anchor;
      if (t < ad.start || paused.has(ad.id)) continue;
      const r = (what: string) => rand(`${i.clientId}|${ad.id}|${day}|${what}`);
      // A new ad starts slowly, as Meta does while it learns.
      const ramp = ad.start > -10 ? [0.25, 0.25, 0.5, 0.8][t - ad.start] ?? 1 : 1;
      const share = budget.get(ad.adset)! / baseBudget(ad.adset);
      const spend = Math.round(ad.spend * ramp * share * weekend * (0.93 + 0.14 * r("spend")));
      // The tiring ad loses clicks for about two weeks around the day the demo was made, then stays weak.
      const fresh = ad.tiring ? Math.min(1, Math.max(0.5, 1 - 0.05 * (t + 12))) : 1;
      const impressions = Math.round((spend / (ad.cpm * (0.95 + 0.1 * r("cpm")))) * 1000);
      const clicks = Math.round(impressions * (ad.ctr / 100) * fresh * (0.94 + 0.12 * r("ctr")));
      const visits = Math.round(clicks * (0.74 + 0.08 * r("visits")));
      let leads = 0;
      if (ad.cpl !== null) {
        const sum = carry.get(ad.id)! + spend / (ad.cpl / Math.pow(fresh, 0.7));
        leads = Math.min(clicks, Math.floor(sum));
        carry.set(ad.id, sum - leads);
      }
      out.push({ ad_id: ad.id, day, spend, impressions, clicks, visits, leads });
    }
  }
  return out;
}

const ratio = (n: number, d: number, scale = 1) => (d > 0 ? Math.round((n / d) * scale * 10_000) / 10_000 : null);

export function demoRows(i: { clientId: string; anchor: string; from: string; to: string; today: string; level: Level; changes: DemoChange[] }): DemoRow[] {
  const from = dayNo(i.from);
  type Sum = Omit<DemoDay, "ad_id" | "day"> & { days: number };
  const perAd = new Map<string, Sum>();
  for (const d of demoDays(i)) {
    if (d.day < from) continue;
    const s = perAd.get(d.ad_id) ?? { spend: 0, impressions: 0, clicks: 0, visits: 0, leads: 0, days: 0 };
    s.spend += d.spend; s.impressions += d.impressions; s.clicks += d.clicks; s.visits += d.visits; s.leads += d.leads; s.days++;
    perAd.set(d.ad_id, s);
  }
  const groups = new Map<string, DemoRow>();
  for (const ad of DEMO_ADS) {
    const s = perAd.get(ad.id);
    if (!s || s.impressions === 0) continue;
    const campaign = campaignOf(ad.adset);
    const id = i.level === "ad" ? ad.id : i.level === "adset" ? ad.adset : campaign;
    const name = i.level === "ad" ? ad.name : i.level === "adset" ? DEMO_ADSETS.find((x) => x.id === id)!.name : DEMO_CAMPAIGNS.find((x) => x.id === id)!.name;
    const row = groups.get(id) ?? {
      id, name, campaign_id: campaign, adset_id: i.level === "campaign" ? null : ad.adset, ad_id: i.level === "ad" ? ad.id : null, thumbnail_url: null,
      spend: 0, impressions: 0, link_clicks: 0, landing_page_views: 0, add_to_cart: 0, purchases: 0, purchase_value: 0, leads: 0, reach: 0,
      frequency: null, ctr: null, cpc: null, cpm: null, roas: null,
    };
    // People see the ad more often over a longer period.
    const freq = 1 + (ad.freq - 1) * Math.min(2.2, Math.sqrt(s.days / 7));
    row.spend += s.spend; row.impressions += s.impressions; row.link_clicks += s.clicks; row.landing_page_views += s.visits; row.leads += s.leads;
    row.reach += Math.max(1, Math.round(s.impressions / freq));
    groups.set(id, row);
  }
  return [...groups.values()].map((r) => ({
    ...r, frequency: ratio(r.impressions, r.reach), ctr: ratio(r.link_clicks, r.impressions, 100), cpc: ratio(r.spend, r.link_clicks), cpm: ratio(r.spend, r.impressions, 1000),
  }));
}

/** Share of leads that turn out good, and that buy. The cheapest ad per lead is not the best one per good lead. */
const QUALITY: Record<string, [number, number]> = {
  "demo-ad-1": [0.3, 0.07], "demo-ad-2": [0.4, 0.1], "demo-ad-4": [0.35, 0.08], "demo-ad-5": [0.65, 0.2], "demo-ad-6": [0.18, 0.03], "demo-ad-7": [0.4, 0.1],
};
export type DemoOutcome = { ad_id: string; adset_id: string; campaign_id: string; event_name: "lead" | "qualified" | "sale"; dedup_key: string; event_time: string; revenue: number | null };

/** What became of the leads of the 30 days before the demo was made. Opaque ids only, no people. */
export function demoOutcomes(clientId: string, anchor: string): DemoOutcome[] {
  const end = dayNo(anchor);
  const out: DemoOutcome[] = [];
  for (const d of demoDays({ clientId, anchor, to: isoOf(end - 1), today: anchor, changes: [] })) {
    if (d.day < end - 30) continue;
    const adset = DEMO_ADS.find((a) => a.id === d.ad_id)!.adset;
    const [good, buys] = QUALITY[d.ad_id] ?? [0, 0];
    for (let n = 0; n < d.leads; n++) {
      const key = `${d.ad_id}-${isoOf(d.day)}-${n}`;
      const add = (event_name: DemoOutcome["event_name"], daysLater: number, revenue: number | null) => {
        if (d.day + daysLater < end) out.push({ ad_id: d.ad_id, adset_id: adset, campaign_id: campaignOf(adset), event_name, dedup_key: key, event_time: `${isoOf(d.day + daysLater)}T06:30:00.000Z`, revenue });
      };
      const luck = rand(`${clientId}|${key}|quality`);
      add("lead", 0, null);
      if (luck < good) add("qualified", 1, null);
      if (luck < buys) add("sale", 3, 25_000 + 5_000 * Math.floor(rand(`${clientId}|${key}|value`) * 6));
    }
  }
  return out;
}
