import type { Api, ClientRow } from "@/lib/api";
import { loadActionsData } from "@/lib/actions/data";
import { resultLabel } from "@/lib/actions/verdicts";
import { getBrainDeps } from "@/lib/brain/deps";
import { buildEvidenceBlock } from "@/lib/brain/evidence";
import { searchBrain } from "@/lib/brain/search";
import { getLatestProfile } from "@/lib/profile/store";
import type { ProfileRow } from "@/lib/profile/types";
import { loadTargets } from "@/lib/targets";
import type { ConceptRow, LinkRow } from "./concept-types";
import { conceptResults, whatWorked } from "./results";

const WINNERS_WAIT_MS = 12_000;

function profileLines(p: ProfileRow): string[] {
  const out = [`Main goal: ${p.objective}`];
  for (const o of (p.offers ?? []).slice(0, 10)) out.push(`Offer: ${o.name}${o.description ? ` - ${o.description}` : ""}${o.price != null ? ` (price ${p.currency} ${o.price})` : ""}`);
  if (p.tone) out.push(`Tone: ${p.tone}`);
  if (p.exclusions) out.push(`Never say or show: ${p.exclusions}`);
  if (p.assets_notes) out.push(`Photos and videos they have: ${p.assets_notes.slice(0, 600)}`);
  return out;
}

/** Winners come from Meta through the hub. Slow or failing numbers must not stop the idea generator. */
async function winnerLines(a: Api, client: ClientRow, concepts: ConceptRow[], links: LinkRow[]): Promise<string[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const d = await Promise.race([loadActionsData(a, client), new Promise<null>((r) => { timer = setTimeout(() => r(null), WINNERS_WAIT_MS); })]);
    if (!d) return [];
    const w = whatWorked(d, conceptResults(client.business_type, d, concepts.map((c) => c.id), links));
    const byId = new Map(concepts.map((c) => [c.id, c]));
    return [
      ...w.conceptIds.map((id) => byId.get(id)!).map((c) => `Worked before (cost within target): ${c.angle}, for ${c.audience}, opening "${c.hook}"`),
      ...w.adNames.map((n) => `Ad that worked, by its name in Meta: ${n}`),
    ];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export type ConceptContext = { data: string; evidence: string };

/** Collects what is known about the client. null when there is nothing to write from. */
export async function loadConceptContext(a: Api, client: ClientRow, i: { notes: string; concepts: ConceptRow[]; links: LinkRow[] }): Promise<ConceptContext | null> {
  const profile = await getLatestProfile(a.db, a.ctx.tenantId, client.id);
  if (!profile && i.notes.length < 10) return null;
  const query = [profile?.objective, ...(profile?.offers ?? []).slice(0, 3).map((o) => o.name), i.notes].filter(Boolean).join(" ");
  const [targets, brain, winners] = await Promise.all([
    loadTargets(a.db, client.id, client.business_type),
    searchBrain(getBrainDeps(), { tenantId: a.ctx.tenantId, clientId: client.id, query, limit: 5 }).then((r) => r.results, () => []),
    winnerLines(a, client, i.concepts, i.links),
  ]);
  const lines = [`Business name: ${client.name}`, ...(profile ? profileLines(profile) : [])];
  if (client.business_type === "ecommerce" ? targets.roas?.min : targets.cpl?.max) {
    lines.push(client.business_type === "ecommerce" ? `Target: at least ${targets.roas!.min} times the ad spend back in sales` : `Target: at most ${client.currency} ${targets.cpl!.max} per ${resultLabel(client.business_type)}`);
  }
  if (i.notes) lines.push(`Notes from the agency: ${i.notes}`);
  lines.push(...winners);
  return { data: lines.join("\n"), evidence: brain.length ? buildEvidenceBlock(brain) : "" };
}
