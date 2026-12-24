import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHmac, randomBytes } from "node:crypto";
import { dialDigits, readContact } from "./contact";
import { inboxRef, keyState, open, phoneHash, seal } from "./crypto";
import { csvCell, leadsCsv } from "./csv";
import { demoLeads } from "./demo";
import { answerChallenge, formsIn, signatureOk } from "./webhook";

beforeEach(() => { process.env.LEADS_ENC_KEY = randomBytes(32).toString("base64"); });
afterEach(() => { delete process.env.LEADS_ENC_KEY; });

describe("encryption", () => {
  it("opens only for the same client, lead and kind, and never repeats itself", () => {
    const a = seal("आशा 98", "contact", "c1", "l1");
    expect(a).toMatch(/^v1\./);
    expect(a).not.toBe(seal("आशा 98", "contact", "c1", "l1"));
    expect(open(a, "contact", "c1", "l1")).toBe("आशा 98");
    expect(open(a, "contact", "c2", "l1")).toBeNull();
    expect(open(a, "contact", "c1", "l2")).toBeNull();
    expect(open(a, "note", "c1", "l1")).toBeNull();
    const p = a.split(".");
    expect(open([p[0], p[1], p[2].slice(0, 6), p[3]].join("."), "contact", "c1", "l1")).toBeNull();      // shortened tag
    expect(open([p[0], p[1], p[2], (p[3][0] === "A" ? "B" : "A") + p[3].slice(1)].join("."), "contact", "c1", "l1")).toBeNull();
    for (const bad of ["", "plain", "v2.a.b.c"]) expect(open(bad, "contact", "c1", "l1")).toBeNull();
    process.env.LEADS_ENC_KEY = randomBytes(32).toString("base64");
    expect(open(a, "contact", "c1", "l1")).toBeNull();
  });
  it("knows a missing key from a wrong one", () => {
    expect(keyState()).toBe("ok");
    for (const v of ["short", randomBytes(16).toString("base64"), randomBytes(33).toString("base64")]) { process.env.LEADS_ENC_KEY = v; expect(keyState()).toBe("bad"); }
    process.env.LEADS_ENC_KEY = " ";
    expect(keyState()).toBe("missing");
  });
  it("hashes depend on the client and the key", () => {
    const h = phoneHash("c1", "919800000001");
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(phoneHash("c2", "919800000001")).not.toBe(h);
    expect(inboxRef("c1", "1")).toMatch(/^inbox_[0-9a-f]{32}$/);
  });
});

describe("contact", () => {
  it("makes numbers ready to dial", () => {
    for (const [raw, want] of [["98000 00001", "919800000001"], ["+91-98000-00001", "919800000001"], ["098000 00001", "919800000001"], ["0091 9800000001", "919800000001"],
      ["+91 09800000001", "919800000001"], ["9109800000001", "919800000001"], ["+65 9123 4567", "6591234567"], ["९८०००००००१", null], ["p:+919800000001", "919800000001"], ["12345", null], ["", null], [null, null], ["+1234567890123456", null]] as const) expect(dialDigits(raw), String(raw)).toBe(want);
  });
  it("sorts answers, joins first and last name, keeps consent ticks", () => {
    expect(readContact([{ name: "first_name", values: ["Asha"] }, { name: "last_name", values: ["Rao"] }, { name: "phone_number", values: ["1"] }, { name: "work_phone_number", values: ["2"] }, { name: "which_city?", values: ["Delhi", "Noida"] }], [{ name: "ok_to_call", ticked: false }]))
      .toEqual({ name: "Asha Rao", phone: "1", email: null, answers: [{ question: "Work phone number", answer: "2" }, { question: "Which city?", answer: "Delhi, Noida" }, { question: "Ok to call", answer: "Not ticked" }] });
  });
});

describe("download", () => {
  it("never lets an answer run as a formula", () => {
    for (const s of ["=1+1", "+1", "-1", "@SUM(A1)", " =1", "\t=1", "\n=1", "＝1", "|cmd"]) expect(csvCell(s), s).toMatch(/^"'/);
    expect(csvCell('say "hi", ok')).toBe('"say ""hi"", ok"');
    expect(csvCell(-5)).toBe('"-5"');
    expect(csvCell(null)).toBe('""');
  });
  it("writes phones as text and times in the client's zone", () => {
    const row = { ...demoLeads(true)[0], created_time: "2026-12-24T20:00:00Z", note: "=HYPERLINK(1)" };
    row.contact = { ...row.contact!, dial: "919800000001" };
    const csv = leadsCsv([row], "Asia/Kolkata");
    expect(csv).toContain('"2026-12-25 01:30"');
    expect(csv).toContain('"91 9800000001"');
    expect(csv).toContain(`"'=HYPERLINK(1)"`);
  });
});

it("demo: 25 made-up leads whose numbers cannot ring, hidden for other roles", () => {
  const all = demoLeads(true);
  expect(all).toHaveLength(25);
  expect(all.every((r) => r.contact!.phone!.startsWith("+91 00000 ") && r.contact!.dial!.startsWith("9100000"))).toBe(true);
  expect(all.map((r) => r.created_time)).toEqual(all.map((r) => r.created_time).sort().reverse());
  expect(demoLeads(false).every((r) => r.contact === null && r.note === null && r.hidden)).toBe(true);
});

describe("Meta webhook helpers", () => {
  it("answers the address check only with the right word", () => {
    const q = (o: Record<string, string>) => new URLSearchParams({ "hub.mode": "subscribe", "hub.verify_token": "word", "hub.challenge": "123", ...o });
    expect(answerChallenge(q({}), "word")).toBe("123");
    expect(answerChallenge(q({ "hub.verify_token": "other" }), "word")).toBeNull();
    expect(answerChallenge(q({ "hub.mode": "x" }), "word")).toBeNull();
    expect(answerChallenge(q({ "hub.challenge": "<script>" }), "word")).toBeNull();
  });
  it("checks the signature and takes form ids only", () => {
    const raw = '{"a":1}', sig = "sha256=" + createHmac("sha256", "s").update(raw).digest("hex");
    expect(signatureOk("s", raw, sig)).toBe(true);
    for (const [r, h] of [[raw + " ", sig], [raw, null], [raw, "sha256=00"], [raw, sig.toUpperCase()]] as const) expect(signatureOk("s", r, h)).toBe(false);
    expect(formsIn({ object: "page", entry: [{ changes: [{ field: "leadgen", value: { form_id: "80001" } }, { field: "feed", value: { form_id: "80002" } }, null, { field: "leadgen", value: { form_id: "x" } }] }, null] })).toEqual(["80001"]);
    for (const b of [null, 1, {}, { object: "user", entry: [] }, { object: "page", entry: "x" }]) expect(formsIn(b)).toEqual([]);
  });
});
