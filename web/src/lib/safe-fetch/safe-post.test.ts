import { afterEach, describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { safeFetchImage } from "./safe-fetch";
import { safePostJson, validateWebhookUrl } from "./safe-post";

let server: http.Server | null = null;
afterEach(async () => { await new Promise<void>((r) => (server ? server.close(() => r()) : r())); server = null; });
const start = (h: http.RequestListener) => new Promise<number>((resolve) => { server = http.createServer(h).listen(0, "127.0.0.1", () => resolve((server!.address() as AddressInfo).port)); });
const lookupTo = (ip: string) => ((_h: string, _o: unknown, cb: (...a: unknown[]) => void) => cb(null, [{ address: ip, family: 4 }])) as never;
const local = { _allowPlainHttp: true, _isAllowedIp: () => true, _lookup: lookupTo("127.0.0.1") };

describe("validateWebhookUrl", () => {
  it.each(["http://example.com/x", "https://example.com:8443/", "https://example.com:80/", "https://localhost/", "https://10.0.0.1/", "https://[::1]/", "https://a:b@example.com/", "https://x.internal/", "nope"])("refuses %s", (u) => {
    expect(() => validateWebhookUrl(u)).toThrow();
  });
  it("accepts a public https address", () => { expect(validateWebhookUrl("https://hooks.example.com/a?k=1").hostname).toBe("hooks.example.com"); });
});

describe("safePostJson", () => {
  it("sends the exact body and headers, and returns the status", async () => {
    let got: unknown = null;
    const port = await start((q, s) => { let b = ""; q.on("data", (c) => { b += c; }); q.on("end", () => { got = { m: q.method, b, sig: q.headers["x-sig"] }; s.statusCode = 202; s.end("ignored"); }); });
    expect(await safePostJson(`http://example.com:${port}/`, '{"t":"नमस्ते"}', { "x-sig": "abc" }, local)).toBe(202);
    expect(got).toEqual({ m: "POST", b: '{"t":"नमस्ते"}', sig: "abc" });
  });
  it("does not follow a redirect", async () => {
    let n = 0;
    const port = await start((_q, s) => { n++; s.statusCode = 307; s.setHeader("location", "/again"); s.end(); });
    expect(await safePostJson(`http://example.com:${port}/`, "{}", {}, local)).toBe(307);
    expect(n).toBe(1);
  });
  it("refuses a name that resolves to a private address, and plain http", async () => {
    await expect(safePostJson("https://example.com/", "{}", {}, { _lookup: lookupTo("10.0.0.5") })).rejects.toMatchObject({ code: "blocked" });
    await expect(safePostJson("http://example.com/", "{}", {})).rejects.toMatchObject({ code: "invalid_url" });
  });
  it("gives up on a silent server", async () => {
    const port = await start(() => { /* never answers */ });
    await expect(safePostJson(`http://example.com:${port}/`, "{}", {}, { ...local, timeoutMs: 100 })).rejects.toMatchObject({ code: "timeout" });
    server!.closeAllConnections();
  });
});

describe("safeFetchImage", () => {
  const opts = { _isAllowedIp: () => true, _allowPlainPorts: true, _lookup: lookupTo("127.0.0.1") };
  it("returns the exact bytes, and refuses other types", async () => {
    const bytes = Buffer.from([0x89, 0x50, 0xff, 0x00, 0xfe]);
    const port = await start((q, s) => { s.setHeader("content-type", q.url === "/svg" ? "image/svg+xml" : "image/png"); s.end(bytes); });
    expect((await safeFetchImage(`http://example.com:${port}/a`, opts)).equals(bytes)).toBe(true);
    await expect(safeFetchImage(`http://example.com:${port}/svg`, opts)).rejects.toMatchObject({ code: "bad_type" });
    await expect(safeFetchImage(`http://example.com:${port}/a`, { ...opts, maxBytes: 3 })).rejects.toMatchObject({ code: "too_large" });
  });
});
