import type { VideoView } from "./types";

/** Made-up entries shown in the demo client's empty library. There is no file behind them and nothing to send. */
export const demoVideos = (): VideoView[] => [
  { id: "example-1", label: "A walk through the clinic", mime: "video/mp4", bytes: 14_200_000, duration: 22, width: 1080, height: 1920, created_at: "2026-12-01T06:00:00.000Z", file_url: null, cover_url: null, example: true },
  { id: "example-2", label: "What happens at a first visit", mime: "video/mp4", bytes: 31_500_000, duration: 95, width: 1920, height: 1080, created_at: "2026-11-24T06:00:00.000Z", file_url: null, cover_url: null, example: true },
];
