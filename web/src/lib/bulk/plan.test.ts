import { describe, expect, it } from "vitest";
import { demoPlan } from "./demo";
import { FIRST_PATTERN, budgetAdvice, checkPlan, firstPlan, needsReview, plannedAds, skipWithout, BulkPlan } from "./plan";
import { readSheet, splitCells } from "./sheet";

const good = (o: Partial<BulkPlan> = {}): BulkPlan => ({ ...demoPlan(400), account: "act_111", ...o });
const pic = (n: number) => ({ media_kind: "image" as const, source: "url" as const, url: `https://cdn.example.com/${n}.jpg`, label: "" });
const txt = (n: number) => ({ message: `Text ${n}`, headline: `Head ${n}`, description: "" });

describe("planned ads", () => {
  it("5 pictures x 3 texts = 15 ads, each with its own name", () => {
    const p = good({ campaign_name: "Diwali", pictures: [1, 2, 3, 4, 5].map(pic), texts: [1, 2, 3].map(txt), skip: ["2-1"] });
    const ads = plannedAds(p);
    expect(ads).toHaveLength(15);
    expect(new Set(ads.map((a) => a.name)).size).toBe(15);
    expect(ads[3]).toEqual({ key: "2-1", picture_no: 2, text_no: 1, name: "Diwali | Picture 2 | Text 1", on: false });
    expect(checkPlan(p)).toEqual([]);
  });
  it("a name in the campaign cannot act as a pattern, and line breaks go", () => {
    expect(plannedAds(good({ campaign_name: "A {text} $& \n B" }))[0].name).toBe("A {text} $& B | Picture 1 | Text 1");
  });
  it("left out ads keep their place when a picture or text is removed", () => {
    expect(skipWithout(["1-1", "2-1", "3-2"], "picture", 2)).toEqual(["1-1", "2-2"]);
    expect(skipWithout(["1-1", "2-2", "3-3"], "text", 1)).toEqual(["2-1", "3-2"]);
  });
});

describe("what still stops a plan", () => {
  it("an empty plan lists what is missing; the demo example is complete", () => {
    const p = checkPlan(firstPlan({ objective: "OUTCOME_LEADS", target: null }));
    for (const t of [/campaign a name/, /daily budget/, /pixel/, /Page ID/, /website link/, /one picture/, /main text is empty/]) expect(p.some((x) => t.test(x)), String(t)).toBe(true);
    expect(checkPlan(good())).toEqual([]);
  });
  it.each<[string, Partial<BulkPlan>, RegExp]>([
    ["budget under the target", { daily_budget: "300" }, /at least the cost of one/],
    ["http link", { link_url: "http://example.com" }, /https/],
    ["same picture twice", { pictures: [pic(1), pic(1)] }, /there twice/],
    ["same text twice", { texts: [txt(1), txt(1)] }, /exactly the same/],
    ["long headline", { texts: [{ ...txt(1), headline: "x".repeat(101) }] }, /Text 1: the headline has 101/],
    ["name without the text number", { pattern: "{campaign} {picture}" }, /both \{picture\} and \{text\}/],
    ["everything left out", { pictures: [pic(1)], texts: [txt(1)], skip: ["1-1"] }, /Every ad is left out/],
    ["form without a form", { destination: "form", cta: "SIGN_UP" }, /Choose a form/],
    ["WhatsApp for sales", { objective: "OUTCOME_SALES", destination: "whatsapp" }, /only with Leads/],
    ["no place", { audience: { ...demoPlan(1).audience, countries: "" } }, /at least one country/],
    ["child age", { audience: { ...demoPlan(1).audience, ageMin: "13" } }, /18 to 65/],
  ])("%s", (_n, o, re) => { expect(checkPlan(good(o)).join(" ")).toMatch(re); });
  it("only pictures are accepted as media, at most 10 x 5", () => {
    expect(BulkPlan.safeParse(good()).success).toBe(true);
    expect(BulkPlan.safeParse({ ...good(), pictures: [{ ...pic(1), media_kind: "video" }] }).success).toBe(false);
    expect(BulkPlan.safeParse({ ...good(), pictures: Array.from({ length: 11 }, (_, i) => pic(i)) }).success).toBe(false);
    expect(BulkPlan.safeParse({ ...good(), texts: [1, 2, 3, 4, 5, 6].map(txt) }).success).toBe(false);
    expect(BulkPlan.safeParse({ ...good(), tenant_id: "x" }).success).toBe(false);
  });
  it("health wording needs a person", () => {
    expect(needsReview(good({ texts: [txt(1)] }))).toBe(false);
    expect(needsReview(good({ texts: [{ ...txt(1), description: "Painless surgery" }] }))).toBe(true);
  });
});

describe("budget advice", () => {
  it("judges by results per ad and week", () => {
    expect(budgetAdvice({ target: "400", daily_budget: "3000" }, 15)).toMatchObject({ weekly: 52.5, perAd: 3.5, enough: true, maxAds: 17 });
    expect(budgetAdvice({ target: "400", daily_budget: "1000" }, 15)).toMatchObject({ enough: false, maxAds: 5 });
    expect(budgetAdvice({ target: "", daily_budget: "1000" }, 15)).toBeNull();
    expect(budgetAdvice({ target: "400", daily_budget: "1000" }, 0)).toBeNull();
  });
});

describe("rows from a spreadsheet", () => {
  it("tabs, a quoted cell with a line break, quotes inside a text", () => {
    const r = readSheet('Headline\tText\tDescription\r\nPick a time\t"Line one\nsaid ""hello"""\t\r\nToday\t"Best" they say\tFree\r\n', 5);
    expect(r.errors).toEqual([]);
    expect(r.texts).toEqual([{ message: 'Line one\nsaid "hello"', headline: "Pick a time", description: "" }, { message: '"Best" they say', headline: "Today", description: "Free" }]);
  });
  it("commas, with a clear reason for each bad row", () => {
    const r = readSheet(`text,headline\nGood text,Good head\n,No text\nOne, two, three,Head\n"One, two",Head two\nLong,${"x".repeat(101)}\n\nFifth,H5\nSixth,H6`, 3);
    expect(r.texts.map((t) => t.headline)).toEqual(["Good head", "Head two", "H5"]);
    expect(r.errors).toEqual([
      "Row 3: the main text is empty.", expect.stringMatching(/^Row 4 has 4 columns, the first row has 2\. Put a text/), expect.stringMatching(/^Row 6: the headline has 101 characters/), expect.stringMatching(/^Row 9 was left out/),
    ]);
  });
  it("needs a header it knows, and some rows", () => {
    expect(readSheet("Good text,Good head", 5).errors[0]).toMatch(/first row must name/);
    expect(readSheet("text,headline,phone\na,b,c", 5).errors[0]).toMatch(/"phone" is not known/);
    expect(readSheet("text,headline,text\na,b,c", 5).errors[0]).toMatch(/twice/);
    expect(readSheet("text,headline", 5).errors[0]).toMatch(/no rows/);
    expect(readSheet("  ", 5).errors).toHaveLength(1);
    expect(readSheet("x".repeat(20_001), 5).errors[0]).toMatch(/too much/);
  });
  it("many open quotes stay fast", () => {
    const t = Date.now();
    splitCells('",'.repeat(10_000), ",");
    expect(Date.now() - t).toBeLessThan(2000);
  });
});
it("the usual name is valid", () => { expect(FIRST_PATTERN).toMatch(/\{picture\}.*\{text\}/); });
