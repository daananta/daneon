import type { NextConfig } from "next";

function extractRpcOrigins(rawUrl: string | undefined): string[] {
  if (!rawUrl?.trim()) return [];
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return [];
    const wsProtocol = parsed.protocol === "https:" ? "wss:" : "ws:";
    return [parsed.origin, `${wsProtocol}//${parsed.host}`];
  } catch {
    return [];
  }
}

const isProd = process.env.NODE_ENV === "production";

const CONNECT_SRC_ORIGINS = Array.from(
  new Set([
    "'self'",
    "https://api.mainnet-beta.solana.com",
    "https://solana-rpc.publicnode.com",
    "https://rpc.ankr.com",
    "https://*.helius-rpc.com",
    "https://*.quiknode.pro",
    "https://*.alchemy.com",
    "https://*.triton.one",
    "https://*.jup.ag",
    "https://quote-api.jup.ag",
    "https://api.jup.ag",
    "https://lite-api.jup.ag",
    "https://api.coingecko.com",
    "https://pro-api.coingecko.com",
    "https://api.geckoterminal.com",
    "https://api.dexscreener.com",
    "https://api.kamino.finance",
    "https://kobe.mainnet.jito.network",
    "https://api.orca.so",
    "https://api-v3.raydium.io",
    "https://dlmm-api.meteora.ag",
    "wss://api.mainnet-beta.solana.com",
    "wss://*.helius-rpc.com",
    ...(isProd
      ? []
      : [
          "ws://localhost:*",
          "http://localhost:*",
          "ws://127.0.0.1:*",
          "http://127.0.0.1:*",
        ]),
    ...extractRpcOrigins(process.env.NEXT_PUBLIC_SOLANA_RPC_URL),
  ])
).join(" ");

const SCRIPT_SRC = isProd
  ? "script-src 'self' 'unsafe-inline'"
  : "script-src 'self' 'unsafe-inline' 'unsafe-eval'";

const SECURITY_HEADERS = [
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains; preload",
  },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=()",
  },
  {
    key: "Content-Security-Policy",
    value: [
      "default-src 'self'",
      SCRIPT_SRC,
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "img-src 'self' data: blob: https:",
      "font-src 'self' data: https:",
      `connect-src ${CONNECT_SRC_ORIGINS}`,
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "object-src 'none'",
    ].join("; "),
  },
];

const nextConfig: NextConfig = {
  /* Enable slim standalone bundle in Docker/Cloud Run builds while keeping local `pnpm start` clean */
  ...(process.env.NEXT_OUTPUT_STANDALONE === "1"
    ? { output: "standalone" as const }
    : {}),
  cacheComponents: true,
  partialPrefetching: true,
  serverExternalPackages: [
    "@kamino-finance/klend-sdk",
    "@orca-so/whirlpools-sdk",
    "@orca-so/common-sdk",
    "@coral-xyz/anchor",
    "@raydium-io/raydium-sdk-v2",
    "@meteora-ag/dlmm",
    "@solana/spl-stake-pool",
    "@solana/spl-token",
    "@solana/kit",
  ],
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: SECURITY_HEADERS,
      },
    ];
  },
  // --webpack is useful in environments that disallow Turbopack worker
  // sockets. Run the same Tailwind loader before Next processes globals.css.
  webpack(config) {
    config.module.rules.push({
      test: /[\\/]app[\\/]globals\.css$/,
      enforce: "pre",
      loader: "@tailwindcss/turbopack",
    });
    return config;
  },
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
