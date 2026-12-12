import { parseHtml } from "./html";
import { aiConfigured } from "./ai";
import { generateInsights } from "./insights";
import type { Analysis, Fact } from "./types";
import type { AiProvider } from "@/lib/ai/provider";
import type { SafeFetchResult } from "@/lib/safe-fetch/safe-fetch";

export const LIMITATIONS = [
  "Competitor budgets, targeting, cost per result, ROAS and sales numbers are private. They are not estimated or guessed here.",
  "A long-running ad is not proof that it makes a profit.",
  "This is one view of the page, taken once at the time shown. The page may look different later or to other visitors.",
];

const PRICE_RE = /(?<![a-z])(?:₹|rs\.?|inr|usd|\$|€|£)\s?\d[\d,]*(?:\.\d+)?(?:\s?(?:k|lakhs?|crores?))?/gi;
const OFFER_RE = /\b(?:flat\s+)?\d{1,3}\s?%\s*(?:off|discount|cashback)|\bsave\s+(?:up to\s+)?(?:\d{1,3}\s?%|[₹$€£]\s?\d[\d,]*)|\bfree\s+(?:trial|consultation|demo|quote|inspection|shipping|delivery|estimate|assessment|audit)|\bno[- ]cost\s+emi|\b0\s?%\s*emi|\bbuy\s+1\s+get\s+1\b/gi;
const TRUST: [string, RegExp][] = [
  ["testimonial", /testimonials?/i], ["review", /\breviews?\b/i], ["rating", /\brated\b|\bratings?\b/i],
  ["guarantee", /guarantee[ds]?|money[- ]back/i], ["certified", /certified|certification|accredited|iso\s?\d{3,5}/i],
  ["experience", /\d+\+?\s*years?\s+(?:of\s+)?experience|years of experience/i], ["clients", /(?:clients?|customers?)\s+served|happy\s+(?:clients?|customers?)|trusted by/i],
  ["awards", /award(?:s|-winning)?\b/i],
];

function unique(items: string[], max: number, len: number): string[] {
  const seen = new Set<string>(), out: string[] = [];
  for (const raw of items) {
    const t = raw.replace(/\s+/g, " ").trim().slice(0, len);
    const k = t.toLowerCase();
    if (t && !seen.has(k)) { seen.add(k); out.push(t); }
    if (out.length >= max) break;
  }
  return out;
}

export function extractFacts(html: string, finalUrl: string): { facts: Fact[]; unknowns: string[]; excerpt: string; visibleText: string } {
  const p = parseHtml(html);
  const text = p.text;
  const words = text ? text.split(" ").length : 0;
  const prices = unique([...text.matchAll(PRICE_RE)].map((m) => m[0]).concat([...text.matchAll(OFFER_RE)].map((m) => m[0])), 8, 60);
  const trust: string[] = [];
  for (const [, re] of TRUST) {
    const m = re.exec(text);
    if (m) trust.push(text.slice(Math.max(0, m.index - 40), m.index + m[0].length + 40).trim().slice(0, 120));
  }
  const facts: Fact[] = [
    { id: "source", label: "Page address", value: finalUrl },
    { id: "https", label: "Uses https", value: /^https:/i.test(finalUrl) },
  ];
  if (p.title) facts.push({ id: "title", label: "Page title", value: p.title });
  if (p.metaDescription) facts.push({ id: "description", label: "Meta description", value: p.metaDescription });
  if (p.h1.length) facts.push({ id: "h1", label: "Main headings (h1)", value: p.h1 });
  if (p.h2.length) facts.push({ id: "h2", label: "Sub headings (h2)", value: p.h2 });
  if (p.ctas.length) facts.push({ id: "ctas", label: "Buttons and calls to action", value: p.ctas });
  facts.push({ id: "forms", label: "Number of forms", value: p.forms });
  facts.push({ id: "form_fields", label: "Form fields to fill in (form friction)", value: p.fields });
  facts.push({ id: "phone_link", label: "Has a tap-to-call link", value: p.telLinks > 0 });
  facts.push({ id: "whatsapp_link", label: "Has a WhatsApp link", value: p.whatsappLinks > 0 });
  facts.push({ id: "viewport", label: "Has a mobile viewport tag", value: p.viewport });
  facts.push({ id: "word_count", label: "Words of visible text", value: words });
  if (prices.length) facts.push({ id: "prices", label: "Price and offer wording", value: prices });
  if (trust.length) facts.push({ id: "trust_signals", label: "Trust signals (with surrounding words)", value: trust });

  const unknowns = [
    "The ad budget, targeting, cost per lead or sale, ROAS and sales numbers. These are private and cannot be seen from a public page.",
    "How much traffic this page gets and how well it converts.",
    "Whether the ads that send people to this page are profitable.",
  ];
  if (!p.title) unknowns.push("The page has no title tag, so its main promise could not be read from the title.");
  if (words < 40) unknowns.push("Very little text was readable. The page may build its content with JavaScript, so this view can be incomplete.");
  if (!p.viewport) unknowns.push("Mobile layout could not be confirmed (no viewport tag found). The page was not tested on a phone.");
  if (p.forms === 0) unknowns.push("No form was found in the page source. A form may load with JavaScript, or the page may use another way to get in touch.");
  return { facts, unknowns, excerpt: text.slice(0, 4000), visibleText: text };
}

export type AnalyzeDeps = {
  fetchPage?: (url: string) => Promise<SafeFetchResult>;
  now?: Date;
  /** null = AI not configured. undefined = use the configured provider when there is one. */
  provider?: AiProvider | null;
};

export async function analyzeLandingPage(url: string, deps: AnalyzeDeps = {}): Promise<Analysis> {
  const fetchPage = deps.fetchPage ?? (async (u: string) => (await import("@/lib/safe-fetch/safe-fetch")).safeFetchText(u));
  const page = await fetchPage(url);
  const { facts, unknowns, excerpt, visibleText } = extractFacts(page.text, page.url);
  const base: Analysis = {
    source_url: page.url, observed_at: (deps.now ?? new Date()).toISOString(), facts, hypotheses: [], recommended_tests: [], unknowns,
    limitations: [...LIMITATIONS], ai: "not_configured", raw_excerpt: excerpt, usage: null, dropped: 0,
  };
  let provider = deps.provider;
  if (provider === undefined) provider = aiConfigured() ? (await import("@/lib/ai")).getProvider() : null;
  if (!provider) return base;
  try {
    const r = await generateInsights(provider, facts, visibleText);
    return { ...base, ai: r.ai, hypotheses: r.hypotheses, recommended_tests: r.tests, dropped: r.dropped, usage: r.usage };
  } catch {
    return { ...base, ai: "failed" };
  }
}
