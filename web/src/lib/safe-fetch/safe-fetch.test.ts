import { describe, it, expect, vi, afterEach } from "vitest";
vi.mock("server-only", () => ({}));
import http from "node:http";
import type { AddressInfo } from "node:net";
import { isBlockedIp, validatePublicUrl, safeFetchText, SafeFetchError } from "./safe-fetch";

describe("isBlockedIp", () => {
  it.each(["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "0.0.0.0", "100.64.0.1", "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "fc00::1", "fd12::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:7f00:1", "64:ff9b::1", "not-an-ip"])("blocks %s", (ip) => {
    expect(isBlockedIp(ip)).toBe(true);
  });
  it.each(["8.8.8.8", "1.1.1.1", "93.184.216.34", "172.32.0.1", "172.15.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"])("allows %s", (ip) => {
    expect(isBlockedIp(ip)).toBe(false);
  });
});

describe("validatePublicUrl", () => {
  it.each(["ftp://example.com/x", "file:///etc/passwd", "javascript:alert(1)", "gopher://example.com", "notaurl", ""])("rejects %s", (u) => {
    expect(() => validatePublicUrl(u)).toThrow(SafeFetchError);
  });
  it.each(["http://localhost/", "http://LOCALHOST:80/", "http://app.localhost/", "http://127.0.0.1/", "http://[::1]/", "http://169.254.169.254/latest/meta-data/", "http://10.0.0.5/", "http://intranet/", "http://db.internal/", "http://printer.local/", "http://user:pw@example.com/", "https://example.com:8443/", "http://example.com:22/", "http://2130706433/"])("blocks %s", (u) => {
    expect(() => validatePublicUrl(u)).toThrow(SafeFetchError);
  });
  it("accepts a normal public address", () => {
    expect(validatePublicUrl("https://example.com/page?x=1").hostname).toBe("example.com");
  });
});

describe("safeFetchText", () => {
  let server: http.Server | null = null;
  afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())).then(() => { server = null; }));
  const start = (handler: http.RequestListener) => new Promise<number>((resolve) => { server = http.createServer(handler).listen(0, "127.0.0.1", () => resolve((server!.address() as AddressInfo).port)); });
  const loop = (host: string, port: number, path = "/") => `http://${host}:${port}${path}`;
  const allowAll = { _isAllowedIp: () => true, _allowPlainPorts: true };
  const lookupTo = (ip: string) => ((_h: string, _o: unknown, cb: (...a: unknown[]) => void) => cb(null, [{ address: ip, family: 4 }])) as never;

  it("refuses a hostname that resolves to a private address (default policy)", async () => {
    const port = await start((_q, s) => { s.end("secret"); });
    await expect(safeFetchText(loop("example.com", port), { _lookup: lookupTo("127.0.0.1"), _allowPlainPorts: true })).rejects.toMatchObject({ code: "blocked" });
  });
  it("refuses when any one of several resolved addresses is private", async () => {
    const mixed = ((_h: string, _o: unknown, cb: (...a: unknown[]) => void) => cb(null, [{ address: "8.8.8.8", family: 4 }, { address: "10.0.0.1", family: 4 }])) as never;
    await expect(safeFetchText("http://example.com/", { _lookup: mixed })).rejects.toMatchObject({ code: "blocked" });
  });
  it("fetches text and returns the final url", async () => {
    const port = await start((_q, s) => { s.setHeader("content-type", "text/html; charset=utf-8"); s.end("<h1>Hello</h1>"); });
    const r = await safeFetchText(loop("example.com", port), { ...allowAll, _lookup: lookupTo("127.0.0.1") });
    expect(r.status).toBe(200);
    expect(r.text).toBe("<h1>Hello</h1>");
  });
  it("rejects a redirect to a blocked address before connecting", async () => {
    const port = await start((_q, s) => { s.statusCode = 302; s.setHeader("location", "http://169.254.169.254/latest/meta-data/"); s.end(); });
    await expect(safeFetchText(loop("example.com", port), { ...allowAll, _lookup: lookupTo("127.0.0.1") })).rejects.toMatchObject({ code: "blocked" });
  });
  it("follows a safe redirect and stops after too many", async () => {
    let n = 0;
    const port = await start((_q, s) => { n++; s.statusCode = 302; s.setHeader("location", `/hop${n}`); s.end(); });
    await expect(safeFetchText(loop("example.com", port), { ...allowAll, _lookup: lookupTo("127.0.0.1") })).rejects.toMatchObject({ code: "too_many_redirects" });
    expect(n).toBe(4);
  });
  it("rejects binary content types", async () => {
    const port = await start((_q, s) => { s.setHeader("content-type", "application/octet-stream"); s.end("x"); });
    await expect(safeFetchText(loop("example.com", port), { ...allowAll, _lookup: lookupTo("127.0.0.1") })).rejects.toMatchObject({ code: "bad_type" });
  });
  it("stops reading past the size cap", async () => {
    const port = await start((_q, s) => { s.setHeader("content-type", "text/plain"); s.end("a".repeat(5000)); });
    await expect(safeFetchText(loop("example.com", port), { ...allowAll, _lookup: lookupTo("127.0.0.1"), maxBytes: 1000 })).rejects.toMatchObject({ code: "too_large" });
  });
  it("times out a server that never answers", async () => {
    const port = await start(() => { /* never respond */ });
    await expect(safeFetchText(loop("example.com", port), { ...allowAll, _lookup: lookupTo("127.0.0.1"), timeoutMs: 150 })).rejects.toMatchObject({ code: "timeout" });
  });
  it("turns a non-2xx answer into a safe error", async () => {
    const port = await start((_q, s) => { s.statusCode = 500; s.setHeader("content-type", "text/plain"); s.end("stack trace with secrets"); });
    const e = await safeFetchText(loop("example.com", port), { ...allowAll, _lookup: lookupTo("127.0.0.1") }).catch((x) => x);
    expect(e).toBeInstanceOf(SafeFetchError);
    expect(e.message).not.toContain("secrets");
  });
});
