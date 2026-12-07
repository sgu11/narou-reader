import * as React from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/ui/cn";

export type IconButtonProps = Omit<
  React.ButtonHTMLAttributes<HTMLButtonElement>,
  "aria-label" | "aria-labelledby" | "title"
> & {
  icon: LucideIcon;
  label: string;
};

export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(
  ({ icon: Icon, label, className, type = "button", ...props }, ref) => (
    <button
      ref={ref}
      type={type}
      {...props}
      aria-label={label}
      title={label}
      className={cn(
        "inline-flex size-9 items-center justify-center rounded-md border border-border bg-surface text-secondary transition-colors hover:bg-surface-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
        className,
      )}
    >
      <Icon aria-hidden="true" size={18} strokeWidth={1.8} />
    </button>
  ),
);
IconButton.displayName = "IconButton";
