/** Positive deltas mean a better rank. Null covers new entries and unchanged ranks. */
interface Props {
  delta: number | null;
}

export function formatRankDelta(delta: number | null): {
  glyph: string;
  className: string;
} {
  if (delta == null) return { glyph: "─", className: "text-muted" };
  if (delta > 0) return { glyph: `▲ ${delta}`, className: "text-accent" };
  return { glyph: `▼ ${Math.abs(delta)}`, className: "text-muted" };
}

export function RankDelta({ delta }: Props) {
  const { glyph, className } = formatRankDelta(delta);
  return (
    <span
      className={`font-mono text-[9px] leading-none tracking-wider ${className}`}
      aria-label={
        delta == null
          ? "no change"
          : delta > 0
            ? `up ${delta}`
            : `down ${Math.abs(delta)}`
      }
    >
      {glyph}
    </span>
  );
}
