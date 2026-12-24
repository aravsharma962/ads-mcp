import { MAX_UPLOAD_BYTES } from "@/lib/creative/image-types";

/** The hosting platform refuses request bodies a little over this size, so bigger pictures are saved again as JPEG. */
export const SEND_MAX = 4 * 1024 * 1024;

export function loadPicture(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("This picture could not be opened."));
    img.src = url;
  });
}

const blobOf = (canvas: HTMLCanvasElement, type: string, quality?: number) =>
  new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("This browser could not save the picture."))), type, quality));

export const canvasPng = (canvas: HTMLCanvasElement) => blobOf(canvas, "image/png");

/** A PNG when it is small enough to send, otherwise a JPEG. */
export async function canvasForSaving(canvas: HTMLCanvasElement): Promise<Blob> {
  const png = await canvasPng(canvas);
  return png.size <= SEND_MAX ? png : blobOf(canvas, "image/jpeg", 0.92);
}

/** Checks the size, and makes a file between 4 and 5 MB small enough to send. Throws with a message to show. */
export async function prepareUpload(file: File): Promise<Blob> {
  if (file.size > MAX_UPLOAD_BYTES) throw new Error("The image can be at most 5 MB.");
  if (file.size <= SEND_MAX) return file;
  const url = URL.createObjectURL(file);
  try {
    const img = await loadPicture(url);
    const scale = Math.min(1, 2160 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.naturalWidth * scale); canvas.height = Math.round(img.naturalHeight * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("This browser could not open the picture. Choose one under 4 MB.");
    ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const out = await blobOf(canvas, "image/jpeg", 0.88);
    if (out.size > SEND_MAX) throw new Error("Choose an image under 4 MB.");
    return out;
  } finally {
    URL.revokeObjectURL(url);
  }
}
