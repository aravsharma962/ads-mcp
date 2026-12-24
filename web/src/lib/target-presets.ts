import type { BusinessType } from "@/lib/metrics";

/**
 * Starting points for the cost target in India, taken from the upper middle of ranges in published 2026 guides
 * (clinics about 150 to 400, property about 400 to 1,200, business software and services about 150 to 1,500).
 * They only fill the form. The person checks the number and saves it.
 */
export const CPL_PRESETS: Partial<Record<BusinessType, { label: string; cpl: number }[]>> = {
  lead_gen: [{ label: "Clinic", cpl: 400 }, { label: "Real estate", cpl: 900 }],
  saas_b2b: [{ label: "Business software", cpl: 500 }],
};
export const presetsFor = (type: BusinessType, currency?: string) => (currency === "INR" ? CPL_PRESETS[type] ?? [] : []);
