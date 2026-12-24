/** The bulk plan: what the owner fills in, the ads it adds up to and what is still wrong. Safe to import in the browser. */
import { z } from "zod";
import { PAUSE_MULTIPLE } from "@/lib/actions/target-check";
import { checkCopyPolicy, type PolicyFlag } from "@/lib/creative/policy";
import { Interest, MAX_INTERESTS, MAX_PLACES, RADIUS_MAX_KM, RADIUS_MIN_KM, Place, placesProblem, reachOf } from "@/lib/launch/targeting";

export const MAX_PICTURES = 10;
export const MAX_TEXTS = 5;
export const MAX_ADS = 50;
/** The same limits as New campaign. */
export const MAX_MESSAGE = 500;
export const MAX_HEADLINE = 100;
export const MAX_DESCRIPTION = 200;
export const FIRST_PATTERN = "{campaign} | Picture {picture} | Text {text}";

const s = (max: number) => z.string().max(max).default("");
/** A video would need a video id and a cover picture; only pictures are accepted today. */
const Picture = z.discriminatedUnion("source", [
  z.object({ media_kind: z.literal("image").default("image"), source: z.literal("library"), image_id: z.string().uuid(), label: s(200) }),
  z.object({ media_kind: z.literal("image").default("image"), source: z.literal("url"), url: z.string().max(2000), label: s(200) }),
]);
export type BulkPicture = z.infer<typeof Picture>;
/** Longer than an ad may be, so a draft with a text that is too long can still be saved and fixed later. */
const Text = z.object({ message: s(2000), headline: s(300), description: s(500) });
export type BulkText = z.infer<typeof Text>;

const Audience = z.object({
  countries: s(300), places: z.array(z.object({ type: z.enum(["city", "region"]), key: z.string().regex(/^\d{1,20}$/), name: z.string().min(1).max(120), country_code: z.string().max(5), region: z.string().max(120).optional(), region_id: z.string().regex(/^\d{1,20}$/).optional(), radius: s(10) })).max(MAX_PLACES).default([]),
  interests: z.array(Interest).max(MAX_INTERESTS).default([]),
  ageMin: s(5), ageMax: s(5), gender: z.enum(["all", "male", "female"]).default("all"), similar: z.boolean().default(false),
});

/** A draft keeps the boxes exactly as typed. `checkPlan` says what is missing before it may start. */
export const BulkPlan = z.object({
  account: s(64),
  /** Set when the ads go into the ad set of an earlier bulk run. The server then takes the setup from that run. */
  add_to: z.union([z.literal(""), z.string().uuid()]).default(""),
  campaign_name: s(200), adset_name: s(200),
  objective: z.enum(["OUTCOME_TRAFFIC", "OUTCOME_SALES", "OUTCOME_LEADS"]).default("OUTCOME_LEADS"),
  destination: z.enum(["website", "form", "whatsapp"]).default("website"),
  pixel_id: s(40), target: s(20), use_goal: z.boolean().default(true), daily_budget: s(20),
  audience: Audience,
  page_id: s(40), form: z.object({ id: z.string().regex(/^\d{5,30}$/), name: s(200) }).nullable().default(null),
  link_url: s(2000), cta: s(40),
  pictures: z.array(Picture).max(MAX_PICTURES).default([]),
  texts: z.array(Text).max(MAX_TEXTS).default([]),
  pattern: s(200),
  /** Combinations left out, as "picture-text", counted from 1. */
  skip: z.array(z.string().regex(/^\d{1,2}-\d$/)).max(MAX_PICTURES * MAX_TEXTS).default([]),
}).strict();
export type BulkPlan = z.infer<typeof BulkPlan>;
export type BulkObjective = BulkPlan["objective"];

export const firstPlan = (o: { objective: BulkObjective; target: number | null }): BulkPlan => ({
  account: "", add_to: "", campaign_name: "", adset_name: "", objective: o.objective, destination: "website", pixel_id: "",
  target: o.target ? String(o.target) : "", use_goal: true, daily_budget: "",
  audience: { countries: "IN", places: [], interests: [], ageMin: "21", ageMax: "45", gender: "all", similar: false },
  page_id: "", form: null, link_url: "", cta: "LEARN_MORE", pictures: [], texts: [{ message: "", headline: "", description: "" }], pattern: FIRST_PATTERN, skip: [],
});

/** What belongs to the ad set and so cannot differ when ads are added to it. */
export const SETUP_KEYS = ["account", "campaign_name", "adset_name", "objective", "destination", "pixel_id", "target", "use_goal", "daily_budget", "audience", "page_id"] as const;
export const withSetupOf = (p: BulkPlan, source: BulkPlan): BulkPlan => ({ ...p, ...Object.fromEntries(SETUP_KEYS.map((k) => [k, source[k]])) });

export const FORM_BUTTONS = ["SIGN_UP", "LEARN_MORE", "GET_QUOTE"];
export const SITE_BUTTONS = ["LEARN_MORE", "SHOP_NOW", "SIGN_UP", "CONTACT_US", "GET_QUOTE", "ORDER_NOW"];

export const countriesOf = (p: BulkPlan) => p.audience.countries.split(",").map((c) => c.trim().toUpperCase()).filter(Boolean);
export const placesOf = (p: BulkPlan): Place[] => p.audience.places.map(({ radius, ...x }) => ({ ...x, ...(x.type === "city" && radius.trim() ? { radius_km: Number(radius) } : {}) }));
export const planReach = (p: BulkPlan) => reachOf(countriesOf(p), placesOf(p));
export const isConversion = (p: BulkPlan) => p.objective !== "OUTCOME_TRAFFIC";
/** The cost Meta is asked to stay near, or null. */
export const goalOf = (p: BulkPlan): number | null => (isConversion(p) && p.use_goal && Number(p.target) > 0 ? Number(p.target) : null);

export type PlannedAd = { key: string; picture_no: number; text_no: number; name: string; on: boolean };
const oneLine = (v: string) => v.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").replace(/\s+/g, " ").trim();
/** Every picture with every text, in order. */
export function plannedAds(p: BulkPlan): PlannedAd[] {
  const skip = new Set(p.skip);
  return p.pictures.flatMap((_, pi) => p.texts.map((t, ti) => {
    const key = `${pi + 1}-${ti + 1}`;
    const word: Record<string, string> = { campaign: p.campaign_name.slice(0, 80), picture: String(pi + 1), text: String(ti + 1), headline: t.headline.slice(0, 60) };
    return { key, picture_no: pi + 1, text_no: ti + 1, name: oneLine(p.pattern.replace(/\{(campaign|picture|text|headline)\}/g, (_m, w: string) => word[w])).slice(0, 200), on: !skip.has(key) };
  }));
}
/** Skipped combinations after picture or text number `n` is taken away: later numbers move up by one. */
export function skipWithout(skip: string[], part: "picture" | "text", n: number): string[] {
  const at = part === "picture" ? 0 : 1;
  return skip.flatMap((k) => {
    const v = k.split("-").map(Number);
    if (v[at] === n) return [];
    if (v[at] > n) v[at]--;
    return [v.join("-")];
  });
}

export const textFlags = (t: BulkText): PolicyFlag[] => checkCopyPolicy([t.message, t.headline, t.description].filter(Boolean).join("\n")).flags;
export const needsReview = (p: BulkPlan) => p.texts.some((t) => textFlags(t).some((f) => f.severity === "needs_human_review"));

const id = (v: string) => /^\d{5,30}$/.test(v.trim());
const https = (v: string) => /^https:\/\/[^\s/]+\.[^\s/]+/i.test(v.trim());
const samePicture = (x: BulkPicture) => (x.source === "library" ? x.image_id : x.url.trim());

/** Why one text cannot be used, or null. */
export function textProblem(t: BulkText): string | null {
  if (!t.message.trim()) return "the main text is empty.";
  if (!t.headline.trim()) return "the headline is empty.";
  if (t.message.trim().length > MAX_MESSAGE) return `the main text has ${t.message.trim().length} characters, the limit is ${MAX_MESSAGE}.`;
  if (t.headline.trim().length > MAX_HEADLINE) return `the headline has ${t.headline.trim().length} characters, the limit is ${MAX_HEADLINE}.`;
  if (t.description.trim().length > MAX_DESCRIPTION) return `the description has ${t.description.trim().length} characters, the limit is ${MAX_DESCRIPTION}.`;
  return null;
}

/** Everything that still stops the plan, in the order of the page. Empty means ready. */
export function checkPlan(p: BulkPlan): string[] {
  const out: string[] = [];
  const need = (ok: unknown, text: string) => { if (!ok) out.push(text); };
  const conv = isConversion(p), age = [Number(p.audience.ageMin), Number(p.audience.ageMax)];
  need(p.account, "Choose an ad account.");
  need(p.campaign_name.trim(), "Give the campaign a name.");
  need(p.adset_name.trim(), "Give the ad set a name.");
  need(Number(p.daily_budget) > 0, "Enter a daily budget.");
  if (goalOf(p) !== null && Number(p.daily_budget) > 0) need(Number(p.daily_budget) >= Number(p.target), "The daily budget must be at least the cost of one result.");
  need(p.destination === "website" || p.objective === "OUTCOME_LEADS", "Forms and WhatsApp work only with Leads.");
  if (conv && p.destination === "website") need(id(p.pixel_id), "Enter the pixel ID (numbers only).");
  const countries = countriesOf(p);
  if (countries.some((c) => !/^[A-Z]{2}$/.test(c))) out.push("Use 2-letter country codes, for example IN or AE.");
  else { const m = placesProblem(countries, placesOf(p)); if (m) out.push(`${m.charAt(0).toUpperCase()}${m.slice(1)}.`); }
  need(p.audience.places.every((x) => x.radius.trim() === "" || (/^\d+$/.test(x.radius.trim()) && Number(x.radius) >= RADIUS_MIN_KM && Number(x.radius) <= RADIUS_MAX_KM)), `A radius must be ${RADIUS_MIN_KM} to ${RADIUS_MAX_KM} km.`);
  need(age.every((n) => Number.isInteger(n) && n >= 18 && n <= 65) && age[0] <= age[1], "Ages must be from 18 to 65, the lower one first.");
  need(id(p.page_id), "Enter the Facebook Page ID (numbers only).");
  if (p.destination === "website") need(https(p.link_url), "Enter the website link, starting with https.");
  if (p.destination === "form") need(p.form, "Choose a form.");
  if (p.destination !== "whatsapp") need((p.destination === "form" ? FORM_BUTTONS : SITE_BUTTONS).includes(p.cta), "Choose a button.");
  need(p.pictures.length, "Add at least one picture.");
  p.pictures.forEach((x, i) => { if (x.source === "url" && !https(x.url)) out.push(`Picture ${i + 1} needs a web address that starts with https.`); });
  if (new Set(p.pictures.map(samePicture)).size !== p.pictures.length) out.push("The same picture is there twice.");
  need(p.texts.length, "Add at least one text.");
  p.texts.forEach((t, i) => { const m = textProblem(t); if (m) out.push(`Text ${i + 1}: ${m}`); });
  if (new Set(p.texts.map((t) => [t.message.trim(), t.headline.trim(), t.description.trim()].join("\n"))).size !== p.texts.length) out.push("Two texts are exactly the same.");
  const ads = plannedAds(p), on = ads.filter((a) => a.on);
  if (ads.length) need(on.length, "Every ad is left out. Tick at least one.");
  if (on.length > MAX_ADS) out.push(`This makes ${on.length} ads. One run can make at most ${MAX_ADS}.`);
  if (!/\{picture\}/.test(p.pattern) || !/\{text\}/.test(p.pattern)) out.push("The ad name needs both {picture} and {text}, so every ad gets its own name.");
  return out;
}

export type BudgetAdvice = { weekly: number; perAd: number; enough: boolean; /** How many ads this budget can judge in a week. */ maxAds: number };
/**
 * What the budget means per ad. An ad without a result is judged after it has spent PAUSE_MULTIPLE times the target, so
 * fewer results per ad and week than that is too little to tell the ads apart. null without a target or a budget.
 */
export function budgetAdvice(p: Pick<BulkPlan, "target" | "daily_budget">, ads: number): BudgetAdvice | null {
  const target = Number(p.target), budget = Number(p.daily_budget);
  if (!(target > 0) || !(budget > 0) || !Number.isFinite(target + budget) || ads < 1) return null;
  const weekly = (budget * 7) / target;
  return { weekly, perAd: weekly / ads, enough: weekly / ads >= PAUSE_MULTIPLE, maxAds: Math.floor(weekly / PAUSE_MULTIPLE) };
}
