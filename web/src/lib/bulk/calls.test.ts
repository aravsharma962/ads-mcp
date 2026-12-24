import { beforeEach, describe, expect, it, vi } from "vitest";
import { CA, TA, seedDb } from "@/test/harness";

const hub = vi.hoisted(() => ({ callTool: vi.fn() }));
vi.mock("@/lib/hub", () => ({ callTool: hub.callTool, HubError: class extends Error {} }));

import { LaunchBody, launch } from "@/lib/launch/launch";
import { adsetCall, campaignCall, creativeCall, extractHash, readError, readSetup } from "./calls";
import { demoPlan } from "./demo";
import type { BulkPlan } from "./plan";

const plan = (o: Partial<BulkPlan> = {}): BulkPlan => ({ ...demoPlan(400), account: "act_111", ...o });
const setup = (p: BulkPlan) => { const r = readSetup(p); if (!r.ok) throw new Error(r.problems.join()); return r.setup; };
const GGN = { type: "city" as const, key: "1024", name: "Gurugram", region: "Haryana", region_id: "1728", country_code: "IN", radius: "25" };
beforeEach(() => { process.env.META_WRITES_ENABLED = "1"; hub.callTool.mockReset().mockResolvedValue({ data: { id: "120200000001" } }); });

describe("the campaign and ad set requests are the ones New campaign sends", () => {
  const form = { id: "998877665544", name: "F" };
  it.each<[string, Partial<BulkPlan>]>([
    ["leads on a website with a cost goal", {}], ["no cost goal", { use_goal: false }],
    ["sales", { objective: "OUTCOME_SALES" }], ["traffic", { objective: "OUTCOME_TRAFFIC" }],
    ["form", { destination: "form", form, cta: "SIGN_UP" }], ["WhatsApp", { destination: "whatsapp" }],
    ["a city, interests, similar people", { audience: { countries: "ae", places: [GGN], interests: [{ id: "6003", name: "Dentistry" }], ageMin: "25", ageMax: "55", gender: "female", similar: true } }],
    ["decimals", { daily_budget: "1999.99", target: "333.33" }],
  ])("%s", async (_n, o) => {
    const db = seedDb(), a = { ctx: { tenantId: TA }, db: db as any }, client = db.rows("clients").find((c) => c.id === CA) as any;
    const s = setup(plan(o));
    for (const [step, call] of [[s.campaign, campaignCall(s)], [{ ...s.adset, campaign_id: "120200000009" }, adsetCall(s, "120200000009")]] as const) {
      hub.callTool.mockClear();
      expect((await launch(a, client, LaunchBody.parse(step))).status).toBe(201);
      expect(hub.callTool.mock.calls[0][2]).toEqual({ external_id: "act_111", ...call });
      expect(JSON.stringify(call)).toContain('"status":"PAUSED"');
    }
  });
});

describe("the ad content", () => {
  it("uses the picture hash, and the right button for each destination", () => {
    const p = plan({ texts: [{ message: "Hi", headline: "Head", description: "More" }] });
    expect(creativeCall(setup(p), p, 1, "N", "a".repeat(32)).arguments).toEqual({
      name: "N", page_id: "100000000000001", image_hash: "a".repeat(32), message: "Hi", headline: "Head", description: "More", link_url: "https://example.com/book", call_to_action_type: "LEARN_MORE",
    });
    const w = plan({ destination: "whatsapp" });
    expect(creativeCall(setup(w), w, 2, "N", "h").arguments).toMatchObject({ destination: { type: "whatsapp" }, call_to_action_type: "WHATSAPP_MESSAGE" });
    expect(creativeCall(setup(w), w, 2, "N", "h").arguments).not.toHaveProperty("link_url");
    const f = plan({ destination: "form", cta: "SIGN_UP", form: { id: "998877665544", name: "F" } });
    expect(creativeCall(setup(f), f, 1, "N", "h").arguments).toMatchObject({ destination: { type: "lead_form", lead_form_id: "998877665544" }, call_to_action_type: "SIGN_UP" });
  });
  it("private and local web addresses never reach the builder", () => {
    for (const url of ["https://127.0.0.1/x.jpg", "https://10.0.0.5/x.jpg", "https://user:pw@example.com/a.jpg", "https://files.internal/a.jpg"]) {
      expect(readSetup(plan({ pictures: [{ media_kind: "image", source: "url", url, label: "" }] })).ok, url).toBe(false);
      if (!url.includes("@")) expect(readSetup(plan({ link_url: url })).ok, url).toBe(false);
    }
  });
});

describe("reading answers", () => {
  it("the hash comes only from the line after the success line", () => {
    const h = "0123456789abcdef0123456789abcdef";
    expect(extractHash(`Image uploaded successfully!\nHash: ${h}\nURL: https://x\nName: a`)).toBe(h);
    expect(extractHash({ hash: h })).toBe(h);
    for (const bad of [`Image uploaded successfully!\nName: a\nHash: ${h}`, `Hash: ${h}`, { id: h }, null, "Image uploaded successfully!\nHash: x y"]) expect(extractHash(bad)).toBeNull();
  });
  it("only a clear no counts as not done", () => {
    for (const m of ["MCP error -32602: Invalid parameter: bad page", "MCP error -32600: Duplicate: x", "forbidden: daily_budget must be between 1 and 100 (minor units)", "Refusing to download image_url: Failed to download image: HTTP 404", "Builder error (HTTP 404)."]) expect(readError(new Error(m)).kind, m).toBe("refused");
    for (const m of ["The data service is unavailable. Try again later.", "Builder is unreachable. It may be waking up; try again in a minute.", "Request timeout after 30000ms", "MCP error -32603: Meta API error: An unknown error occurred. Please retry.", "Builder error (HTTP 502).", "Builder returned an unreadable answer", "Data service error (500).", "Invalid response body while trying to fetch", "tool failed", "fetch failed", ""]) expect(readError(new Error(m)).kind, m).toBe("unknown");
    for (const m of ["Changes in Meta are not enabled on this platform.", "forbidden: budget cap is not configured", "Builder rejected the platform key (check BYADS_API_KEY).", "You do not have access to this account.", "MCP error -32600: Platform rate limit exceeded (Meta code 17). Wait", "MCP error -32600: Invalid or expired access token."]) expect(readError(new Error(m)).kind, m).toBe("halt");
  });
  it("never repeats Meta's or the builder's own words", () => {
    for (const m of ["MCP error -32602: secret EAAabc", "boom EAAabc", "MCP error -32600: rate limit EAAabc"]) expect(readError(new Error(m)).text).not.toMatch(/EAA|MCP|BYADS/);
  });
});
