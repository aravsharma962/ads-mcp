/** Property (housing) and clinic hints from plain text. Word checks only: they can miss things and are not a Meta decision. */
import { checkCopyPolicy } from "@/lib/creative/policy";

/** Trade words that name a property business but are not ad copy the policy check looks for. */
const PROPERTY_NAME = /(?<![\p{L}\p{N}])(?:realt(?:y|ors?|ies)|real\s+estates?|estates?|housing|townships?|flats?\s+(?:for|in|at|near)|builder\s+floors?|(?:1|2|3|4|5)\s*rk)(?![\p{L}\p{N}])/iu;
const has = (texts: (string | null | undefined)[], category: string) =>
  texts.some((t) => !!t && checkCopyPolicy(t).flags.some((f) => f.category === category));

export const looksLikeProperty = (texts: (string | null | undefined)[]): boolean =>
  texts.some((t) => !!t && PROPERTY_NAME.test(t)) || has(texts, "special_ad_category_housing");
export const looksLikeClinic = (texts: (string | null | undefined)[]): boolean => has(texts, "health_claim") || has(texts, "body_image");
export const mentionsRera = (text: string): boolean => /(?<![\p{L}\p{N}])(?:(?:h|hr|up|maha|k|tn|tg|ts|ap|p|r|raj|g|guj|mp|wb|o)?rera|रेरा)(?![\p{L}])/iu.test(text);

/**
 * US and its territories, Canada, the UK and Europe: Meta wants housing ads there declared in its Housing category.
 * The list is wide on purpose: refusing one country too many is safer than running an undeclared ad.
 */
const HOUSING_COUNTRIES = new Set((
  "US PR GU VI AS MP CA GB GG JE IM GI " +
  "AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE " +
  "IS LI NO CH AL AD BA BY FO GL MC MD ME MK RS RU SM TR UA VA XK AX SJ GP MQ GF RE YT"
).split(" "));
export const housingCountries = (countries: string[]) => countries.filter((c) => HOUSING_COUNTRIES.has(c));

export const HOUSING_REFUSED =
  "This looks like a property ad. In the US, Canada, the UK and Europe Meta wants property ads declared in its Housing category, and this app does not support that yet. Choose other countries, or make this campaign in Ads Manager.";

type ProfileText = { objective?: string | null; offers?: { name?: string | null; description?: string | null }[] | null } | null;
/** What a client says about itself: name, main goal and offers. */
export const clientTexts = (name: string, profile: ProfileText): string[] =>
  [name, profile?.objective, ...(profile?.offers ?? []).flatMap((o) => [o.name, o.description])].filter((t): t is string => typeof t === "string" && t !== "");
