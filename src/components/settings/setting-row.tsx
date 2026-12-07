interface Props {
  label: string;
  hint?: string;
  children: React.ReactNode;
}

export function SettingRow({ label, hint, children }: Props) {
  return (
    <div className="@container border-b border-border py-5">
      <div className="grid min-w-0 items-start gap-3 @2xl:grid-cols-[11rem_minmax(0,1fr)] @2xl:gap-6">
        <div className="min-w-0">
          <div className="font-serif text-[15px] font-medium text-foreground">{label}</div>
          {hint ? (
            <div className="mt-1 text-[11.5px] leading-relaxed text-muted">{hint}</div>
          ) : null}
        </div>
        <div className="@container min-w-0">{children}</div>
      </div>
    </div>
  );
}
