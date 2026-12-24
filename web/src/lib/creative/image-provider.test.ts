import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const sdk = vi.hoisted(() => ({ generate: vi.fn(), opts: null as any }));
vi.mock("openai", () => ({ default: class { images = { generate: sdk.generate }; constructor(o: unknown) { sdk.opts = o; } } }));
import { generateImage, ImageRefusedError, imagesOn, monthlyImageCap } from "./image-provider";

beforeEach(() => { sdk.generate.mockReset(); vi.stubEnv("IMAGE_GENERATION_ENABLED", "1"); vi.stubEnv("OPENAI_API_KEY", "k"); vi.stubEnv("AI_IMAGE_MODEL", ""); });
afterEach(() => vi.unstubAllEnvs());

describe("image provider", () => {
  it("is on only with the exact switch and a key", () => {
    expect(imagesOn({})).toBe(false);
    expect(imagesOn({ OPENAI_API_KEY: "k" })).toBe(false);
    expect(imagesOn({ IMAGE_GENERATION_ENABLED: "true", OPENAI_API_KEY: "k" })).toBe(false);
    expect(imagesOn({ IMAGE_GENERATION_ENABLED: "1" })).toBe(false);
    expect(imagesOn({ IMAGE_GENERATION_ENABLED: "1", OPENAI_API_KEY: "k" })).toBe(true);
  });
  it("cap: 30 by default, 0 is allowed, nonsense falls back to 30", () => {
    expect([undefined, "", "abc", "-1", "2.5"].map((v) => monthlyImageCap({ AI_MONTHLY_IMAGE_CAP: v }))).toEqual([30, 30, 30, 30, 30]);
    expect(monthlyImageCap({ AI_MONTHLY_IMAGE_CAP: "0" })).toBe(0);
    expect(monthlyImageCap({ AI_MONTHLY_IMAGE_CAP: "120" })).toBe(120);
  });
  it("uses AI_IMAGE_MODEL and never retries by itself", async () => {
    vi.stubEnv("AI_IMAGE_MODEL", "my-model");
    sdk.generate.mockResolvedValue({ data: [{ b64_json: Buffer.from("hey").toString("base64") }] });
    expect(Buffer.from(await generateImage("p", "portrait")).toString()).toBe("hey");
    expect(sdk.generate).toHaveBeenCalledWith({ model: "my-model", prompt: "p", n: 1, size: "1024x1536" });
    expect(sdk.opts.maxRetries).toBe(0);
  });
  it("a refusal is told apart from an unknown outcome, and hides service detail", async () => {
    sdk.generate.mockRejectedValue(Object.assign(new Error("key sk-secret is wrong"), { status: 401 }));
    const e = await generateImage("p", "square").catch((x) => x);
    expect(e).toBeInstanceOf(ImageRefusedError);
    expect(e.message).not.toMatch(/sk-secret/);
    for (const err of [new Error("timeout"), Object.assign(new Error("x"), { status: 500 })]) {
      sdk.generate.mockRejectedValue(err);
      expect(await generateImage("p", "square").catch((x) => x)).not.toBeInstanceOf(ImageRefusedError);
    }
    sdk.generate.mockResolvedValue({ data: [{ url: "https://x" }] });
    await expect(generateImage("p", "square")).rejects.toThrow("no image");
  });
  it("does nothing when switched off", async () => {
    vi.stubEnv("IMAGE_GENERATION_ENABLED", "");
    await expect(generateImage("p", "square")).rejects.toBeInstanceOf(ImageRefusedError);
    expect(sdk.generate).not.toHaveBeenCalled();
  });
});
