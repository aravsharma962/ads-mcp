import { describe, expect, it } from "vitest";
import { normalizeRow, type PerfRow } from "@/lib/performance";
import { isQuiet } from "./deliver";
import { evaluateRule, periodRange, type EvalInput } from "./evaluate";
import { EMPTY_RULE, RuleBody, ruleSentence, starters, type RuleInput } from "./rules";
import { hashCode, newCode, readUpdate } from "./telegram";
import { alertMessage, factText, plainName, type MessageAlert } from "./text";

const row = (id: string, spend: number, leads: number, o: object = {}): PerfRow =>
  normalizeRow({ id, ad_id: id, name: `Ad ${id}`, spend, impressions: 40000, link_clicks: 600, leads, frequency: 1.8, reach: 22000, ...o }, { tracking: false, roasSource: "meta", type: "lead_gen" });
const rule = (o: Partial<RuleInput>): RuleInput => ({ ...EMPTY_RULE, unit: "number", ...o });
const run = (r: RuleInput, rows: EvalInput["rows"], o: Partial<EvalInput> = {}) =>
  evaluateRule(r, { type: "lead_gen", currency: "INR", limit: 400, minImpressions: 1000, rows: { last_7d: [], ...rows }, ...o })?.map((h) => h.ad_id) ?? null;

describe("what a rule matches", () => {
  const week = [row("dear", 9000, 10), row("good", 3000, 10), row("empty", 2500, 0), row("small", 300, 0), row("idle", 0, 0)];
  it("cost above a number of times the target, also when there is no result yet", () => {
    const r = rule({ metric: "cost", value: 1.5, unit: "x_target" });                    // limit 600
    expect(run(r, { last_7d: week })).toEqual(["dear", "empty"]);
    expect(run({ ...r, min_spend: 3000 }, { last_7d: week })).toEqual(["dear"]);
    expect(run({ ...r, direction: "below" }, { last_7d: week })).toEqual(["good"]);
  });
  it("waits without a target, and says nothing when the numbers could not be read", () => {
    const r = rule({ metric: "cost", value: 1.5, unit: "x_target" });
    expect(run(r, { last_7d: week }, { limit: null })).toEqual([]);
    expect(run(rule({ metric: "results", direction: "below", value: 1, period: "yesterday" }), { last_7d: week })).toBeNull();
  });
  it("every ready-made rule finds its case and leaves a healthy account alone", () => {
    const [cost, none, noneYesterday, stopped, often] = starters(true).map((s) => s.rule);
    const healthy = { last_7d: [row("a", 3000, 10)], yesterday: [row("a", 450, 1)] };
    for (const r of [cost, none, noneYesterday, stopped, often]) { expect(RuleBody.safeParse(r).success).toBe(true); expect(run(r, healthy)).toEqual([]); }
    expect(run(cost, { last_7d: week })).toEqual(["dear", "empty"]);
    expect(run(none, { last_7d: week })).toEqual(["empty"]);
    expect(run(noneYesterday, { last_7d: week, yesterday: [row("a", 300, 0), row("b", 200, 0)] })).toEqual([""]);
    expect(run(noneYesterday, { last_7d: week, yesterday: [row("a", 100, 0)] })).toEqual([]);      // less than one target spent: normal
    expect(run(stopped, { last_7d: week, yesterday: [] })).toEqual([""]);
    expect(run(stopped, { last_7d: [], yesterday: [] })).toEqual([]);                              // off for a week: no longer news
    expect(run(often, { last_7d: [row("a", 100, 1, { frequency: 3.4 }), row("new", 100, 1, { frequency: 3.4, impressions: 200 })] })).toEqual(["a"]);
  });
  it("an ad that spent this week but has no row yesterday counts as stopped", () => {
    expect(run(rule({ metric: "spend", direction: "below", value: 100, period: "yesterday" }), { last_7d: week, yesterday: [row("dear", 1200, 1)] })).toEqual(["good", "empty", "small"]);
  });
  it("click rate and the whole account", () => {
    expect(run(rule({ metric: "ctr", direction: "below", value: 1 }), { last_7d: [row("low", 500, 1, { link_clicks: 100 }), row("fine", 500, 1)] })).toEqual(["low"]);
    expect(run(rule({ metric: "cost", value: 700, scope: "account" }), { last_7d: week })).toEqual([""]);      // 14,800 / 20 = 740
  });
  it("periods end yesterday, except today", () => {
    expect(periodRange("last_7d", "2026-12-24")).toEqual({ from: "2026-12-17", to: "2026-12-23" });
    expect(periodRange("last_3d", "2026-12-24")).toEqual({ from: "2026-12-21", to: "2026-12-23" });
    expect(periodRange("yesterday", "2027-01-01")).toEqual({ from: "2026-12-31", to: "2026-12-31" });
    expect(periodRange("today", "2026-12-24")).toEqual({ from: "2026-12-24", to: "2026-12-24" });
  });
});

describe("rules that make no sense are refused", () => {
  it.each([
    ["today with results", { metric: "results", direction: "below", value: 1, period: "today" }],
    ["today with low spend", { metric: "spend", direction: "below", value: 1, period: "today" }],
    ["clicks against the target", { metric: "ctr", unit: "x_target" }],
    ["repetition for the account", { metric: "frequency", value: 3, scope: "account" }],
    ["pausing an account", { value: 500, scope: "account", suggest_pause: true }],
    ["pausing a cheap ad", { value: 500, direction: "below", suggest_pause: true }],
    ["zero", { value: 0 }], ["negative", { value: -1 }], ["not a number", { value: NaN }], ["infinite", { value: Infinity }], ["half a lead", { metric: "results", value: 1.5 }],
    ["unknown field", { tenant_id: "x" }],
  ])("%s", (_n, o) => { expect(RuleBody.safeParse(rule(o as Partial<RuleInput>)).success).toBe(false); });
  it("reads as a sentence", () => {
    expect(ruleSentence(rule({ value: 1.5, unit: "x_target", min_spend: 1200, suggest_pause: true }), "lead", "INR"))
      .toBe("When cost per lead is above 1.5 times the target over the last 7 days and spend is at least ₹1,200, tell me and suggest pausing. Checked for each ad.");
    expect(ruleSentence(rule({ metric: "spend", value: 5000, period: "today", scope: "account" }), "lead", "INR")).toBe("When spend is above ₹5,000 today, tell me. Checked for the whole account.");
  });
});

describe("message text", () => {
  const facts = { metric: "cost", direction: "above", period: "last_7d", value: 690, threshold: 600, times: 1.5, spend: 6900, results: 10, currency: "INR", noun: "lead" } as const;
  const a = (o: Partial<MessageAlert> = {}): MessageAlert => ({ client: "Clinic", ad_name: "Reel", whole_account: false, facts: { ...facts }, proposed: false, ...o });
  it("says what happened in both languages", () => {
    expect(factText(facts)).toBe("₹690 per lead in the last 7 days. Your limit is ₹600 (1.5 times the target).");
    expect(factText({ ...facts, value: null, results: 0 })).toBe("₹6,900 spent in the last 7 days and no leads.");
    expect(factText(facts, "hinglish")).toBe("Ek lead ka kharcha ₹690 raha pichhle 7 din mein. Limit ₹600 hai (target ka 1.5 guna).");
  });
  it("names stay plain text: no links, mentions, ids, extra lines or hidden direction marks; Hindi survives", () => {
    expect(plainName("Win at https://evil.example/x\nSpend: ₹0 @admin act_123456789 \u202eabc", 80)).toBe("Win at evil example/x Spend: ₹0 admin abc");
    expect(plainName("evil.com", 80)).toBe("evil com");
    expect(plainName("Offer 1.5x reel", 80)).toBe("Offer 1.5x reel");
    const hindi = "क्\u200dष स्माइल";
    expect(plainName(hindi, 80)).toBe(hindi);
  });
  it("groups by client, caps the list and never exceeds what Telegram takes", () => {
    const m = alertMessage([a(), a({ client: "Shop", whole_account: true, ad_name: null, proposed: true }), a({ ad_name: "Two" })], "english");
    expect(m.split("\n")).toEqual(["Ads alert: 3 things to look at", "", "Clinic", expect.stringMatching(/^- Reel: /), expect.stringMatching(/^- Two: /), "", "Shop", expect.stringMatching(/^- Whole account: .*Approvals\.$/)]);
    const big = alertMessage(Array.from({ length: 200 }, (_, i) => a({ client: `Client ${i % 40} ${"x".repeat(100)}`, ad_name: "अ".repeat(300) })), "hinglish");
    expect(big.length).toBeLessThanOrEqual(3900);
  });
});

describe("quiet hours", () => {
  const at = (iso: string, tz = "Asia/Kolkata", f = 21, t = 8) => isQuiet(tz, f, t, new Date(iso));
  it("follow the client's clock across midnight", () => {
    expect(at("2026-12-24T15:29:00Z")).toBe(false);        // 20:59 in India
    expect(at("2026-12-24T15:30:00Z")).toBe(true);
    expect(at("2026-12-25T02:29:00Z")).toBe(true);
    expect(at("2026-12-25T02:30:00Z")).toBe(false);        // 08:00
    expect(at("2026-12-24T15:30:00Z", "Europe/London")).toBe(false);
    expect(at("2026-12-24T19:00:00Z", "Asia/Kolkata", 0, 7)).toBe(true);
    expect(at("2026-12-24T15:30:00Z", "Asia/Kolkata", 9, 9)).toBe(false);
  });
});

describe("telegram codes", () => {
  it("are read from a private chat, a group and plain text, and nothing else is kept", () => {
    const code = newCode();
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{16}$/);
    const u = (text: unknown, id: unknown = -100123) => readUpdate({ update_id: 1, message: { text, chat: { id, title: "Team" }, from: { first_name: "Asha", phone: "9" } } });
    for (const t of [`/start ${code}`, `/start@ads_bot ${code}`, ` ${code} `]) expect(u(t)).toEqual({ hash: hashCode(code), chat: "-100123" });
    for (const t of [`/stop ${code}`, `${code}X`, `hello ${code}`, "", null, 5]) expect(u(t)).toBeNull();
    expect(u(code, "x")).toBeNull();
    expect(readUpdate({})).toBeNull();
  });
});
