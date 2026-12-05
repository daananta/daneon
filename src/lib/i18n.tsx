"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";

export type Locale = "vi" | "en";

export const LOCALE_STORAGE_KEY = "daneon_locale_v1";

export interface LanguageContextValue {
  locale: Locale;
  setLocale: (next: Locale) => void;
  toggleLocale: () => void;
  t: (vi: string, en: string) => string;
}

export const NODE_KIND_LABELS_I18N: Record<string, { vi: string; en: string }> = {
  "pool-root": { vi: "Biểu đồ Pool", en: "Chart Card" },
  "safety-xray": { vi: "Quét Rủi Ro", en: "Safety X-Ray" },
  "jupiter-routing": { vi: "Tuyến Jupiter", en: "Jupiter Route" },
  "clmm-monte-carlo": { vi: "CLMM Monte Carlo", en: "CLMM Lab" },
  "rwa-basket": { vi: "Rổ RWA & Vàng", en: "RWA Basket" },
  "stress-hedge": { vi: "Lá Chắn Sốc Giá", en: "Stress Shield" },
  "custom-calc": { vi: "Bộ Tính Tùy Biến", en: "Custom Calc" },
  "genui-app": { vi: "Ứng Dụng AI", en: "AI Micro-App" },
  "whale-catalyst": { vi: "Cá Voi & Nến Đột Biến", en: "Whale & Catalyst" },
  "multi-compare": { vi: "So Sánh Đa Token", en: "Multi-Compare" },
};

const DEFAULT_CONTEXT: LanguageContextValue = {
  locale: "vi",
  setLocale: () => {},
  toggleLocale: () => {},
  t: (vi) => vi,
};

const LanguageContext = createContext<LanguageContextValue>(DEFAULT_CONTEXT);

export function LanguageProvider({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  // Always start in Vietnamese on SSR & first client render for zero hydration mismatch
  const [locale, setLocaleState] = useState<Locale>("vi");

  useEffect(() => {
    let active = true;
    try {
      const saved = window.localStorage.getItem(LOCALE_STORAGE_KEY);
      if (saved === "en") {
        queueMicrotask(() => {
          if (active) setLocaleState("en");
        });
      }
    } catch {
      // Ignore storage access failures in restricted environments
    }
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.lang = locale;
    }
  }, [locale]);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
    } catch {
      // Ignore storage write failures
    }
    if (typeof document !== "undefined") {
      document.documentElement.lang = next;
    }
  }, []);

  const toggleLocale = useCallback(() => {
    setLocaleState((prev) => {
      const next: Locale = prev === "vi" ? "en" : "vi";
      try {
        window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
      } catch {
        // Ignore storage write failures
      }
      if (typeof document !== "undefined") {
        document.documentElement.lang = next;
      }
      return next;
    });
  }, []);

  const t = useCallback(
    (vi: string, en: string): string => (locale === "vi" ? vi : en),
    [locale],
  );

  const value = useMemo<LanguageContextValue>(
    () => ({ locale, setLocale, toggleLocale, t }),
    [locale, setLocale, toggleLocale, t],
  );

  return (
    <LanguageContext.Provider value={value}>
      {children}
    </LanguageContext.Provider>
  );
}

export function useLanguage(): LanguageContextValue {
  return useContext(LanguageContext);
}
