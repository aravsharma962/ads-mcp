/** Video library types and limits. Safe to import in the browser. The limits are also in migration 019. */
export const VIDEO_MIMES = ["video/mp4", "video/quicktime"] as const;
export type VideoMime = (typeof VIDEO_MIMES)[number];
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
export const MAX_VIDEOS = 20;
export const MAX_TOTAL_BYTES = 300 * 1024 * 1024;
export const LABEL_MAX = 80;

export type VideoView = {
  id: string; label: string; mime: VideoMime; bytes: number; duration: number | null; width: number | null; height: number | null;
  created_at: string; file_url: string | null; cover_url: string | null;
  /** Made-up entry of the demo client: no file behind it. */
  example?: boolean;
};
export type VideosResponse = { set_up: boolean; videos: VideoView[]; used_bytes: number; can_send: boolean };
export type StartedUpload = { id: string; upload_url: string; mime: VideoMime };
/** Where a video stands with Meta, for one ad account. */
export type MetaVideoState = { state: "none" | "processing" | "ready" | "failed"; message?: string };

export const videoTitle = (v: Pick<VideoView, "label" | "created_at">) => v.label || `Video, ${v.created_at.slice(0, 10)}`;
export const mb = (bytes: number) => `${Math.max(0.1, bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
