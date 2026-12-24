import { shortMoney } from "@/components/today/money";

export const LANGUAGES = ["hinglish", "english"] as const;
export type Language = (typeof LANGUAGES)[number];
export type DailyFacts = {
  clientName: string; day: string; currency: string; noun: "lead" | "signup" | "purchase";
  spend: number; results: number; /** The most one result may cost, or null when there is no target. */ limit: number | null;
  /** Names of ads with a suggestion nobody has approved yet. */ decisions: string[];
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-12-23" becomes "23 Dec 2026". */
export const niceDay = (iso: string, year = true): string => {
  const [y, m, d] = iso.split("-").map(Number);
  return MONTHS[m - 1] && d ? `${d} ${MONTHS[m - 1]}${year ? ` ${y}` : ""}` : iso;
};
const one = (s: string, max: number) => s.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max).replace(/[\ud800-\udbff]$/, "");

/** Short plain text, ready for WhatsApp. No ids. */
export function dailyText(f: DailyFacts, language: Language): string {
  const hi = language === "hinglish";
  const m = (n: number) => shortMoney(n, f.currency);
  const nouns = `${f.noun[0].toUpperCase()}${f.noun.slice(1)}s`;
  const lines = [hi ? `${one(f.clientName, 120)}: kal (${niceDay(f.day)}) ka ads update` : `${one(f.clientName, 120)}: ads update for yesterday (${niceDay(f.day)})`, ""];
  if (f.spend <= 0) {
    lines.push(hi ? "Kal ads par koi kharcha nahi hua." : "No money was spent on ads yesterday.");
  } else {
    lines.push(`${hi ? "Kharcha" : "Spend"}: ${m(f.spend)}`, `${nouns}: ${Math.round(f.results).toLocaleString("en-IN")}`);
    const label = hi ? `Ek ${f.noun} ka kharcha` : `Cost per ${f.noun}`;
    const target = f.limit === null ? null : m(f.limit);
    if (f.results <= 0) {
      if (target) lines.push(`Target: ${target} per ${f.noun}`);
    } else {
      const cost = f.spend / f.results;
      const against = target === null ? "" : cost <= f.limit! ? (hi ? ` (target ${target} ke andar)` : ` (within the target of ${target})`) : (hi ? ` (target ${target} se zyada)` : ` (above the target of ${target})`);
      lines.push(`${label}: ${m(cost)}${against}`);
    }
  }
  const n = f.decisions.length;
  lines.push("");
  if (n === 0) lines.push(hi ? "Aaj kisi ad par faisla lene ki zaroorat nahi hai." : "No ad needs a decision today.");
  else {
    const names = f.decisions.slice(0, 3).map((d) => one(d, 80)).join(", ") + (n > 3 ? (hi ? ` aur ${n - 3} aur` : ` and ${n - 3} more`) : "");
    lines.push(hi ? `${n} ${n === 1 ? "ad" : "ads"} par faisla lena hai: ${names}` : `${n} ${n === 1 ? "ad needs" : "ads need"} a decision: ${names}`);
  }
  return lines.join("\n");
}
