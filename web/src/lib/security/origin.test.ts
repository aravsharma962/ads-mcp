import { afterEach, describe, expect, it } from "vitest";
import { assertSameOrigin } from "./origin";

const URL_ = "https://app.example.com/api/x";
const r = (method: string, headers: Record<string, string> = {}) => new Request(URL_, { method, headers: { host: "app.example.com", ...headers } });

afterEach(() => { delete process.env.APP_ALLOWED_ORIGINS; });

describe("assertSameOrigin", () => {
  it("allows a same-origin POST", () => {
    expect(assertSameOrigin(r("POST", { origin: "https://app.example.com" }))).toBeNull();
  });
  it("blocks a cross-origin POST with 403 cross_origin_blocked", async () => {
    const res = assertSameOrigin(r("POST", { origin: "https://evil.example.net" }));
    expect(res?.status).toBe(403);
    expect(await res!.json()).toEqual({ error: "cross_origin_blocked" });
  });
  it("blocks a mutating request with no Origin and no Referer", () => {
    for (const m of ["POST", "PUT", "PATCH", "DELETE"]) expect(assertSameOrigin(r(m))?.status).toBe(403);
  });
  it("does not touch GET, HEAD or OPTIONS", () => {
    for (const m of ["GET", "HEAD", "OPTIONS"]) expect(assertSameOrigin(r(m, { origin: "https://evil.example.net" }))).toBeNull();
  });
  it("blocks a malformed or null Origin", () => {
    expect(assertSameOrigin(r("POST", { origin: "not a url" }))?.status).toBe(403);
    expect(assertSameOrigin(r("POST", { origin: "null" }))?.status).toBe(403);
    expect(assertSameOrigin(r("POST", { origin: "javascript://app.example.com" }))?.status).toBe(403);
  });
  it("falls back to Referer when Origin is absent", () => {
    expect(assertSameOrigin(r("PUT", { referer: "https://app.example.com/clients/1" }))).toBeNull();
    expect(assertSameOrigin(r("PUT", { referer: "https://evil.example.net/p" }))?.status).toBe(403);
  });
  it("allows an extra origin listed in APP_ALLOWED_ORIGINS and nothing else", () => {
    process.env.APP_ALLOWED_ORIGINS = "https://admin.example.com/, https://other.example.org";
    expect(assertSameOrigin(r("POST", { origin: "https://admin.example.com" }))).toBeNull();
    expect(assertSameOrigin(r("POST", { origin: "https://nope.example.com" }))?.status).toBe(403);
  });
  it("prefers x-forwarded-host over host", () => {
    const req = new Request(URL_, { method: "POST", headers: { host: "internal:3000", "x-forwarded-host": "app.example.com", origin: "https://app.example.com" } });
    expect(assertSameOrigin(req)).toBeNull();
  });
  it("lets a secret-bearing machine request through only when the route opts in", () => {
    const h = { "x-cron-secret": "s" };
    expect(assertSameOrigin(r("POST", h), { allowMachine: true })).toBeNull();
    expect(assertSameOrigin(r("POST", h))?.status).toBe(403);
    expect(assertSameOrigin(r("POST"), { allowMachine: true })?.status).toBe(403);
  });
  it("does not match a host that merely ends with ours", () => {
    expect(assertSameOrigin(r("POST", { origin: "https://evilapp.example.com" }))?.status).toBe(403);
  });
});
