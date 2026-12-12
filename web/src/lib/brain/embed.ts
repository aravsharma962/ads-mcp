import OpenAI from "openai";
import { EMBED_DIMS } from "./types";
import type { Embedder } from "./store";

const DEFAULT_MODEL = "text-embedding-3-small";

/**
 * Embeddings through the already installed openai SDK. Without OPENAI_API_KEY the Brain stays keyword-only.
 * Errors are thrown as a plain Error: callers never show provider details to anyone.
 */
export function createEmbedder(env: Record<string, string | undefined> = process.env): Embedder {
  const key = env.OPENAI_API_KEY;
  const model = env.EMBEDDING_MODEL?.trim() || DEFAULT_MODEL;
  if (!key) return { available: false, embed: async () => { throw new Error("embeddings not configured"); } };
  return {
    available: true,
    async embed(texts) {
      if (texts.length === 0) return [];
      const client = new OpenAI({ apiKey: key, timeout: 30_000, maxRetries: 1 });
      const res = await client.embeddings.create({
        model, input: texts, ...(model.startsWith("text-embedding-3") ? { dimensions: EMBED_DIMS } : {}),
      });
      const rows = [...res.data].sort((a, b) => a.index - b.index);
      if (rows.length !== texts.length) throw new Error("embedding count mismatch");
      return rows.map((r) => {
        const v = r.embedding;
        if (!Array.isArray(v) || v.length !== EMBED_DIMS || v.some((x) => typeof x !== "number" || !Number.isFinite(x))) throw new Error("embedding size mismatch");
        return v;
      });
    },
  };
}
