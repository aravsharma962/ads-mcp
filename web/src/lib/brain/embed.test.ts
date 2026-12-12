import { describe, it, expect, vi, beforeEach } from "vitest";
const create = vi.hoisted(() => vi.fn());
const ctor = vi.hoisted(() => vi.fn());
vi.mock("openai", () => ({ default: class { embeddings = { create }; constructor(o: unknown) { ctor(o); } } }));
import { createEmbedder } from "./embed";
import { EMBED_DIMS } from "./types";

const vec = () => Array.from({ length: EMBED_DIMS }, () => 0.1);
beforeEach(() => { create.mockReset(); ctor.mockReset(); });

describe("createEmbedder", () => {
  it("is unavailable without an API key and never calls the provider", async () => {
    const e = createEmbedder({});
    expect(e.available).toBe(false);
    await expect(e.embed(["x"])).rejects.toThrow();
    expect(create).not.toHaveBeenCalled();
  });
  it("uses the default model and asks for 1536 dimensions", async () => {
    create.mockResolvedValue({ data: [{ index: 0, embedding: vec() }] });
    const e = createEmbedder({ OPENAI_API_KEY: "k" });
    expect(e.available).toBe(true);
    await e.embed(["hello"]);
    expect(create).toHaveBeenCalledWith({ model: "text-embedding-3-small", input: ["hello"], dimensions: 1536 });
  });
  it("honours EMBEDDING_MODEL and does not send dimensions to other model families", async () => {
    create.mockResolvedValue({ data: [{ index: 0, embedding: vec() }] });
    await createEmbedder({ OPENAI_API_KEY: "k", EMBEDDING_MODEL: "text-embedding-ada-002" }).embed(["a"]);
    expect(create).toHaveBeenCalledWith({ model: "text-embedding-ada-002", input: ["a"] });
  });
  it("returns vectors in input order even if the provider shuffles them", async () => {
    const a = vec(); a[0] = 1; const b = vec(); b[0] = 2;
    create.mockResolvedValue({ data: [{ index: 1, embedding: b }, { index: 0, embedding: a }] });
    const out = await createEmbedder({ OPENAI_API_KEY: "k" }).embed(["a", "b"]);
    expect(out[0][0]).toBe(1);
    expect(out[1][0]).toBe(2);
  });
  it("rejects wrong sizes, wrong counts and non-numbers", async () => {
    const e = createEmbedder({ OPENAI_API_KEY: "k" });
    create.mockResolvedValueOnce({ data: [{ index: 0, embedding: [1, 2, 3] }] });
    await expect(e.embed(["a"])).rejects.toThrow();
    create.mockResolvedValueOnce({ data: [] });
    await expect(e.embed(["a"])).rejects.toThrow();
    create.mockResolvedValueOnce({ data: [{ index: 0, embedding: [...vec().slice(1), "x"] }] });
    await expect(e.embed(["a"])).rejects.toThrow();
  });
  it("does nothing for an empty list", async () => {
    expect(await createEmbedder({ OPENAI_API_KEY: "k" }).embed([])).toEqual([]);
    expect(create).not.toHaveBeenCalled();
  });
});
