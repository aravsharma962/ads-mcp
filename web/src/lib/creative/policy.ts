/**
 * Quick, deterministic pre-check of ad copy against the kinds of wording Meta reviews closely.
 * It only reads the text. It is NOT a Meta decision: it can miss problems, and passing it never means approved.
 * Anything about health, body image, personal attributes or a special ad category always goes to a person.
 */
export type PolicySeverity = "warn" | "needs_human_review";
export type PolicyCategory =
  | "guaranteed_results" | "before_after" | "body_image" | "health_claim" | "personal_attributes"
  | "special_ad_category_housing" | "special_ad_category_credit" | "special_ad_category_employment" | "special_ad_category_social_issues"
  | "superlative" | "platform_endorsement";
export type PolicyFlag = { category: PolicyCategory; severity: PolicySeverity; message: string; match: string };
export type PolicyResult = { flags: PolicyFlag[]; needs_human_review: boolean; note: string };

export const POLICY_NOTE = "This is a quick automatic check only. It is not an approval from Meta, and Meta may still reject the ad.";
/** Only this much text is scanned (creative content is capped at 5000 characters anyway). */
export const MAX_POLICY_TEXT = 5000;

type Rule = { category: PolicyCategory; severity: PolicySeverity; message: string; re: RegExp };
const W = "(?<![\\p{L}\\p{N}\\p{M}])", E = "(?![\\p{L}\\p{N}\\p{M}])";
const rule = (category: PolicyCategory, severity: PolicySeverity, message: string, src: string): Rule =>
  ({ category, severity, message, re: new RegExp(`${W}(?:${src})${E}`, "giu") });

const RULES: Rule[] = [
  rule("guaranteed_results", "warn", "Promises a guaranteed or certain result. Meta rejects claims it sees as misleading.",
    String.raw`100\s?%\s*(?:guarantee[ds]?|guaranteed|safe|sure|success|results?|cure|effective|genuine)|guarantee[ds]?|guaranty|risk[- ]free|no\s+risk|pakka(?:\s+(?:result|results|guarantee|fayda))?|assured\s+(?:results?|returns?|income|profit)|sure[- ]shot|works\s+every\s+time|never\s+fails?|double\s+your\s+(?:money|income|sales)|गारंटी|गैरंटी|पक्का`),
  rule("before_after", "needs_human_review", "Before and after wording or images are restricted. A person must review this.",
    String.raw`before\s*(?:and|&|/|-|to|n)\s*after|before-after|pehle\s+aur\s+baad|पहले\s+और\s+बाद|transformation\s+(?:photos?|pics?|results?)`),
  rule("body_image", "needs_human_review", "Body, weight, skin or hair claims can imply a negative self-image. A person must review this.",
    String.raw`lose\s+\d+\s*(?:kg|kgs|lbs?|pounds?|kilos?)|weight\s*loss|fat\s*loss|belly\s*fat|obes\w*|overweight|vajan\s+(?:kam|ghatao|ghatana)|motapa|skin\s+whitening|fairness|hair\s*(?:fall|loss|growth|regrowth)|baldness|bald|wrinkles?|acne|pimples?|dark\s+circles?|gynecomastia|gyno|breast\s+(?:size|enlargement|reduction)|liposuction|botox|fillers?`),
  rule("health_claim", "needs_human_review", "Health or medical wording needs a person's review before it can be used.",
    String.raw`diabet\w*|cancer|asthma|depress\w*|anxiety|arthritis|hypertension|blood\s+pressure|thyroid|pcos|infertil\w*|hiv|cures?|cured|curing|treatment|treat(?:s|ed|ing)?\s+(?:for|your)|heal(?:s|ed|ing)?|surgery|surgical|operation\s+ke\s+bina|(?:bina|without|no)\s+(?:operation|surgery|dawai|medicine|dawa)|ilaaj|ilaj|dawai|doctors?|clinic|hospital|medical|medicine|therapy|symptoms?|disease|diagnos\w+|painless|pain\s+relief|back\s+pain|इलाज|बिना\s+ऑपरेशन|बीमारी|दवा`),
  rule("personal_attributes", "needs_human_review", "The text speaks as if it knows something personal about the reader (health, money, body). Meta does not allow that.",
    String.raw`are\s+you\s+(?:diabetic|depressed|overweight|fat|obese|bald|gay|single|divorced|in\s+debt|broke|unemployed|pregnant|infertile|suffering|struggling|disabled|sick|lonely|anxious)|do\s+you\s+(?:suffer|struggle|have\s+(?:diabetes|cancer|depression|anxiety|debt|\w+\s+pain))|you(?:'re|\s+are)\s+(?:overweight|fat|ugly|poor|sick|in\s+debt|broke|depressed|diabetic)|your\s+(?:debts?|diabetes|weight|disease|condition|credit\s+score|bankruptcy|anxiety|depression|illness|disability|religion|race|sexuality|health\s+problems?)|kya\s+aap\s+(?:diabetic|motape|karz)`),
  rule("special_ad_category_housing", "needs_human_review", "Housing ads may need the Housing special ad category, which limits targeting. A person must review this.",
    String.raw`\d+\s*bhk|bhk|apartments?|real\s+estate|propert(?:y|ies)|villas?|residential\s+plots?|plots?\s+for\s+sale|for\s+rent|on\s+rent|rental\s+(?:apartment|home|house|flat)|mortgage|home\s+loan|housing\s+loan`),
  rule("special_ad_category_credit", "needs_human_review", "Credit and loan ads may need the Credit special ad category, which limits targeting. A person must review this.",
    String.raw`loans?|credit\s+cards?|credit\s+score|emi|instal+ments?|mortgage|payday|debt\s+(?:relief|settlement|consolidation)|line\s+of\s+credit|buy\s+now\s+pay\s+later|bnpl`),
  rule("special_ad_category_employment", "needs_human_review", "Job ads may need the Employment special ad category, which limits targeting. A person must review this.",
    String.raw`jobs?|job\s+(?:opening|vacancy)s?|hiring|vacanc(?:y|ies)|careers?|recruit(?:ing|ment|ers?)|naukri|bharti`),
  rule("special_ad_category_social_issues", "needs_human_review", "Politics and social issue ads need authorization and a special ad category. A person must review this.",
    String.raw`elections?|vote|votes|voting|candidates?|political|politician|parliament|abortion|immigration|gun\s+control|protest|ballot|rally|referendum`),
  rule("superlative", "warn", "A \"best\" or \"number one\" claim needs proof Meta can accept. Consider softer wording.",
    String.raw`#\s?1|no\.?\s?1|number\s?(?:one|1)|best\s+in\s+(?:india|the\s+world|town|class|city)|(?:world|india|nation)'?s\s+best|top\s+rated|sabse\s+(?:best|accha|sasta)|nambar\s?1`),
  rule("platform_endorsement", "warn", "Do not say or imply that Facebook, Instagram or Meta approves or endorses the offer.",
    String.raw`(?:approved|endorsed|certified|verified|recommended)\s+by\s+(?:facebook|meta|instagram)|(?:facebook|meta|instagram)\s+(?:approved|endorsed|certified|verified|recommended)`),
];

const MAX_FLAGS = 30;

export function checkCopyPolicy(text: string): PolicyResult {
  const norm = String(text ?? "").slice(0, MAX_POLICY_TEXT).normalize("NFKC").replace(/[‘’]/g, "'").replace(/\s+/g, " ").toLowerCase().trim();
  const flags: PolicyFlag[] = [];
  if (norm) {
    const seen = new Set<string>();
    for (const r of RULES) {
      r.re.lastIndex = 0;
      for (const m of norm.matchAll(r.re)) {
        const key = `${r.category}|${m[0]}`;
        if (seen.has(key)) continue;
        seen.add(key);
        flags.push({ category: r.category, severity: r.severity, message: r.message, match: m[0].slice(0, 60) });
        if (flags.length >= MAX_FLAGS) break;
      }
      if (flags.length >= MAX_FLAGS) break;
    }
  }
  return { flags, needs_human_review: flags.some((f) => f.severity === "needs_human_review"), note: POLICY_NOTE };
}
