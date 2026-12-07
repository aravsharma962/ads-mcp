import { describe, expect, it } from "vitest";
import { POST as launchPost } from "@/app/api/clients/[clientId]/launch/route";
import { PUT as autopilotPut } from "@/app/api/clients/[clientId]/autopilot/route";
import { POST as applyPost } from "@/app/api/clients/[clientId]/apply/route";

const ctx = { params: Promise.resolve({ clientId: "c1" }) };
const mk = (method: string, origin?: string) =>
  new Request("http://localhost/api/x", {
    method,
    headers: { host: "localhost", "content-type": "application/json", ...(origin ? { origin } : {}) },
    body: "{}",
  });

describe("cross-origin writes are blocked before any auth or database work", () => {
  it("blocks launch from another site", async () => {
    const r = await launchPost(mk("POST", "https://evil.example"), ctx);
    expect(r.status).toBe(403);
  });
  it("blocks autopilot settings from another site", async () => {
    const r = await autopilotPut(mk("PUT", "https://evil.example"), ctx);
    expect(r.status).toBe(403);
  });
  it("blocks apply with no Origin or Referer", async () => {
    const r = await applyPost(mk("POST"), ctx);
    expect(r.status).toBe(403);
  });
});
