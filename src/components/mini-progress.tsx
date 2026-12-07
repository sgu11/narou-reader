interface Props {
  value: number;
  max?: number;
  color?: string;
  background?: string;
  className?: string;
}

export function MiniProgress({
  value,
  max = 100,
  color = 'var(--accent)',
  background = 'var(--border-strong)',
  className = '',
}: Props) {
  const pct = Math.max(0, Math.min(100, (value / max) * 100));
  return (
    <div className={`h-[3px] overflow-hidden rounded-full ${className}`} style={{ background }}>
      <div
        className="h-full rounded-full transition-[width] duration-300"
        style={{ width: `${pct}%`, background: color }}
      />
    </div>
  );
}
