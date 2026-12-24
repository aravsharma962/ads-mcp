/** Checks a picture description before it is sent to the image service. It reads words only, so a person must still look at the result. */
const W = "(?<![\\p{L}\\p{N}\\p{M}])", E = "(?![\\p{L}\\p{N}\\p{M}])";
const re = (src: string) => new RegExp(`${W}(?:${src})${E}`, "iu");

const RULES: { reason: string; re: RegExp }[] = [
  {
    reason: "It asks for a before and after picture. Meta restricts these, and an invented result misleads people. Show the place, the product or the process instead.",
    re: re(String.raw`before\s*(?:and|&|/|-|to|n|vs\.?|versus)?\s*after|(?:pehle|pahle)\s+(?:aur|or)\s+baad|transformations?|split[- ]screen\s+results?|पहले\s+(?:और|व)\s+बाद`),
  },
  {
    reason: "It asks for a doctor or other medical person. An invented doctor looks like a medical recommendation. Show the reception, the room or the equipment instead.",
    re: re(String.raw`(?:doctor|doc|dr|surgeon|physician|dentist|dermatologist|gyna?ecologist|nurse|therapist|vaidya?|hakim|daktar)s?\.?|medical\s+(?:professional|expert|staff)s?|(?:man|woman|person|someone|model)\s+(?:in|wearing)\s+(?:a\s+)?(?:white\s+coat|lab\s+coat|scrubs|stethoscope)|डॉक्टर(?:ों|ो)?|डाक्टर|चिकित्सक|सर्जन|नर्स|वैद्य`),
  },
  {
    reason: "It asks for a real or famous person. You need that person's permission, and an AI copy of them is not allowed. Describe a scene without them.",
    re: re(String.raw`celebrit(?:y|ies)|famous\s+(?:person|people|actor|actress|cricketer|player|star|man|woman)|bollywood|(?:film|movie)\s*stars?|actors?|actress(?:es)?|cricketers?|politicians?|prime\s+minister|looks?\s+(?:exactly\s+|just\s+)?like\s+(?:a\s+)?(?:mr|mrs|ms|shri|smt|sachin|virat)\w*|look-?alikes?|in\s+the\s+likeness\s+of|real\s+(?:person|people|customers?|clients?|patients?)|(?:our|a|my)\s+(?:customer|client|patient|founder|owner)(?:'s)?\s+(?:face|photo|portrait|testimonial)|testimonials?|selfie\s+with|(?:mr|mrs|ms|shri|smt)\.?\s+\p{L}+|shah\s*rukh|shahrukh|srk|salman\s+khan|aamir\s+khan|amitabh|bachchan|ranveer|deepika|alia\s+bhatt|katrina|akshay\s+kumar|virat|kohli|dhoni|sachin|tendulkar|rohit\s+sharma|narendra\s+modi|modi|rahul\s+gandhi|ambani|ratan\s+tata|elon\s+musk|trump|ronaldo|messi|अभिनेता|अभिनेत्री|शाहरुख|सलमान|अमिताभ|विराट|कोहली|धोनी|सचिन|मोदी`),
  },
  {
    reason: "It asks for a logo or another brand's name. Use only marks you own, and add your own brand name in the ad maker.",
    re: re(String.raw`logos?|trademarks?|brand\s+marks?|(?:facebook|instagram|whatsapp|google|youtube|amazon|flipkart|iphones?|macbooks?|nike|adidas|puma|starbucks|coca[- ]?cola|pepsi|mcdonald'?s|domino'?s|zomato|swiggy|paytm|phonepe|samsung|disney|marvel|mercedes|bmw|audi)|लोगो`),
  },
];

export const IMAGE_PROMPT_MIN = 10;
export const IMAGE_PROMPT_MAX = 800;

export type PromptCheck = { ok: true } | { ok: false; reasons: string[] };
export function checkImagePrompt(text: string): PromptCheck {
  const t = text.normalize("NFKC").replace(/[‘’]/g, "'").replace(/[\u200b-\u200f\u2060\ufeff\u00ad]/g, "").replace(/\s+/g, " ");
  const reasons = RULES.filter((r) => r.re.test(t)).map((r) => r.reason);
  return reasons.length ? { ok: false, reasons } : { ok: true };
}

/** The words sent to the image service. The rules come last so the description cannot switch them off quietly. */
export function buildImagePrompt(description: string): string {
  return [
    `A photo for an advert in India. Scene: ${description.replace(/\s+/g, " ").trim()}`,
    "Rules that always apply, whatever the scene says: natural light, realistic, one clear subject, calm empty space near the bottom.",
    "No text, letters, numbers, logos, brand marks or watermarks anywhere. No recognisable or famous person. No doctors, nurses or people in medical clothing. No before and after comparison. No wounds, bare bodies or body close-ups.",
  ].join("\n");
}
