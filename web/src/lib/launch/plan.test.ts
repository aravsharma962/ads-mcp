import { describe, expect, it } from "vitest";
import { idInText } from "./id-in-text";
import { planTarget } from "./plan";

describe("planTarget", () => {
  it("3,000 a day at 400 a lead", () => {
    expect(planTarget({ target: 400, dailyBudget: 3000, recentCost: 357 })).toEqual({ weekly: 52, enough_to_learn: true, budget_to_learn: 2900, warn_at: 800, pause_at: 1200, fit: "realistic" });
  });
  it("says when the target is below today's cost, or unknown", () => {
    expect(planTarget({ target: 300, dailyBudget: 500, recentCost: 357 })).toMatchObject({ fit: "hard", weekly: 11, enough_to_learn: false });
    expect(planTarget({ target: 300, dailyBudget: 500, recentCost: null })!.fit).toBe("unknown");
  });
  it("no plan from empty or bad numbers", () => {
    for (const n of [0, -1, NaN, Infinity]) { expect(planTarget({ target: n, dailyBudget: 500, recentCost: 1 })).toBeNull(); expect(planTarget({ target: 5, dailyBudget: n, recentCost: 1 })).toBeNull(); }
  });
});

describe("idInText", () => {
  it("reads the builder's own answers", () => {
    expect(idInText("Campaign created successfully!\nID: 120200000001\nName: Diwali\nStatus: PAUSED")).toBe("120200000001");
    expect(idInText("Ad set created successfully!\nID: 120200000002\nName: x")).toBe("120200000002");
  });
  it("never takes an id from a name or from an unrelated line", () => {
    expect(idInText("Campaign created successfully!\nName: ID: 999999\nStatus: PAUSED")).toBeNull();
    expect(idInText("Request failed\nID: 120200000001")).toBeNull();
    expect(idInText("")).toBeNull();
  });
});
