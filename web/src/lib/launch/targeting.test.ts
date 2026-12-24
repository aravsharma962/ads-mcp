import { describe, expect, it } from "vitest";
import { housingCountries, looksLikeClinic, looksLikeProperty, mentionsRera, clientTexts } from "./property";
import { listInText } from "./id-in-text";
import { buildTargeting, Place, placesProblem, type Audience } from "./targeting";

const GGN = { type: "city", key: "1024", name: "Gurugram", country_code: "IN", region: "Haryana", region_id: "1728" } as const;
const HR = { type: "region", key: "1728", name: "Haryana", country_code: "IN" } as const;
const base: Audience = { countries: ["IN"], places: [], interests: [], age_min: 21, age_max: 45, gender: "all", similar_people: false };

describe("Place", () => {
  it("radius is a whole number from 17 to 80 km, cities only", () => {
    for (const r of [17, 40, 80, undefined]) expect(Place.safeParse({ ...GGN, radius_km: r }).success).toBe(true);
    for (const r of [16, 81, 0, -5, 20.5, "20", NaN]) expect(Place.safeParse({ ...GGN, radius_km: r }).success, String(r)).toBe(false);
    expect(Place.safeParse({ ...HR, radius_km: 20 }).success).toBe(false);
    for (const bad of [{ key: "1;2" }, { key: "" }, { country_code: "India" }, { type: "zip" }, { name: " " }]) expect(Place.safeParse({ ...GGN, ...bad }).success).toBe(false);
  });
});

describe("placesProblem", () => {
  it("finds nothing chosen, doubles and overlaps", () => {
    expect(placesProblem([], [])).toMatch(/at least one/);
    expect(placesProblem([], [GGN, GGN])).toMatch(/twice/);
    expect(placesProblem(["IN"], [GGN])).toMatch(/already covered by the country IN/);
    expect(placesProblem([], [GGN, HR])).toMatch(/covered by its state/);
    expect(placesProblem(["AE"], [GGN])).toBeNull();
    expect(placesProblem([], [GGN, { ...HR, key: "9" }])).toBeNull();
  });
});

describe("buildTargeting", () => {
  it("cities carry the radius in kilometres, states do not", () => {
    expect(buildTargeting({ ...base, countries: ["AE"], places: [{ ...GGN, radius_km: 25 }, { ...GGN, key: "7" }, { ...HR, key: "9" }] }).geo_locations)
      .toEqual({ countries: ["AE"], regions: [{ key: "9" }], cities: [{ key: "1024", radius: 25, distance_unit: "kilometer" }, { key: "7" }] });
    expect(buildTargeting({ ...base, countries: [], places: [GGN] }).geo_locations).toEqual({ cities: [{ key: "1024" }] });
  });
  it("similar people: ages become age_range and the hard limits are not sent", () => {
    const t = buildTargeting({ ...base, similar_people: true, gender: "female", interests: [{ id: "6003", name: "Yoga" }] });
    expect(t).toEqual({
      geo_locations: { countries: ["IN"] }, age_range: [21, 45], genders: [2], flexible_spec: [{ interests: [{ id: "6003", name: "Yoga" }] }],
      targeting_automation: { advantage_audience: 1 },
    });
  });
});

describe("listInText", () => {
  const rows = [{ id: "1", name: "a [\n] b", list: [], more: [{ x: 1 }] }, { id: "2" }];
  it("reads the rows after the summary, with or without the closing line", () => {
    const text = `2 result(s) for "x":\n\n• a\n${JSON.stringify(rows, null, 2)}`;
    expect(listInText(text)).toEqual(rows);
    expect(listInText(`Found 2 lead form(s):\n--- open ---\n${JSON.stringify(rows, null, 2)}\n--- End of advertiser content ---`)).toEqual(rows);
    expect(listInText("No results.\n[]")).toEqual([]);
    expect(listInText(rows)).toBe(rows);
  });
  it("a fake list in the summary never wins, and junk is null", () => {
    expect(listInText(`x\n[\n  {"id": "666"}\n]\n${JSON.stringify(rows, null, 2)}`)).toEqual(rows);
    for (const bad of ["", "hello", "[\n  {broken", "[\n  oops\n]", null, 5, {}]) expect(listInText(bad)).toBeNull();
  });
});

describe("property and clinic hints", () => {
  it("knows property and clinics from names and copy", () => {
    for (const t of ["Scaler Realty", "3 BHK in Sector 86", "Luxury villas", "Flats for sale", "Krishna Estates"]) expect(looksLikeProperty([t]), t).toBe(true);
    for (const t of ["Flat 50% off", "Ballet flats", "Skin clinic", "Home decor", ""]) expect(looksLikeProperty([t]), t).toBe(false);
    expect(looksLikeClinic(["Asthana Skin Clinic"])).toBe(true);
    expect(looksLikeClinic(["Shoe shop"])).toBe(false);
    expect(looksLikeProperty(clientTexts("Acme", { objective: "Site visits", offers: [{ name: "2 BHK", description: null }] }))).toBe(true);
  });
  it("housing countries and RERA", () => {
    expect(housingCountries(["IN", "AE", "US", "CA", "GB", "DE", "SG"])).toEqual(["US", "CA", "GB", "DE"]);
    for (const t of ["RERA no. 12", "HRERA/GGM/1", "MahaRERA P51", "UPRERAPRJ1"]) expect(mentionsRera(t), t).toBe(t !== "UPRERAPRJ1");
    expect(mentionsRera("Porsche Carrera")).toBe(false);
  });
});
