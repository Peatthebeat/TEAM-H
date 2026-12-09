import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  // Dev server is reached over the lab LAN IP; Next 16 blocks dev resources
  // from unknown origins (dead clicks = React never loads). Localhost is
  // always allowed, 10.10.20.106 must be listed explicitly.
  allowedDevOrigins: ["10.10.20.106"],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;