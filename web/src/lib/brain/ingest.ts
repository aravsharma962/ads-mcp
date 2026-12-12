import { SafeFetchError } from "@/lib/safe-fetch/safe-fetch";
import { chunkText } from "./chunker";
import { contentHash, csvToText, deriveTitle, htmlToText, normalizeText } from "./text";
import { DuplicateSourceError, type BrainDeps } from "./store";
import { EMBED_BATCH, MAX_CHUNKS, MAX_TEXT_BYTES, MAX_TITLE, type ChunkInsert, type Collection, type SourceRow } from "./types";

export class IngestError extends Error {
  constructor(public status: 409 | 422 | 500, message: string, public existingId?: string) {
    super(message);
    this.name = "IngestError";
  }
}

export type IngestInput = {
  tenantId: string; clientId: string | null; userId: string | null; collection: Collection;
  kind: "text" | "url" | "csv";
  text?: string; url?: string;
  title?: string; author?: string | null; publishedAt?: string | null; rights?: string | null; originalUrl?: string | null;
};
export type IngestResult = { source: SourceRow; semantic: boolean; embeddingError?: "unavailable" };

const clip = (s: string | null | undefined, max: number): string | null => {
  const t = (s ?? "").trim();
  return t ? Array.from(t).slice(0, max).join("") : null;
};
const sameHost = (a: string, b: string) => { try { return new URL(a).host === new URL(b).host; } catch { return false; } };
const tokensOf = (s: string) => Math.max(1, Math.ceil(s.length / 4));

/** Turns the input into plain text plus metadata. Pasted text never touches the network; a URL goes only through the safe fetcher. */
async function readInput(deps: BrainDeps, input: IngestInput): Promise<{ text: string; title: string | null; url: string | null }> {
  if (input.kind === "url") {
    let page;
    try {
      page = await deps.fetchUrl(input.url ?? "");
    } catch (e) {
      throw new IngestError(422, e instanceof SafeFetchError ? e.message : "Could not fetch that address.");
    }
    if (/html|xml/i.test(page.contentType)) {
      const h = htmlToText(page.text);
      const url = h.canonical && sameHost(h.canonical, page.url) ? h.canonical : page.url;
      return { text: h.text, title: h.title, url };
    }
    return { text: normalizeText(page.text), title: null, url: page.url };
  }
  if (input.kind === "csv") return { text: normalizeText(csvToText(input.text ?? "")), title: null, url: input.originalUrl ?? null };
  return { text: normalizeText(input.text ?? ""), title: null, url: input.originalUrl ?? null };
}

export async function ingestSource(deps: BrainDeps, input: IngestInput): Promise<IngestResult> {
  const { store, embedder } = deps;
  const read = await readInput(deps, input);
  const text = read.text;
  if (text.length === 0) throw new IngestError(422, input.kind === "csv" ? "That CSV has no data rows with text in them." : "There is no readable text to save.");
  if (Buffer.byteLength(text, "utf8") > MAX_TEXT_BYTES) throw new IngestError(422, "That is too large. The limit is 300 KB of text per source. Split it into smaller sources.");

  const chunks = chunkText(text);
  if (chunks.length > MAX_CHUNKS) throw new IngestError(422, `That would need ${chunks.length} sections and the limit is ${MAX_CHUNKS}. Split it into smaller sources.`);
  if (chunks.length === 0) throw new IngestError(422, "There is no readable text to save.");

  const scope = { tenantId: input.tenantId, clientId: input.clientId };
  const hash = contentHash(text);
  const dupMessage = "This text is already in the Brain.";
  const existing = await store.findByHash(scope, hash);
  if (existing) throw new IngestError(409, dupMessage, existing.id);

  let source: SourceRow;
  try {
    source = await store.insertSource({
      tenant_id: input.tenantId, client_id: input.clientId, collection: input.collection, kind: input.kind,
      title: clip(input.title, MAX_TITLE) ?? clip(read.title, MAX_TITLE) ?? deriveTitle(text),
      original_url: read.url, author: clip(input.author, 200), published_at: input.publishedAt ?? null,
      content_hash: hash, rights: clip(input.rights, 500), created_by: input.userId,
    });
  } catch (e) {
    if (e instanceof DuplicateSourceError) {
      const again = await store.findByHash(scope, hash);
      throw new IngestError(409, dupMessage, again?.id);
    }
    throw new IngestError(500, "Could not save this source. Try again.");
  }

  // Embeddings are optional. Any failure keeps the source and its text, keyword-only.
  let vectors: (number[] | null)[] = chunks.map(() => null);
  let semantic = false;
  let embeddingError: "unavailable" | undefined;
  if (embedder.available) {
    try {
      const all: number[][] = [];
      for (let i = 0; i < chunks.length; i += EMBED_BATCH) all.push(...(await embedder.embed(chunks.slice(i, i + EMBED_BATCH))));
      if (all.length !== chunks.length) throw new Error("count mismatch");
      vectors = all;
      semantic = true;
    } catch {
      embeddingError = "unavailable";
    }
  }

  try {
    const rows: ChunkInsert[] = chunks.map((content, ord) => ({
      source_id: source.id, tenant_id: input.tenantId, client_id: input.clientId, ord, content, tokens: tokensOf(content), embedding: vectors[ord],
    }));
    for (let i = 0; i < rows.length; i += 50) await store.insertChunks(rows.slice(i, i + 50));
    const ready = await store.updateSource(input.tenantId, source.id, { status: "ready", chunk_count: rows.length, error: null });
    if (!ready) throw new Error("source vanished");
    return { source: ready, semantic, ...(embeddingError ? { embeddingError } : {}) };
  } catch {
    try { await store.deleteChunks(input.tenantId, source.id); } catch { /* best effort */ }
    try { await store.updateSource(input.tenantId, source.id, { status: "failed", error: "Could not save this source. Try again.", chunk_count: 0 }); } catch { /* best effort */ }
    throw new IngestError(500, "Could not save this source. Try again.");
  }
}
