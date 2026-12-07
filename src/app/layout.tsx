import type { Metadata, Viewport } from "next";
import { Providers } from "@/components/Providers";
import { LanguageProvider } from "@/lib/i18n";
import "./globals.css";

const APP_TITLE =
  "DaNeon [10 Ne] — Solana Pre-Trade Risk Verdict, Paper/Mainnet Execution & Math-Verified Generative UI Terminal";
const APP_DESCRIPTION =
  "Solana pre-trade risk verdict, Mainnet-verified $1,000 Paper Trading & Jupiter/Orca/Raydium/Meteora/Kamino/Jito multi-protocol execution terminal with a math-verified Generative UI engine powered by CoinGecko Analyst Pro API and live Solana RPC.";

export const metadata: Metadata = {
  title: APP_TITLE,
  description: APP_DESCRIPTION,
  applicationName: "DaNeon [10 Ne]",
  keywords: [
    "DaNeon",
    "Solana",
    "Pre-Trade Risk Verdict",
    "Generative UI",
    "Paper Trading",
    "Jupiter",
    "Orca Whirlpool",
    "Kamino",
    "Jito",
    "CoinGecko Pro API",
    "Token-2022",
    "Google A2UI",
  ],
  openGraph: {
    type: "website",
    title: APP_TITLE,
    description: APP_DESCRIPTION,
    siteName: "DaNeon [10 Ne]",
  },
  twitter: {
    card: "summary_large_image",
    title: APP_TITLE,
    description: APP_DESCRIPTION,
  },
};

export const viewport: Viewport = {
  colorScheme: "dark",
  themeColor: "#0b090e",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="vi" className="h-full max-h-dvh overflow-hidden antialiased">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        {/* eslint-disable-next-line @next/next/no-page-custom-font */}
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600&display=swap"
        />
      </head>
      <body className="flex h-dvh max-h-dvh w-full flex-col overflow-hidden bg-[var(--surface-0)] text-[var(--foreground)] selection:bg-[#6d5ce7]/35 selection:text-zinc-50">
        <LanguageProvider>
          <Providers>{children}</Providers>
        </LanguageProvider>
      </body>
    </html>
  );
}
