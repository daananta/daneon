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
  themeColor: "#080b10",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="vi" className="h-full antialiased">
      <body className="min-h-full flex flex-col bg-[var(--surface-0)] text-slate-100 selection:bg-sky-400/30 selection:text-sky-100">
        <LanguageProvider>
          <Providers>{children}</Providers>
        </LanguageProvider>
      </body>
    </html>
  );
}
