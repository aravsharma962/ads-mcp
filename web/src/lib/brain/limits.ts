import { createLimiter } from "@/lib/ratelimit";

/** Best-effort per-user limits for the two routes that cost money (fetching pages, embeddings). */
export const ingestLimiter = createLimiter({ limit: 20, windowMs: 60_000 });
export const searchLimiter = createLimiter({ limit: 60, windowMs: 60_000 });
