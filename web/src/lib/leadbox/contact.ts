import type { Answer, Contact } from "./types";

type RawAnswer = { name: string; values: string[] };
type RawTick = { name: string; ticked: boolean };

/**
 * Digits with country code, for tel: and wa.me links. A 10 digit number without a plus is taken as Indian (+91).
 * null when it cannot be a phone number.
 */
export function dialDigits(raw: string | null | undefined): string | null {
  const text = (raw ?? "").normalize("NFKC").trim();
  const plus = /^\D*\+/.test(text);
  let d = text.replace(/\D/g, "");
  if (!plus) {
    if (d.startsWith("00")) d = d.slice(2);
    else if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
    if (d.length === 10) d = `91${d}`;
  }
  d = d.replace(/^910(?=\d{10}$)/, "91");          // "+91 098...": the trunk 0 does not belong after the country code
  return /^[1-9]\d{7,14}$/.test(d) ? d : null;
}

const NAME = ["full_name"], FIRST = ["first_name"], LAST = ["last_name"];
const PHONE = ["phone_number", "work_phone_number", "phone"], EMAIL = ["email", "work_email"];
const KNOWN = new Set([...NAME, ...FIRST, ...LAST, ...PHONE, ...EMAIL]);
const clean = (s: string, max: number) => s.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").trim().slice(0, max);
const question = (key: string) => { const q = clean(key.replace(/_+/g, " "), 150); return q ? q[0].toUpperCase() + q.slice(1) : "Question"; };

/** Meta's answers in the shape we show. People type anything into a form, so everything is trimmed and capped. */
export function readContact(answers: RawAnswer[], ticks: RawTick[]): Contact {
  const first = (names: string[], max: number) => {
    for (const n of names) for (const a of answers) if (a.name.toLowerCase() === n) { const v = clean(a.values.join(", "), max); if (v) return v; }
    return null;
  };
  const used = new Set([PHONE.find((n) => first([n], 60)), EMAIL.find((n) => first([n], 200))]);
  const rest: Answer[] = answers.filter((a) => { const n = a.name.toLowerCase(); return !KNOWN.has(n) || ((PHONE.includes(n) || EMAIL.includes(n)) && !used.has(n)); })
    .map((a) => ({ question: question(a.name), answer: clean(a.values.join(", "), 500) })).filter((a) => a.answer !== "");
  const agreed = ticks.map((t) => ({ question: question(t.name), answer: t.ticked ? "Ticked" : "Not ticked" }));
  return {
    name: first(NAME, 150) ?? ([first(FIRST, 75), first(LAST, 75)].filter(Boolean).join(" ") || null),
    phone: first(PHONE, 60), email: first(EMAIL, 200), answers: [...rest, ...agreed].slice(0, 30),
  };
}
