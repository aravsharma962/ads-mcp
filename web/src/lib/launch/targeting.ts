/** Places, interests and the "similar people" switch. No server imports: the launch page uses the same rules. */
import { z } from "zod";

/** Meta's limits for a radius around a city. */
export const RADIUS_MIN_KM = 17;
export const RADIUS_MAX_KM = 80;
export const MAX_PLACES = 20;
export const MAX_INTERESTS = 25;

/** Plain one-line text: names go back to Meta and onto the screen. */
const line = (max: number) => z.string().transform((s) => s.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").trim().slice(0, max)).pipe(z.string().min(1));
const Key = z.string().regex(/^\d{1,20}$/);
export const CountryCode = z.string().regex(/^[A-Z]{2}$/, "countries must be 2-letter codes such as IN");

export const Place = z.object({
  type: z.enum(["city", "region"]), key: Key, name: line(120), country_code: CountryCode,
  region: line(120).optional(), region_id: Key.optional(),
  radius_km: z.number().int(`the radius must be ${RADIUS_MIN_KM} to ${RADIUS_MAX_KM} km`).min(RADIUS_MIN_KM, `the radius must be ${RADIUS_MIN_KM} to ${RADIUS_MAX_KM} km`)
    .max(RADIUS_MAX_KM, `the radius must be ${RADIUS_MIN_KM} to ${RADIUS_MAX_KM} km`).optional(),
}).refine((p) => p.type === "city" || p.radius_km === undefined, { message: "a radius works only around a city", path: ["radius_km"] });
export type Place = z.infer<typeof Place>;

export const Interest = z.object({ id: Key, name: line(120) });
export type Interest = z.infer<typeof Interest>;

/** Why this mix of places cannot be sent, or null. Meta refuses locations that overlap. */
export function placesProblem(countries: string[], places: Place[]): string | null {
  if (countries.length + places.length === 0) return "add at least one country, state or city";
  if (new Set(places.map((p) => `${p.type}:${p.key}`)).size !== places.length) return "the same place is added twice";
  const inside = places.find((p) => countries.includes(p.country_code));
  if (inside) return `${inside.name} is already covered by the country ${inside.country_code}. Remove one of them`;
  const states = new Set(places.filter((p) => p.type === "region").map((p) => p.key));
  const city = places.find((p) => p.type === "city" && p.region_id && states.has(p.region_id));
  return city ? `${city.name} is already covered by its state. Remove one of them` : null;
}

/** Every country the audience touches. */
export const reachOf = (countries: string[], places: Place[]) => [...new Set([...countries, ...places.map((p) => p.country_code)])];

export type Audience = {
  countries: string[]; places: Place[]; interests: Interest[];
  age_min: number; age_max: number; gender: "all" | "male" | "female"; similar_people: boolean;
};

/**
 * Meta's targeting object. With "similar people" (Advantage+ audience) on, Meta fixes age_max at 65 and takes age_min only
 * from 18 to 25, so the chosen ages travel as `age_range`, which Meta reads as a suggestion.
 */
export function buildTargeting(a: Audience): Record<string, unknown> {
  const regions = a.places.filter((p) => p.type === "region").map((p) => ({ key: p.key }));
  const cities = a.places.filter((p) => p.type === "city")
    .map((p) => ({ key: p.key, ...(p.radius_km === undefined ? {} : { radius: p.radius_km, distance_unit: "kilometer" }) }));
  return {
    geo_locations: {
      ...(a.countries.length ? { countries: a.countries } : {}), ...(regions.length ? { regions } : {}), ...(cities.length ? { cities } : {}),
    },
    ...(a.similar_people ? { age_range: [a.age_min, a.age_max] } : { age_min: a.age_min, age_max: a.age_max }),
    ...(a.gender === "all" ? {} : { genders: [a.gender === "male" ? 1 : 2] }),
    ...(a.interests.length ? { flexible_spec: [{ interests: a.interests.map((i) => ({ id: i.id, name: i.name })) }] } : {}),
    targeting_automation: { advantage_audience: a.similar_people ? 1 : 0 },
  };
}
