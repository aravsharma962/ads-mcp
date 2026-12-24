/** Creative concepts: types, limits and the angle checklist. Safe to import in the browser. */
import { z } from "zod";
import type { PolicyFlag } from "./policy";
import type { TargetState } from "@/lib/actions/types";

export const LANGUAGES = ["en", "hi", "hinglish"] as const;
export type Language = (typeof LANGUAGES)[number];
export const LANGUAGE_LABEL: Record<Language, string> = { en: "English", hi: "Hindi", hinglish: "Hinglish" };

/** Same buttons as New campaign (lib/launch CTAS). A test keeps the two lists equal. */
export const CONCEPT_CTAS = ["LEARN_MORE", "SHOP_NOW", "SIGN_UP", "CONTACT_US", "GET_QUOTE", "ORDER_NOW"] as const;
export const ctaLabel = (c: string) => { const t = c.replace(/_/g, " ").toLowerCase(); return t.charAt(0).toUpperCase() + t.slice(1); };

const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const shape = {
  angle: text(2, 200), audience: text(2, 300), hook: text(2, 200), primary_text: text(5, 1000), headline: text(2, 80),
  cta: z.enum(CONCEPT_CTAS),
};
/** What a person must fill in. The image idea and the reel script are optional. */
export const ConceptInput = z.object({ ...shape, image_idea: text(0, 800).default(""), reel_script: text(0, 1500).default(""), language: z.enum(LANGUAGES).default("en") }).strict();
/** What the AI must return: every part. */
export const AiConcept = z.object({ ...shape, image_idea: text(10, 800), reel_script: text(20, 1500) }).strict();
export type ConceptFields = z.infer<typeof AiConcept>;

export const MIN_CONCEPTS = 4;
export const MAX_CONCEPTS = 6;
export const GenerateConceptsBody = z.object({
  language: z.enum(LANGUAGES).default("en"),
  count: z.number().int().min(MIN_CONCEPTS).max(MAX_CONCEPTS).default(5),
  notes: z.string().trim().max(1500).default(""),
  like_concept_id: z.string().uuid().optional(),
}).strict();

export type ConceptRow = ConceptFields & {
  id: string; tenant_id: string; client_id: string; set_id: string; source: "ai" | "manual"; language: Language;
  policy_flags: PolicyFlag[]; created_by: string | null; created_at: string; archived_at: string | null;
};
export type ConceptView = Omit<ConceptRow, "tenant_id" | "client_id" | "created_by" | "archived_at">;
export type ConceptsResponse = { set_up: boolean; concepts: ConceptView[]; ai_available: boolean; has_profile: boolean; policy_note: string };
export type GenerateConceptsResponse = { concepts: ConceptView[]; asked: number; too_similar: number; unusable: number };

export type LinkRow = { ad_id: string; concept_id: string };
export type ConceptResult = {
  concept_id: string; ads: { ad_id: string; name: string }[];
  spend: number; results: number; cost: number | null;
  /** null when the client has no usable target. */
  state: TargetState | null;
};
export type ConceptResultsResponse = {
  set_up: boolean; ad_account: boolean; currency: string; result_label: string; limit: number | null; days: number;
  results: ConceptResult[]; unlinked: { ad_id: string; name: string; spend: number }[];
};

/** Different reasons to respond. Used as the checklist without AI, and to push the AI apart. */
export const ANGLES: { name: string; ask: string }[] = [
  { name: "The offer", ask: "What exactly do they get, for how much, and until when?" },
  { name: "The problem", ask: "What small, everyday trouble does this remove?" },
  { name: "Proof", ask: "Which true number, review or completed job can you show?" },
  { name: "The doubt", ask: "What makes people hesitate, and what is the honest answer?" },
  { name: "How it works", ask: "What happens in the first three steps after they enquire?" },
  { name: "Time saved", ask: "How long does it take here, and how long the usual way?" },
  { name: "The usual way", ask: "What do people do today, and what is different here?" },
  { name: "Close to home", ask: "Which area do you serve, and what do locals recognise?" },
  { name: "Behind the scenes", ask: "What would people be surprised to see at your place of work?" },
  { name: "An easy first step", ask: "What is the smallest thing they can do without paying?" },
  { name: "The occasion", ask: "Which festival, season or date makes this the right week?" },
  { name: "Who it is for", ask: "Who is this right for, and who should not buy it?" },
];
