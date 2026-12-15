import type { Metadata, Viewport } from "next";
import { Providers } from "@/components/Providers";
import { LanguageProvider } from "@/lib/i18n";
import "./globals.css";

const APP_TITLE = "DaNeon — Solana Trading Terminal";
const APP_DESCRIPTION =
  "Solana trading terminal with live Jupiter swaps, on-chain token checks, and strategy simulation.";

function resolveMetadataBase(): URL {
  const raw = process.env.APP_URL?.trim() || process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (raw) {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed;
    } catch {
      // Fall back to localhost when unset or invalid during local builds.
    }
  }
  return new URL("http://localhost:3000");
}

export const metadata: Metadata = {
  metadataBase: resolveMetadataBase(),
  title: APP_TITLE,
  description: APP_DESCRIPTION,
  applicationName: "DaNeon",
  keywords: [
    "DaNeon",
    "Solana",
    "Trading Terminal",
    "Jupiter",
    "Orca",
    "Raydium",
    "Kamino",
    "Jito",
    "Token-2022",
  ],
  openGraph: {
    type: "website",
    title: APP_TITLE,
    description: APP_DESCRIPTION,
    siteName: "DaNeon",
    images: [
      {
        url: "/brand/daneon-og.png",
        width: 1200,
        height: 630,
        alt: "DaNeon — Check the exit before you buy",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: APP_TITLE,
    description: APP_DESCRIPTION,
    images: ["/brand/daneon-og.png"],
  },
};

export const viewport: Viewport = {
  colorScheme: "dark",
  themeColor: "#131417",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="h-full max-h-dvh overflow-hidden antialiased">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        {/* eslint-disable-next-line @next/next/no-page-custom-font */}
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600&display=swap"
        />
      </head>
      <body className="flex h-dvh max-h-dvh w-full flex-col overflow-hidden bg-[var(--surface-0)] text-[var(--foreground)] selection:bg-zinc-300/25 selection:text-zinc-50">
        <LanguageProvider>
          <Providers>{children}</Providers>
        </LanguageProvider>
      </body>
    </html>
  );
}
