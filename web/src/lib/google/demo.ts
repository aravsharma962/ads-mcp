import type { GoogleCampaignRow, GoogleTermRow } from "./types";

/** Made-up Google Ads numbers for the demo dental clinic. The same day always gives the same numbers. */
const CAMPAIGNS = [
  { id: "demo-google-1", name: "Dental implants, Search", type: "SEARCH", spend: 1100, cost: 320, click: 34 },
  { id: "demo-google-2", name: "Clinic name, Search", type: "SEARCH", spend: 240, cost: 115, click: 9 },
  { id: "demo-google-3", name: "Smile makeover, Performance Max", type: "PERFORMANCE_MAX", spend: 780, cost: 610, click: 16 },
];
/** Shares of the first two campaigns' spend. cost null = never brought an enquiry. */
const TERMS: { name: string; campaign: number; share: number; cost: number | null }[] = [
  { name: "dental implant cost in gurgaon", campaign: 0, share: 0.31, cost: 265 }, { name: "best dentist for implants near me", campaign: 0, share: 0.2, cost: 290 },
  { name: "free dental implants", campaign: 0, share: 0.1, cost: null }, { name: "dental implant course fees", campaign: 0, share: 0.08, cost: null },
  { name: "dentist salary in delhi", campaign: 0, share: 0.065, cost: null }, { name: "implant dentist jobs", campaign: 0, share: 0.03, cost: null },
  { name: "demo dental clinic", campaign: 1, share: 0.8, cost: 100 },
];
const DAY = 86_400_000;

/** 0.8 to 1.2, from a text. */
function wobble(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  return 0.8 + (((h ^ (h >>> 13)) >>> 0) / 4294967296) * 0.4;
}

export function demoGoogle(range: { from: string; to: string }, today: string): { campaigns: GoogleCampaignRow[]; terms: GoogleTermRow[] } {
  const end = Math.min(Date.parse(range.to), Date.parse(today));
  const spend = CAMPAIGNS.map(() => 0);
  for (let t = Date.parse(range.from); t <= end; t += DAY) CAMPAIGNS.forEach((c, i) => { spend[i] += Math.round(c.spend * wobble(`${c.id}|${t / DAY}`)); });
  const campaigns = CAMPAIGNS.map((c, i) => {
    const clicks = Math.round(spend[i] / c.click), conversions = Math.floor(spend[i] / c.cost);
    return { id: c.id, name: c.name, status: "ENABLED", type: c.type, spend: spend[i], impressions: clicks * 21, clicks, conversions, conversion_value: 0 };
  }).filter((c) => c.spend > 0);
  const terms = TERMS.map((t) => {
    const s = Math.round(spend[t.campaign] * t.share);
    return { name: t.name, campaigns: [CAMPAIGNS[t.campaign].name], excluded: false, spend: s, clicks: Math.round(s / CAMPAIGNS[t.campaign].click), conversions: t.cost === null ? 0 : Math.floor(s / t.cost) };
  }).filter((t) => t.spend > 0);
  return { campaigns, terms };
}
