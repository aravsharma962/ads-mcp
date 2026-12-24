import { describe, expect, it } from "vitest";
import { checkImage } from "./image-bytes";

const b64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"));
const PNG = b64("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==");
const WEBP = b64("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==");
const JPEG = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 1, 0xff, 0xc0, 0, 11, 8, 0, 1, 0, 1, 1, 1, 0x11, 0,   // JFIF part, then a 1 x 1 frame
  0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 0x12, 0x34, 0xff, 0xd9,
]);

describe("checkImage", () => {
  it("accepts whole pictures, also with data after the end", () => {
    expect(checkImage(PNG)).toBe("image/png");
    expect(checkImage(JPEG)).toBe("image/jpeg");
    expect(checkImage(new Uint8Array([...JPEG, 1, 2, 3, 4]))).toBe("image/jpeg");
    expect(checkImage(WEBP)).toBe("image/webp");
  });
  it("refuses every cut-off version", () => {
    for (const whole of [PNG, JPEG, WEBP]) for (let n = 0; n < whole.length; n++) expect(checkImage(whole.slice(0, n)), String(n)).toBeNull();
  });
  it("refuses headers followed by rubbish, and a zero size", () => {
    for (const whole of [PNG, JPEG, WEBP]) expect(checkImage(new Uint8Array([...whole.slice(0, 12), ...new Array(60).fill(1)]))).toBeNull();
    const flat = PNG.slice(); flat.fill(0, 16, 20);
    expect(checkImage(flat)).toBeNull();
  });
});
