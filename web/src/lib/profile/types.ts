/** Business profile ("brand memory") contract. Pure types and the input schema. */
import { z } from "zod";

// Strips NUL and other control characters (Postgres rejects NUL in text), keeps newlines and tabs.
const clean = (s: string) => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
const text = (max: number) => z.string().transform(clean).pipe(z.string().max(max));
const optText = (max: number) =>
  z.union([z.null(), text(max)]).optional().transform((v) => (v == null || v === "" ? null : v));
const optNum = (min: number, max: number) =>
  z.union([z.null(), z.number().finite().min(min).max(max)]).optional().transform((v) => (v == null ? null : v));

export const KpiTarget = z.object({
  cpl_max: z.number().finite().positive().max(1e9).optional(),
  cpa_max: z.number().finite().positive().max(1e9).optional(),
  roas_min: z.number().finite().positive().max(1000).optional(),
  qualified_leads_per_month: z.number().int().positive().max(1e7).optional(),
}).strict();
export type KpiTarget = z.infer<typeof KpiTarget>;

export const Offer = z.object({
  name: text(120).pipe(z.string().min(1)),
  description: optText(500),
  price: optNum(0, 1e9),
}).strict();
export type Offer = z.infer<typeof Offer>;

export const ProfileInput = z.object({
  objective: text(500).pipe(z.string().min(3, "Describe the main goal in at least 3 characters.")),
  kpi_target: KpiTarget.optional().default({}),
  currency: z.string().transform((s) => s.trim().toUpperCase()).pipe(z.string().regex(/^[A-Z]{3}$/, "Currency must be a 3-letter code such as INR.")).optional(),
  monthly_budget: optNum(0, 1e12),
  margin_pct: optNum(0, 100),
  capacity_per_month: z.union([z.null(), z.number().int().min(0).max(1e9)]).optional().transform((v) => (v == null ? null : v)),
  offers: z.array(Offer).max(20, "Add at most 20 offers.").optional().default([]),
  exclusions: optText(2000),
  tone: optText(500),
  assets_notes: optText(2000),
  attribution_notes: optText(2000),
  approval_owner: z.union([z.null(), z.string().uuid()]).optional().transform((v) => v ?? null),
}).strict();
export type ProfileInput = z.output<typeof ProfileInput>;

export type ProfileRow = {
  id: string; tenant_id: string; client_id: string; version: number;
  objective: string; kpi_target: KpiTarget; currency: string;
  monthly_budget: number | null; margin_pct: number | null; capacity_per_month: number | null;
  offers: Offer[]; exclusions: string | null; tone: string | null; assets_notes: string | null; attribution_notes: string | null;
  approval_owner: string | null; created_by: string | null; created_at: string;
};
export type ProfileHistoryItem = { version: number; created_at: string; created_by: string | null; objective: string };

export type ChecklistId = "ad_account" | "tracking" | "targets" | "profile" | "team";
export type ChecklistItem = { id: ChecklistId; label: string; done: boolean; next_step: string; href: string };
export type Checklist = { items: ChecklistItem[]; done_count: number; total: number; audit_ready: boolean; audit_readiness: string };

export type ProfileResponse = {
  profile: ProfileRow | null;
  history: ProfileHistoryItem[];
  checklist: Checklist;
  can_edit: boolean;
  default_currency: string;
};
export type ProfileSaveResponse = { profile: ProfileRow; created: boolean };
