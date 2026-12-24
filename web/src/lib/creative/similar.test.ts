import { describe, it, expect } from "vitest";
import { isNearDuplicate, overlap } from "./similar";

const c = (angle: string, hook: string, headline: string, primary_text: string) => ({ angle, hook, headline, primary_text });
const offer = c("The offer", "Free roof check this week in Pune", "Free roof inspection", "Our team visits, checks for leaks and gives you a written report. You pay nothing for the visit.");

describe("isNearDuplicate", () => {
  it("catches the same ad with a few words changed or in another case", () => {
    expect(isNearDuplicate(offer, c("Zero cost", "Free roof check this month in Pune!", "No-cost visit", "OUR TEAM visits, checks for leaks, and hands you a written report. You pay nothing for this visit."))).toBe(true);
  });
  it("catches a repeated angle, opening or headline alone", () => {
    const other = c("How it works", "Three steps and your terrace is dry", "Dry in 3 steps", "Call, book a slot, relax. A supervisor handles waterproofing while you work.");
    expect(isNearDuplicate(offer, other)).toBe(false);
    expect(isNearDuplicate(offer, { ...other, angle: "the OFFER" })).toBe(true);
    expect(isNearDuplicate(offer, { ...other, hook: offer.hook })).toBe(true);
    expect(isNearDuplicate(offer, { ...other, headline: "Free roof inspection!" })).toBe(true);
  });
  it("keeps two different ideas about the same business", () => {
    expect(isNearDuplicate(offer, c("The doubt", "Will they push me to buy a new roof?", "Honest advice, in writing", "Most leaks in Pune need a small repair. We show you photos of the leak before quoting, and you decide."))).toBe(false);
  });
  it("works on Hindi with whole words, not broken at the matras", () => {
    expect(overlap("छत की मुफ्त जाँच", "छत की मुफ्त जांच करवाएं")).toBeGreaterThan(0.3);
    expect(overlap("छत की मुफ्त जाँच", "दुकान के लिए नया बोर्ड")).toBe(0);
    expect(overlap("मुफ्त जाँच आज", "मुफ्त जाँच आज")).toBe(1);
  });
  it("is symmetric and never treats two empty texts as the same", () => {
    expect(overlap("a b roof", "roof pune")).toBe(overlap("roof pune", "a b roof"));
    expect(overlap("", "")).toBe(0);
  });
});
