"use client";
import { useLanguage } from "@/lib/i18n";
import type { WhiteboardNodeItem } from "@/whiteboard/types";

export interface QuantPanelProps { node: WhiteboardNodeItem; onClose?: () => void }

export function QuantPanel({ node, onClose }: QuantPanelProps) {
  const { t } = useLanguage();
  return (
    <section aria-label={node.title} className="flex h-full flex-col items-center justify-center gap-3 p-4">
      <p>{t("Bảng này đã ngừng hoạt động", "Legacy panel retired")}</p>
      {onClose && <button type="button" className="underline" onClick={onClose}>{t("Đóng", "Close")}</button>}
    </section>
  );
}
