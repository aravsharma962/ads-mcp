import { shortMoney } from "@/components/today/money";
import type { Language } from "@/lib/reports/daily-text";
import type { Facts } from "./evaluate";
import type { Period } from "./rules";

const EN: Record<Period, string> = { today: "today so far", yesterday: "yesterday", last_3d: "in the last 3 days", last_7d: "in the last 7 days" };
const HI: Record<Period, string> = { today: "aaj ab tak", yesterday: "kal", last_3d: "pichhle 3 din mein", last_7d: "pichhle 7 din mein" };
const one = (n: number) => (Math.round(n * 10) / 10).toString();

/** What happened, in one or two plain sentences. No names in it. */
export function factText(f: Facts, language: Language = "english"): string {
  const hi = language === "hinglish";
  const m = (n: number) => shortMoney(n >= 100 ? Math.round(n) : n, f.currency);
  const when = (hi ? HI : EN)[f.period];
  const plural = (n: number) => `${n.toLocaleString("en-IN")} ${f.noun}${n === 1 ? "" : "s"}`;
  const limit = f.times === null ? "" : hi ? ` (target ka ${one(f.times)} guna)` : ` (${one(f.times)} times the target)`;
  const than = (v: string) => (hi ? ` Limit ${v} hai${limit}.` : ` Your limit is ${v}${limit}.`);
  switch (f.metric) {
    case "cost":
      if (f.value === null) return hi ? `${m(f.spend)} kharch hue ${when}, par koi ${f.noun} nahi aaya.` : `${m(f.spend)} spent ${when} and no ${f.noun}s.`;
      return (hi ? `Ek ${f.noun} ka kharcha ${m(f.value)} raha ${when}.` : `${m(f.value)} per ${f.noun} ${when}.`) + than(m(f.threshold));
    case "results":
      if (f.results === 0) return hi ? `${m(f.spend)} kharch hue ${when}, par koi ${f.noun} nahi aaya.` : `${m(f.spend)} spent ${when} and no ${f.noun}s.`;
      return hi ? `${plural(f.results)} aaye ${when}, kharcha ${m(f.spend)}.` : `${plural(f.results)} ${when} for ${m(f.spend)}.`;
    case "spend":
      if (f.direction === "below" && f.spend < 1) return hi ? `Ads par koi kharcha nahi hua ${when}. Ads ruk gaye ho sakte hain.` : `No money was spent ${when}. The ads may have stopped.`;
      return (hi ? `${m(f.spend)} kharch hue ${when}.` : `${m(f.spend)} spent ${when}.`) + than(m(f.threshold));
    case "frequency":
      return (hi ? `Har insaan ne ise ${one(f.value ?? 0)} baar dekha ${when}.` : `Each person saw it ${one(f.value ?? 0)} times ${when}.`) + than(one(f.threshold));
    case "ctr":
      return (hi ? `Click rate ${(f.value ?? 0).toFixed(2)}% raha ${when}.` : `The click rate was ${(f.value ?? 0).toFixed(2)}% ${when}.`) + than(`${f.threshold}%`);
  }
}

/** Ad and client names come from outside. In a message they must stay plain text: no links, no mentions, no ids, one line. */
export function plainName(s: string | null, max: number): string {
  const t = (s ?? "").replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").replace(/[\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "").replace(/\bact[_ ]?\d{5,}/gi, "").replace(/\d{14,}/g, "")
    .replace(/[a-z][a-z0-9+.-]*:\/+/gi, "").replace(/@/g, "").replace(/(?<=[\p{L}\p{N}-])[.\u3002](?=\p{L})/gu, " ").replace(/\s+/g, " ").trim();
  return [...t].slice(0, max).join("");
}

export type MessageAlert = { client: string; ad_name: string | null; whole_account: boolean; facts: Facts; proposed: boolean };
const PER_CLIENT = 8, IN_TOTAL = 25;

/** One message for many alerts, grouped by client. Plain text. */
export function alertMessage(alerts: MessageAlert[], language: Language, link: string | null = null): string {
  const hi = language === "hinglish";
  const n = alerts.length;
  const out = [hi ? `Ads alert: ${n} ${n === 1 ? "cheez" : "cheezein"} dekhni hain` : `Ads alert: ${n} ${n === 1 ? "thing" : "things"} to look at`];
  const groups = new Map<string, MessageAlert[]>();
  for (const a of alerts) groups.set(a.client, [...(groups.get(a.client) ?? []), a]);
  let shown = 0;
  for (const [client, list] of groups) {
    const take = list.slice(0, Math.min(PER_CLIENT, IN_TOTAL - shown));
    if (take.length === 0) continue;
    shown += take.length;
    out.push("", plainName(client, 80) || "Client");
    for (const a of take) {
      const who = a.whole_account ? (hi ? "Poora account" : "Whole account") : plainName(a.ad_name, 80) || (hi ? "Bina naam ka ad" : "Ad without a name");
      out.push(`- ${who}: ${factText(a.facts, language)}${a.proposed ? (hi ? " Pause ka sujhav Approvals mein hai." : " A pause is waiting in Approvals.") : ""}`);
    }
  }
  if (shown < n) out.push("", hi ? `Aur ${n - shown} app mein hain.` : `${n - shown} more in the app.`);
  if (link) out.push("", link);
  return out.join("\n").slice(0, 3900).replace(/[\ud800-\udbff]$/, "");
}
