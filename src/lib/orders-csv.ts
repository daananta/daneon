/** Token metadata and route labels are untrusted, even in a CSV export. */
export function exportOrdersCsv(header: string[], rows: string[][]): string {
  function escapeCell(value: string) {
    const text = String(value);
    const isNumber = /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(text);
    const prefix = !isNumber && /^[\s\uFEFF]*[=+\-@]/.test(text) ? "'" : "";
    return `"${prefix}${text.replaceAll('"', '""')}"`;
  }
  return [header.join(","), ...rows.map(row => row.map(escapeCell).join(","))].join("\n");
}
