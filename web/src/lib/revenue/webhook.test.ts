import { describe, it, expect } from "vitest";
import { createHmac } from "node:crypto";
import { deriveSecret, signPayload, verifySignature, timestampOk, parseEvent, MAX_SKEW_SECONDS } from "./webhook";

const KEY = "master-key-for-tests-0123456789abcdef";
const CID = "ca000000-0000-4000-8000-000000000001";
const NOW = Date.parse("2026-12-08T10:00:00Z");
const good = (o: Record<string, unknown> = {}) => ({
  dedup_key: "evt-1", lead_ref: "L-123", campaign_id: "120001", adset_id: "120002", ad_id: "120003",
  event_name: "sale", event_time: "2026-12-08T09:00:00Z", revenue: 4500, currency: "inr", consent: true, ...o,
});

describe("deriveSecret / signing", () => {
  it("derives a stable per-client, per-version secret from the master key", () => {
    const s = deriveSecret(KEY, CID, 1);
    expect(s).toBe(createHmac("sha256", KEY).update(`${CID}:1`).digest("hex"));
    expect(deriveSecret(KEY, CID, 1)).toBe(s);
    expect(deriveSecret(KEY, CID, 2)).not.toBe(s);
    expect(deriveSecret(KEY, "cb000000-0000-4000-8000-000000000001", 1)).not.toBe(s);
    expect(deriveSecret("another-master-key-aaaaaaaaaaaaaaaaaaa", CID, 1)).not.toBe(s);
  });
  it("signs `${timestamp}.${body}` as sha256=hex", () => {
    const sig = signPayload("sek", "1700000000", '{"a":1}');
    expect(sig).toBe("sha256=" + createHmac("sha256", "sek").update('1700000000.{"a":1}').digest("hex"));
  });
  it("verifies a good signature and rejects every kind of bad one", () => {
    const body = '{"a":1}';
    const ok = signPayload("sek", "1700000000", body);
    expect(verifySignature("sek", "1700000000", body, ok)).toBe(true);
    expect(verifySignature("sek", "1700000000", body + " ", ok)).toBe(false);          // body changed
    expect(verifySignature("sek", "1700000001", body, ok)).toBe(false);                // timestamp changed
    expect(verifySignature("other", "1700000000", body, ok)).toBe(false);              // wrong secret
    expect(verifySignature("sek", "1700000000", body, ok.replace("sha256=", ""))).toBe(false);   // no prefix
    expect(verifySignature("sek", "1700000000", body, ok.toUpperCase())).toBe(false);
    expect(verifySignature("sek", "1700000000", body, ok.slice(0, -2))).toBe(false);   // too short: no throw
    expect(verifySignature("sek", "1700000000", body, ok + "00")).toBe(false);         // too long
    expect(verifySignature("sek", "1700000000", body, "sha256=zz")).toBe(false);       // not hex
    expect(verifySignature("sek", "1700000000", body, "")).toBe(false);
    expect(verifySignature("sek", "1700000000", body, null)).toBe(false);
  });
});

describe("timestampOk", () => {
  const s = (ms: number) => String(Math.floor(ms / 1000));
  it("accepts within 5 minutes either way", () => {
    expect(MAX_SKEW_SECONDS).toBe(300);
    expect(timestampOk(s(NOW), NOW)).toBe(true);
    expect(timestampOk(s(NOW - 299_000), NOW)).toBe(true);
    expect(timestampOk(s(NOW + 299_000), NOW)).toBe(true);
  });
  it("rejects older, newer, missing and junk values", () => {
    expect(timestampOk(s(NOW - 301_000), NOW)).toBe(false);
    expect(timestampOk(s(NOW + 301_000), NOW)).toBe(false);
    for (const t of [null, "", "abc", "1e9", "-5", "1700000000.5", "0x10", " 1700000000", "99999999999999999999"]) expect(timestampOk(t, NOW)).toBe(false);
  });
});

describe("parseEvent", () => {
  it("accepts a good event and normalises it", () => {
    const r = parseEvent(good(), NOW);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.event.currency).toBe("INR");
      expect(r.event.consent).toBe(true);
      expect(r.event.event_time).toBe("2026-12-08T09:00:00.000Z");
    }
  });
  it("accepts a lead with no revenue and no ids", () => {
    const r = parseEvent({ dedup_key: "x", event_name: "lead", event_time: "2026-12-08T09:00:00Z", consent: true }, NOW);
    expect(r.ok).toBe(true);
  });
  it("rejects unknown fields and names them (never values)", () => {
    const r = parseEvent(good({ email: "a@b.com", patient_name: "Raj", diagnosis: "x" }), NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.fields.sort()).toEqual(["diagnosis", "email", "patient_name"]);
      expect(JSON.stringify(r)).not.toContain("a@b.com");
      expect(JSON.stringify(r)).not.toContain("Raj");
    }
  });
  it("sanitises and caps the field names it reports", () => {
    const body: Record<string, unknown> = good();
    for (let i = 0; i < 30; i++) body[`extra_${i}`] = 1;
    body["<script>alert(1)</script>"] = 1;
    const r = parseEvent(body, NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.fields.length).toBeLessThanOrEqual(10);
      for (const f of r.fields) expect(f).toMatch(/^[A-Za-z0-9_.-]{1,40}$/);
    }
  });
  it("rejects a lead_ref that looks like an email or a phone number", () => {
    for (const ref of ["a@b.com", "+91 98765 43210", "9876543210", "98765-43210", "Raj Kumar"]) {
      const r = parseEvent(good({ lead_ref: ref }), NOW);
      expect(r.ok, ref).toBe(false);
      if (!r.ok) expect(r.fields).toEqual(["lead_ref"]);
    }
    expect(parseEvent(good({ lead_ref: "lead_8f3a-12" }), NOW).ok).toBe(true);
  });
  it("applies the same personal-data check to dedup_key as to lead_ref (table-driven)", () => {
    const refused = ["a@b.com", "9876543210", "98765-43210", "98765.43210", "123456789012345", "john.doe:gmail.com", "raj_kumar:yahoo.co.in", "gmail.com", "x@y", "9876_543_210"];
    const allowed = ["evt-1", "lead_8f3a2c", "lead_8f3a-12", "ca000000-0000-4000-8000-000000000001", "7b1e2c5a-93f4-4d2e-8f10-5a6b7c8d9e0f", "order:2026-12-08:77", "123456789", "1234567890123456", "evt.sale", "L-123"];
    for (const field of ["dedup_key", "lead_ref"] as const) {
      for (const v of refused) {
        const r = parseEvent(good({ [field]: v }), NOW);
        expect(r.ok, `${field}=${v}`).toBe(false);
        if (!r.ok) expect(r.fields, `${field}=${v}`).toEqual([field]);
      }
      for (const v of allowed) expect(parseEvent(good({ [field]: v }), NOW).ok, `${field}=${v}`).toBe(true);
    }
  });
  it("validates each field", () => {
    const bad = (o: Record<string, unknown>, field: string) => {
      const r = parseEvent(good(o), NOW);
      expect(r.ok, field).toBe(false);
      if (!r.ok) expect(r.fields).toContain(field);
    };
    bad({ dedup_key: "" }, "dedup_key");
    bad({ dedup_key: "x".repeat(201) }, "dedup_key");
    bad({ dedup_key: "has space" }, "dedup_key");
    bad({ event_name: "refund" }, "event_name");
    bad({ event_time: "yesterday" }, "event_time");
    bad({ event_time: "2026-12-10T10:00:01Z" }, "event_time");     // more than a day ahead
    bad({ event_time: "2020-01-01T00:00:00Z" }, "event_time");     // older than two years
    bad({ revenue: -1 }, "revenue");
    bad({ revenue: Infinity }, "revenue");
    bad({ revenue: "4500" }, "revenue");
    bad({ revenue: 1e12 }, "revenue");
    bad({ currency: "RUPEES" }, "currency");
    bad({ currency: undefined }, "currency");                      // revenue without a currency
    bad({ consent: undefined }, "consent");
    bad({ consent: "yes" }, "consent");
    bad({ ad_id: "1 2" }, "ad_id");
    bad({ campaign_id: "x".repeat(101) }, "campaign_id");
  });
  it("rejects bodies that are not objects", () => {
    for (const b of [null, [], "x", 5, undefined]) expect(parseEvent(b, NOW).ok).toBe(false);
  });
  it("revenue is only meaningful with a sale or any event, but never negative or without currency", () => {
    expect(parseEvent(good({ event_name: "qualified", revenue: undefined, currency: undefined }), NOW).ok).toBe(true);
    expect(parseEvent(good({ revenue: 0 }), NOW).ok).toBe(true);
  });
  it("revenue is accepted only on a sale; any other event type with revenue is refused (naming the field)", () => {
    for (const name of ["lead", "qualified", "appointment"]) {
      const r = parseEvent(good({ event_name: name, revenue: 5000 }), NOW);
      expect(r.ok, name).toBe(false);
      if (!r.ok) expect(r.fields).toEqual(["revenue"]);
      expect(parseEvent(good({ event_name: name, revenue: 0 }), NOW).ok, `${name} zero`).toBe(false);
    }
    expect(parseEvent(good({ event_name: "sale", revenue: 5000 }), NOW).ok).toBe(true);
    expect(parseEvent(good({ event_name: "appointment", revenue: null, currency: null }), NOW).ok).toBe(true);
  });
  it("consent false still parses (the route decides not to store it)", () => {
    const r = parseEvent(good({ consent: false }), NOW);
    expect(r.ok && r.event.consent).toBe(false);
  });
});
