"use client";

import React, { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { Toaster } from "sonner";

export function Providers({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 15_000,
            retry: 1,
            refetchOnWindowFocus: false,
          },
        },
      }),
  );

  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={250}>
        {children}
        <Toaster
          theme="dark"
          position="top-center"
          offset={{ top: 44 }}
          closeButton
          toastOptions={{
            className: "daneon-toast",
            style: {
              background: "#181b20",
              backgroundColor: "#181b20",
              border: "1px solid #2c303a",
              color: "#cfd2d8",
              boxShadow: "0 12px 32px rgba(0, 0, 0, 0.65)",
            },
          }}
        />
      </TooltipProvider>
    </QueryClientProvider>
  );
}
