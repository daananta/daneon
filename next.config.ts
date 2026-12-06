import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* Enable slim standalone bundle in Docker/Cloud Run builds while keeping local `pnpm start` clean */
  ...(process.env.NEXT_OUTPUT_STANDALONE === "1"
    ? { output: "standalone" as const }
    : {}),
  cacheComponents: true,
  partialPrefetching: true,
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
