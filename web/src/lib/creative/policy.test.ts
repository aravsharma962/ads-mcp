import { describe, it, expect } from "vitest";
import { checkCopyPolicy, POLICY_NOTE, MAX_POLICY_TEXT } from "./policy";

const cats = (t: string) => checkCopyPolicy(t).flags.map((f) => f.category);

describe("checkCopyPolicy: clean text", () => {
  it.each(["Book a free demo of our scheduling tool", "Fresh vegetables delivered to your door every Monday", "", "   "])("no flags for %j", (t) => {
    const r = checkCopyPolicy(t);
    expect(r.flags).toEqual([]);
    expect(r.needs_human_review).toBe(false);
  });
});

describe("checkCopyPolicy: guaranteed or absolute results", () => {
  it.each(["100% guarantee on results", "Guaranteed results in 7 days", "pakka result milega", "Risk-free, pakka guarantee", "100% guaranteed income", "गारंटी के साथ"])("flags %j", (t) => {
    expect(cats(t)).toContain("guaranteed_results");
  });
  it("is a warning, not an automatic review, when nothing else is wrong", () => {
    const r = checkCopyPolicy("Guaranteed fast delivery");
    expect(r.flags[0].severity).toBe("warn");
    expect(r.needs_human_review).toBe(false);
  });
});

describe("checkCopyPolicy: health and body claims always need a person", () => {
  it.each(["bina operation ilaaj", "Treatment for diabetes", "Cure arthritis fast", "Lose 10 kg in a month", "Hair fall solution", "बिना ऑपरेशन इलाज", "Gynecomastia treatment in Gurgaon", "Visit our clinic today", "Painless surgery"])("flags %j for review", (t) => {
    const r = checkCopyPolicy(t);
    expect(r.needs_human_review).toBe(true);
    expect(r.flags.some((f) => f.severity === "needs_human_review")).toBe(true);
  });
  it("before and after is its own category", () => {
    expect(cats("See the before and after photos")).toContain("before_after");
    expect(cats("pehle aur baad ke results")).toContain("before_after");
  });
  it("health with a guarantee reports both", () => {
    const c = cats("Guaranteed cure for diabetes");
    expect(c).toContain("guaranteed_results");
    expect(c).toContain("health_claim");
  });
});

describe("checkCopyPolicy: personal attributes", () => {
  it.each(["Are you diabetic?", "Your debt ends here", "Are you overweight? Try this", "Do you suffer from back pain?", "You are in debt, we can help"])("flags %j", (t) => {
    const r = checkCopyPolicy(t);
    expect(r.flags.map((f) => f.category)).toContain("personal_attributes");
    expect(r.needs_human_review).toBe(true);
  });
  it("does not flag a plain your", () => {
    expect(cats("Your order ships today")).not.toContain("personal_attributes");
  });
});

describe("checkCopyPolicy: special ad categories", () => {
  it.each([
    ["Home loan at 8.5% interest", "special_ad_category_credit"],
    ["3 BHK apartment for sale in Gurugram", "special_ad_category_housing"],
    ["We are hiring sales executives", "special_ad_category_employment"],
    ["Vote for change this election", "special_ad_category_social_issues"],
    ["Rental apartment near metro", "special_ad_category_housing"],
  ])("%j -> %s", (t, c) => {
    const r = checkCopyPolicy(t);
    expect(r.flags.map((f) => f.category)).toContain(c);
    expect(r.needs_human_review).toBe(true);
  });
});

describe("checkCopyPolicy: superlatives and endorsements", () => {
  it.each(["Best in India", "No.1 agency", "#1 rated tool", "World's best coffee"])("warns on %j", (t) => {
    expect(cats(t)).toContain("superlative");
  });
  it("flags a claim of platform approval", () => {
    expect(cats("Approved by Facebook")).toContain("platform_endorsement");
    expect(cats("Meta approved ad")).toContain("platform_endorsement");
  });
});

describe("checkCopyPolicy: output shape and limits", () => {
  it("never says the text is approved by Meta", () => {
    const r = checkCopyPolicy("Book a free demo");
    expect(r.note).toBe(POLICY_NOTE);
    expect(POLICY_NOTE.toLowerCase()).toContain("not");
    expect(POLICY_NOTE.toLowerCase()).toContain("meta");
  });
  it("reports the matched words and dedupes repeats", () => {
    const r = checkCopyPolicy("guaranteed results, guaranteed results, guaranteed results");
    expect(r.flags.filter((f) => f.category === "guaranteed_results").length).toBe(1);
    expect(r.flags[0].match.length).toBeLessThanOrEqual(60);
  });
  it("is case and spacing insensitive", () => {
    expect(cats("ARE   YOU   DIABETIC")).toContain("personal_attributes");
  });
  it("only scans the first part of a huge text and stays fast", () => {
    const t0 = Date.now();
    const r = checkCopyPolicy("a ".repeat(500_000) + " guaranteed results");
    expect(Date.now() - t0).toBeLessThan(500);
    expect(r.flags).toEqual([]);   // the claim sits past the scan limit
    expect(MAX_POLICY_TEXT).toBeLessThan(500_000);
  });
  it("does not match inside longer words", () => {
    expect(cats("Operations manager role")).not.toContain("health_claim");
  });
});
