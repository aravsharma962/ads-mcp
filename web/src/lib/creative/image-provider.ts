import "server-only";
import OpenAI from "openai";
import type { ImageShape } from "./image-types";

/** Used when AI_IMAGE_MODEL is not set. Models retire, so set AI_IMAGE_MODEL when OpenAI replaces this one. */
const DEFAULT_MODEL = "gpt-image-2.5-flare";
const SIZE: Record<ImageShape, "1024x1024" | "1024x1536"> = { square: "1024x1024", portrait: "1024x1536" };

/** OFF unless IMAGE_GENERATION_ENABLED is exactly "1" and a key exists. */
export const imagesOn = (env: Record<string, string | undefined> = process.env) => env.IMAGE_GENERATION_ENABLED === "1" && !!env.OPENAI_API_KEY;

export function monthlyImageCap(env: Record<string, string | undefined> = process.env): number {
  const raw = env.AI_MONTHLY_IMAGE_CAP?.trim();
  const n = raw ? Number(raw) : NaN;
  return Number.isInteger(n) && n >= 0 && n <= 100_000 ? n : 30;
}

/** The service refused before making a picture, so nothing was used up. The message is safe to show. */
export class ImageRefusedError extends Error {}

export async function generateImage(prompt: string, shape: ImageShape): Promise<Uint8Array> {
  if (!imagesOn()) throw new ImageRefusedError("Making images with AI is switched off.");
  // No automatic second try: a slow request may already have been charged.
  const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY, timeout: 100_000, maxRetries: 0 });
  let res;
  try {
    res = await client.images.generate({ model: process.env.AI_IMAGE_MODEL?.trim() || DEFAULT_MODEL, prompt, n: 1, size: SIZE[shape] });
  } catch (e) {
    const status = (e as { status?: unknown })?.status, code = String((e as { code?: unknown })?.code ?? "");
    if (status === 429) throw new ImageRefusedError("The image service is busy or its credit is used up. Try again later.");
    if (/moderation|safety|content_policy/.test(code)) throw new ImageRefusedError("The image service refused this description. Change it and try again.");
    if (typeof status === "number" && status >= 400 && status < 500 && status !== 408) throw new ImageRefusedError("The image service did not accept the request. Ask the platform admin to check OPENAI_API_KEY and AI_IMAGE_MODEL.");
    throw new Error("image service failed");
  }
  const b64 = res.data?.[0]?.b64_json;
  if (!b64) throw new Error("no image returned");
  return new Uint8Array(Buffer.from(b64, "base64"));
}
