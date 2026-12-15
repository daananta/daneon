export function CoinGeckoIcon({
  size = 16,
  className = "",
  title,
}: {
  size?: number;
  className?: string;
  title?: string;
}) {
  return (
    /* eslint-disable-next-line @next/next/no-img-element */
    <img
      src="/brand/coingecko-symbol.png"
      alt={title ?? ""}
      aria-hidden={title ? undefined : true}
      title={title}
      width={size}
      height={size}
      decoding="async"
      draggable={false}
      style={{ width: size, height: size }}
      className={`inline-block shrink-0 rounded-full object-cover ${className}`.trim()}
    />
  );
}
