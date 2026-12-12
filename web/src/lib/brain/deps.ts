import "server-only";
import { safeFetchText } from "@/lib/safe-fetch/safe-fetch";
import { createServiceClient } from "@/lib/supabase/service";
import { createEmbedder } from "./embed";
import { createSupabaseBrainStore } from "./supabaseStore";
import type { BrainDeps } from "./store";

/** The real dependencies for the Brain routes. Tests replace this module. URLs can only be fetched through the SSRF-safe fetcher. */
export function getBrainDeps(): BrainDeps {
  return { store: createSupabaseBrainStore(createServiceClient()), embedder: createEmbedder(), fetchUrl: (url) => safeFetchText(url) };
}
