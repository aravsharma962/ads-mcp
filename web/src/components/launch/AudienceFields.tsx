"use client";

import { MAX_INTERESTS, MAX_PLACES, RADIUS_MAX_KM, RADIUS_MIN_KM, type Interest, type Place } from "@/lib/launch/targeting";
import SearchPicker from "./SearchPicker";

export type PickedPlace = Omit<Place, "radius_km"> & { radius: string };
export type AudienceState = {
  countries: string; places: PickedPlace[]; interests: Interest[];
  ageMin: string; ageMax: string; gender: string; similar: boolean;
};
export const FIRST_AUDIENCE: AudienceState = { countries: "IN", places: [], interests: [], ageMin: "21", ageMax: "45", gender: "all", similar: false };

export const splitCountries = (v: string) => v.split(",").map((c) => c.trim().toUpperCase()).filter(Boolean);
export const radiusOk = (r: string) => r.trim() === "" || (/^\d+$/.test(r.trim()) && Number(r) >= RADIUS_MIN_KM && Number(r) <= RADIUS_MAX_KM);
export const toPlaces = (ps: PickedPlace[]): Place[] => ps.map(({ radius, ...p }) => ({ ...p, ...(p.type === "city" && radius.trim() ? { radius_km: Number(radius) } : {}) }));
export const placeText = (p: Pick<Place, "name" | "region" | "country_code" | "type">) =>
  [p.name, p.type === "city" ? p.region : "whole state", p.country_code].filter(Boolean).join(", ");

export default function AudienceFields({ clientId, account, value, locked, problem, onChange }: {
  clientId: string; account: string; value: AudienceState; locked: boolean; problem: string | null; onChange: (v: AudienceState) => void;
}) {
  const input = "w-full rounded border p-2 text-sm";
  const set = (p: Partial<AudienceState>) => onChange({ ...value, ...p });
  function addPlace(p: Place) {
    const { radius_km: _none, ...rest } = p;
    // A place inside a country replaces that country: Meta refuses both together.
    set({ places: [...value.places, { ...rest, radius: "" }], countries: splitCountries(value.countries).filter((c) => c !== p.country_code).join(", ") });
  }
  function removePlace(p: PickedPlace) {
    const places = value.places.filter((x) => x !== p);
    set({ places, ...(places.length === 0 && !value.countries.trim() ? { countries: p.country_code } : {}) });
  }
  const removeBtn = "shrink-0 rounded border px-3 py-1.5 text-sm hover:bg-gray-100 disabled:opacity-50";
  return (
    <section aria-label="Audience" className="space-y-4 rounded border p-3">
      <h2 className="font-medium">Who sees the ads</h2>
      <SearchPicker<Place> clientId={clientId} account={account} kind="place" label="Add a city or state" max={MAX_PLACES} disabled={locked}
        hint="Type a name, for example Gurugram. Without a city or state the ads show in the whole country."
        keyOf={(p) => `${p.type}:${p.key}`} textOf={placeText} picked={value.places.map((p) => `${p.type}:${p.key}`)} onPick={addPlace} />
      {value.places.length > 0 && (
        <ul aria-label="Chosen places" className="border-t">
          {value.places.map((p) => (
            <li key={`${p.type}:${p.key}`} className="flex flex-wrap items-center gap-3 border-b py-2 text-sm">
              <span className="min-w-0 flex-1 basis-40 break-words font-medium">{placeText(p)}</span>
              {p.type === "city" && (
                <label className="flex items-center gap-2">
                  <span aria-hidden="true">Radius, km</span>
                  <input aria-label={`Radius around ${p.name} in km`} inputMode="numeric" className="w-20 rounded border p-2 text-sm" value={p.radius} disabled={locked}
                    aria-invalid={!radiusOk(p.radius)} onChange={(e) => set({ places: value.places.map((x) => (x === p ? { ...x, radius: e.target.value } : x)) })} />
                </label>
              )}
              <button type="button" aria-label={`Remove ${p.name}`} className={removeBtn} disabled={locked} onClick={() => removePlace(p)}>Remove</button>
              {!radiusOk(p.radius) && <p role="alert" className="basis-full text-over-ink">Enter {RADIUS_MIN_KM} to {RADIUS_MAX_KM} km, or leave it empty for the city only.</p>}
            </li>
          ))}
        </ul>
      )}
      <label className="block text-sm">Whole countries (2-letter codes, comma separated)
        <input aria-label="Countries" className={input} value={value.countries} disabled={locked} onChange={(e) => set({ countries: e.target.value })} />
      </label>
      {problem && <p role="alert" className="text-sm text-over-ink">{problem}</p>}
      <div className="flex gap-2">
        <label className="block flex-1 text-sm">Age from<input aria-label="Age from" inputMode="numeric" className={input} value={value.ageMin} disabled={locked} onChange={(e) => set({ ageMin: e.target.value })} /></label>
        <label className="block flex-1 text-sm">Age to<input aria-label="Age to" inputMode="numeric" className={input} value={value.ageMax} disabled={locked} onChange={(e) => set({ ageMax: e.target.value })} /></label>
        <label className="block flex-1 text-sm">Gender
          <select aria-label="Gender" className={input} value={value.gender} disabled={locked} onChange={(e) => set({ gender: e.target.value })}>
            <option value="all">All</option><option value="male">Men</option><option value="female">Women</option>
          </select>
        </label>
      </div>
      <SearchPicker<Interest & { people?: number | null }> clientId={clientId} account={account} kind="interest" label="Interests (optional)" max={MAX_INTERESTS} disabled={locked}
        hint="Search in English. People need to match only one of the interests you add. Leave this empty to reach more people."
        keyOf={(i) => i.id} textOf={(i) => (i.people ? `${i.name} (up to ${i.people.toLocaleString("en-IN")} people)` : i.name)} picked={value.interests.map((i) => i.id)}
        onPick={(i) => set({ interests: [...value.interests, { id: i.id, name: i.name }] })} />
      {value.interests.length > 0 && (
        <ul aria-label="Chosen interests" className="border-t">
          {value.interests.map((i) => (
            <li key={i.id} className="flex items-center gap-3 border-b py-2 text-sm">
              <span className="min-w-0 flex-1 break-words font-medium">{i.name}</span>
              <button type="button" aria-label={`Remove ${i.name}`} className={removeBtn} disabled={locked} onClick={() => set({ interests: value.interests.filter((x) => x !== i) })}>Remove</button>
            </li>
          ))}
        </ul>
      )}
      <label className="flex items-start gap-3 border-t pt-4 text-sm">
        <input type="checkbox" checked={value.similar} disabled={locked} onChange={(e) => set({ similar: e.target.checked })} className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--color-black)]" />
        <span><span className="block font-semibold">Let Meta find similar people</span>
          <span className="block text-gray-600">Age, gender and interests become suggestions: Meta can show the ads to other adults if it expects results. The places stay fixed. Leave this off to keep your choices as limits.</span></span>
      </label>
    </section>
  );
}
