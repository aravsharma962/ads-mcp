import { afterAll, beforeAll, expect, it } from "vitest";
import { presetRange } from "./DateRange";

const tz = process.env.TZ;
beforeAll(() => { process.env.TZ = "Asia/Kolkata"; });
afterAll(() => { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; });

it("ends yesterday in the viewer's own time zone, also just after midnight in India", () => {
  expect(presetRange(7, new Date("2026-12-24T19:00:00Z"))).toEqual({ from: "2026-12-18", to: "2026-12-24" });   // 00:30 on the 25th
  expect(presetRange(7, new Date("2026-12-24T18:00:00Z"))).toEqual({ from: "2026-12-17", to: "2026-12-23" });   // 23:30 on the 24th
});
