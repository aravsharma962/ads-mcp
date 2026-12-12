import { describe, it, expect, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { isBlockedIp, validatePublicUrl, SafeFetchError } from "./safe-fetch";

describe("isBlockedIp: IPv6 forms that must be blocked", () => {
  it.each([
    "::127.0.0.1", "::7f00:1", "::a00:1", "::10.0.0.1", "::c0a8:101", "::169.254.169.254", "::8.8.8.8",   // ::/96 IPv4-compatible (deprecated, never public)
    "0:0:0:0:0:0:7f00:1", "0000:0000:0000:0000:0000:0000:7f00:0001",                                      // same, long forms
    "::1", "::", "0:0:0:0:0:0:0:1",
    "fec0::1", "fec0:0:0:1::1", "feff::1",                                                                // site-local fec0::/10
    "fe80::1", "febf::1", "fe80::1%eth0",                                                                  // link-local (+ zone id)
    "fc00::1", "fdff::1",                                                                                  // unique local
    "ff02::1",                                                                                             // multicast
    "2001:0:4136:e378:8000:63bf:3fff:fdd2", "2001::1",                                                     // Teredo 2001::/32
    "2001:db8::1", "2001:0db8:85a3::8a2e:370:7334",                                                        // documentation
    "2002:7f00:1::1", "2002:c0a8:101::1",                                                                  // 6to4
    "64:ff9b::7f00:1", "0064:ff9b:0000:0000:0000:0000:7f00:0001", "64:ff9b:1::1",                          // NAT64
    "100::1",                                                                                              // discard-only 100::/64
    "::ffff:127.0.0.1", "::ffff:7f00:1", "0:0:0:0:0:ffff:7f00:1", "::ffff:10.1.2.3", "::ffff:a9fe:a9fe",   // IPv4-mapped to a private address
  ])("blocks %s", (ip) => {
    expect(isBlockedIp(ip)).toBe(true);
  });
});

describe("isBlockedIp: public IPv6 must still pass", () => {
  it.each(["2606:4700:4700::1111", "2a00:1450:4001::", "2a00:1450:4001:81b::200e", "2001:4860:4860::8888", "2620:fe::fe", "::ffff:8.8.8.8", "::ffff:808:808", "2001:4800::1", "2001:1::1"])("allows %s", (ip) => {
    expect(isBlockedIp(ip)).toBe(false);
  });
  it("garbage is blocked", () => {
    for (const s of ["", "gggg::1", "1:2:3", "::1::2", "1.2.3", "::ffff:999.1.1.1"]) expect(isBlockedIp(s)).toBe(true);
  });
});

describe("validatePublicUrl with IPv6 literals", () => {
  it.each(["http://[::127.0.0.1]/", "http://[::7f00:1]/", "http://[::a00:1]/", "http://[fec0::1]/", "http://[2001:0:4136:e378:8000:63bf:3fff:fdd2]/", "http://[::ffff:127.0.0.1]/", "http://[64:ff9b::7f00:1]/"])("blocks %s", (u) => {
    expect(() => validatePublicUrl(u)).toThrow(SafeFetchError);
  });
  it("allows a public IPv6 literal", () => {
    expect(validatePublicUrl("http://[2606:4700:4700::1111]/").hostname).toBe("[2606:4700:4700::1111]");
  });
});
