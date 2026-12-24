/** Image library types. Safe to import in the browser. */
export const IMAGE_SOURCES = ["generated", "uploaded", "composed"] as const;
export type ImageSource = (typeof IMAGE_SOURCES)[number];
export const SOURCE_LABEL: Record<ImageSource, string> = { generated: "Made with AI", uploaded: "Uploaded", composed: "Made in the ad maker" };
export const IMAGE_MIMES = ["image/png", "image/jpeg", "image/webp"] as const;
export type ImageMime = (typeof IMAGE_MIMES)[number];
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
export const IMAGE_SHAPES = ["square", "portrait"] as const;
export type ImageShape = (typeof IMAGE_SHAPES)[number];
/** How long a link for Meta works. Meta copies the picture when the ad is created, so a day is enough. */
export const LINK_HOURS = 24;

export type ImageView = { id: string; source: ImageSource; mime: ImageMime; bytes: number; prompt: string | null; created_at: string; file_url: string };
export type ImagesResponse = {
  set_up: boolean; images: ImageView[]; can_link: boolean;
  generation: { on: boolean; used: number; cap: number };
};
