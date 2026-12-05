import type { Metadata, Viewport } from "next";
import { Providers } from "@/components/Providers";
import { LanguageProvider } from "@/lib/i18n";
import "./globals.css";

const APP_TITLE =
  "DaNeon [10 Ne] — Spatial Quant Whiteboard & Dynamic Generative-UI Lab on Solana";
const APP_DESCRIPTION =
  "Spatial quantitative whiteboard & dynamic generative-UI micro-app lab on Solana. Powered by CoinGecko Analyst Pro API, live Solana RPC token inspection, Jupiter routing, and Google A2UI v1.0.";

export const metadata: Metadata = {
  title: APP_TITLE,
  description: APP_DESCRIPTION,
  applicationName: "DaNeon [10 Ne]",
  keywords: [
    "DaNeon",
    "Solana",
    "Quantitative Whiteboard",
    "Generative UI",
    "Google A2UI",
    "CoinGecko Pro API",
    "CLMM",
    "Jupiter",
    "Token-2022",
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
