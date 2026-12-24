// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { prepareUpload, SEND_MAX } from "./picture";

const MB = 1024 * 1024;
const photo = (size: number) => { const f = new File(["x"], "a.jpg", { type: "image/jpeg" }); Object.defineProperty(f, "size", { value: size }); return f; };
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("never sends more than the hosting platform takes (4.5 MB): bigger photos are made smaller first", async () => {
  expect(SEND_MAX).toBeLessThan(4.5 * 1000 * 1000);
  const small = photo(SEND_MAX);
  expect(await prepareUpload(small)).toBe(small);

  URL.createObjectURL = () => "blob:1"; URL.revokeObjectURL = () => undefined;
  vi.stubGlobal("Image", class { naturalWidth = 4320; naturalHeight = 2160; onload?: () => void; set src(_: string) { setTimeout(() => this.onload?.(), 0); } });
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage, fillRect: vi.fn() } as never);
  let out = new Blob(["small"], { type: "image/jpeg" });
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) => cb(out));
  expect(await prepareUpload(photo(4.8 * MB))).toBe(out);
  expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 2160, 1080);

  out = new Blob(["x"]); Object.defineProperty(out, "size", { value: SEND_MAX + 1 });
  await expect(prepareUpload(photo(4.8 * MB))).rejects.toThrow(/under 4 MB/);
  await expect(prepareUpload(photo(6 * MB))).rejects.toThrow(/at most 5 MB/);
});
