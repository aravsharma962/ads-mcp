import type { AiProvider, CompletionInput } from "@/lib/ai/provider";

/** True when the chosen AI provider has its model and key set. Never throws, never reveals which part is missing. */
export function aiConfigured(env: Record<string, string | undefined> = process.env): boolean {
  const openai = (env.AI_PROVIDER ?? "claude").toLowerCase() === "openai";
  return openai ? !!(env.AI_MODEL_OPENAI && env.OPENAI_API_KEY) : !!(env.AI_MODEL_CLAUDE && env.ANTHROPIC_API_KEY);
}

/** Takes the first JSON object out of a model reply (a markdown fence around it is fine). No repairing: bad JSON is undefined. */
export function extractJson(text: string): unknown | undefined {
  const t = String(text ?? "").trim();
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start < 0 || end <= start) return undefined;
  try { return JSON.parse(t.slice(start, end + 1)); } catch { return undefined; }
}

export type JsonRun = { json: unknown | undefined; tokensIn: number; tokensOut: number; provider: string };

/** One tool-less completion. Provider errors are turned into a plain Error so no provider detail leaks. */
export async function runJson(provider: AiProvider, system: string, user: string, long?: CompletionInput["long"]): Promise<JsonRun> {
  try {
    const r = await provider.complete({ system, messages: [{ role: "user", content: user }], tools: [], ...(long ? { long } : {}) });
    return { json: extractJson(r.text), tokensIn: r.tokensIn, tokensOut: r.tokensOut, provider: provider.name };
  } catch {
    throw new Error("The AI service could not answer right now.");
  }
}

/** Words of a text, lowercase, letters and digits only. Used to detect copied runs of words. */
export function wordsOf(text: string): string[] {
  return String(text ?? "").toLowerCase().normalize("NFKC").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** The set of every `n` word run in a source text (capped so a huge page cannot use unbounded memory). */
export function ngramSet(sourceText: string, n = 12, maxWords = 60_000): Set<string> {
  const w = wordsOf(sourceText).slice(0, maxWords);
  const out = new Set<string>();
  for (let i = 0; i + n <= w.length; i++) out.add(w.slice(i, i + n).join(" "));
  return out;
}

/** True when `candidate` repeats any `n` words in a row from the source. */
export function sharesRun(candidate: string, source: Set<string>, n = 12): boolean {
  const w = wordsOf(candidate);
  for (let i = 0; i + n <= w.length; i++) if (source.has(w.slice(i, i + n).join(" "))) return true;
  return false;
}
