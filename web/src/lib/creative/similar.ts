import type { ConceptFields } from "./concept-types";

type Parts = Pick<ConceptFields, "angle" | "hook" | "primary_text" | "headline">;

/** Common words say nothing about whether two ideas are the same. */
const STOP = new Set(("a an and are as at be but by can do for from get has have how i if in is it its me my no not of on or our so that the their this to up us was we what when will with you your"
  + " aap aapka aapke aapki aur bhi hai hain ho hum ka kar karein ke ki ko kya liye mein na nahi par se to ya yeh"
  + " आप आपका आपके आपकी और भी है हैं हो हम का कर करें के की को क्या लिए में न नहीं पर से तो या यह").split(" "));

/** Letters keep their combining marks, so Hindi words stay whole. */
function words(t: string): string[] {
  return t.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu) ?? [];
}
const plain = (t: string) => words(t).join(" ");
const keySet = (t: string) => new Set(words(t).filter((w) => !STOP.has(w)));

/** Shared words out of all words, 0 to 1. */
export function overlap(a: string, b: string): number {
  const x = keySet(a), y = keySet(b);
  if (x.size === 0 || y.size === 0) return plain(a) !== "" && plain(a) === plain(b) ? 1 : 0;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / (x.size + y.size - both);
}

/** Above this share of common words, two ads read as one ad reworded. */
export const SAME_TEXT = 0.5;
export const SAME_LINE = 0.75;

/** The same idea again: same angle, same opening line or headline, or mostly the same words. */
export function isNearDuplicate(a: Parts, b: Parts): boolean {
  return overlap(a.angle, b.angle) >= SAME_LINE || overlap(a.hook, b.hook) >= SAME_LINE || overlap(a.headline, b.headline) >= SAME_LINE
    || overlap(a.primary_text, b.primary_text) >= SAME_TEXT
    || overlap(`${a.hook} ${a.headline} ${a.primary_text}`, `${b.hook} ${b.headline} ${b.primary_text}`) >= SAME_TEXT;
}
