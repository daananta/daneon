/** Keep upstream diagnostics useful without exposing endpoint credentials or stack traces. */
export function sanitizeUpstreamError(
  raw: unknown,
  fallback = "Upstream request failed",
  timeoutMessage = "Upstream request timed out"
): string {
  if (raw && typeof raw === "object" && "name" in raw &&
      (raw.name === "AbortError" || raw.name === "TimeoutError")) {
    return timeoutMessage;
  }
  const message = raw instanceof Error ? raw.message : typeof raw === "string" ? raw : "";
  const firstLine = message.split(/[\r\n]/, 1)[0].trim();
  if (!firstLine) return fallback;
  if (/this operation was aborted|the operation was aborted|aborterror|timeout(?:error)?|timed?\s*out/i.test(firstLine)) {
    return timeoutMessage;
  }
  const scrubbed = firstLine
    .replace(/\bat\s+(?:async\s+)?\S+\s+\([^)]+\)|\bat\s+\S+:\d+:\d+/g, "")
    .replace(/https?:\/\/[^\s"'<>]+/gi, (url) => {
      try {
        return new URL(url).hostname;
      } catch {
        return "[upstream]";
      }
    })
    .replace(/wss?:\/\/[^\s"'<>]+/gi, "[ws-endpoint]")
    .replace(
      /(api[-_]?key|token|secret|auth(?:orization)?|password)["']?\s*[=:]\s*(?:(?:Bearer|Basic)\s+)?(?:"[^"]*"|'[^']*'|[^\s&;,]+)/gi,
      "$1=[redacted]"
    )
    .trim();
  if (!scrubbed) return fallback;
  return scrubbed.length > 220 ? scrubbed.slice(0, 217) + "..." : scrubbed;
}
