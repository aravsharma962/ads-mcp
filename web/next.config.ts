import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Shared reports: the address is the key, so it must not leak through referrers, search engines, frames or caches.
  headers: async () => [{
    source: "/r/:path*",
    headers: [
      { key: "Referrer-Policy", value: "no-referrer" },
      { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "Cache-Control", value: "private, no-store" },
    ],
  }],
};

export default nextConfig;
