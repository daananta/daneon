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

export const I18N_STRINGS = {
  viewTiling: { vi: "Lưới", en: "Grid" },
  viewBoard: { vi: "Bảng", en: "Board" },
  builtinLayouts: { vi: "Bố cục có sẵn", en: "Built-in Layouts" },
  dataSources: { vi: "Nguồn dữ liệu", en: "Data Sources" },
  updatedSecondsAgo: { vi: "Cập nhật {s}s trước", en: "Updated {s}s ago" },
  verifySource: { vi: "Nguồn", en: "Source" },
  retry: { vi: "Thử lại", en: "Retry" },
  loadingData: { vi: "Đang tải dữ liệu...", en: "Loading data..." },
  dataStale: { vi: "Dữ liệu có thể đã cũ", en: "Data may be stale" },
  noData: { vi: "Chưa có dữ liệu", en: "No data available" },
  desktopRecommended: {
    vi: "Khuyên dùng màn hình ≥1024px để hiển thị tối ưu.",
    en: "Screen ≥1024px recommended for optimal layout.",
  },
  workspaceSaved: { vi: "Đã lưu workspace", en: "Workspace saved" },
  workspaceLoaded: { vi: "Đã tải workspace", en: "Workspace loaded" },
  apiError: { vi: "Lỗi tải dữ liệu", en: "Data fetch error" },
  addPanel: { vi: "Thêm panel", en: "Add panel" },
  openInBoard: { vi: "Xem trên Bảng", en: "View on Board" },
} as const;

export type I18nKey = keyof typeof I18N_STRINGS;

export function formatI18nString(
  locale: Locale,
  key: I18nKey,
  vars?: Record<string, string | number>,
): string {
  const template: string = I18N_STRINGS[key][locale];
  if (!vars) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, k: string) =>
    Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : `{${k}}`,
  );
}

export interface LanguageContextValue {
  locale: Locale;
  setLocale: (next: Locale) => void;
  toggleLocale: () => void;
  t: (vi: string, en: string) => string;
  tk: (key: I18nKey, vars?: Record<string, string | number>) => string;
}

export const NODE_KIND_LABELS_I18N: Record<string, { vi: string; en: string }> = {
  "pool-root": { vi: "Biểu đồ", en: "Chart" },
  "safety-xray": { vi: "Kiểm tra token", en: "Token Check" },
  "jupiter-routing": { vi: "Tuyến Jupiter", en: "Jupiter Route" },
  "clmm-monte-carlo": { vi: "Mô phỏng LP", en: "LP Simulator" },
  "rwa-basket": { vi: "Rổ RWA", en: "RWA Basket" },
  "stress-hedge": { vi: "Kịch bản sốc giá", en: "Stress Test" },
  "custom-calc": { vi: "Bảng tính", en: "Calculator" },
  "genui-app": { vi: "Mô phỏng", en: "Simulation" },
  "whale-catalyst": { vi: "Cá voi & Biến động", en: "Whale Activity" },
  "multi-compare": { vi: "So sánh token", en: "Compare" },
  "new-tab": { vi: "Tab mới", en: "New Tab" },
  portfolio: { vi: "Danh mục", en: "Portfolio" },
  "execution-flow": { vi: "Thực thi", en: "Execution" },
};

const DEFAULT_CONTEXT: LanguageContextValue = {
  locale: "vi",
  setLocale: () => {},
  toggleLocale: () => {},
  t: (vi) => vi,
  tk: (key, vars) => formatI18nString("vi", key, vars),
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
      if (saved === "en" || saved === "vi") {
        if (saved === "en") {
          queueMicrotask(() => {
            if (active) setLocaleState("en");
          });
        }
      } else {
        // Auto-detect browser language on cold start so international judges see English immediately
        const browserLang = (
          window.navigator?.language ||
          window.navigator?.languages?.[0] ||
          "en"
        ).toLowerCase();
        if (!browserLang.startsWith("vi")) {
          queueMicrotask(() => {
            if (active) setLocaleState("en");
          });
        }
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

  const tk = useCallback(
    (key: I18nKey, vars?: Record<string, string | number>): string =>
      formatI18nString(locale, key, vars),
    [locale],
  );

  const value = useMemo<LanguageContextValue>(
    () => ({ locale, setLocale, toggleLocale, t, tk }),
    [locale, setLocale, toggleLocale, t, tk],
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
