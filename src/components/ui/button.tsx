import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/ui/cn';

const buttonVariants = cva(
  'inline-flex min-h-9 items-center justify-center gap-2 rounded-md border px-3 text-sm font-semibold transition-colors disabled:pointer-events-none disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-background',
  {
    variants: {
      variant: {
        solid: 'border-accent bg-accent text-accent-contrast hover:bg-accent-hover',
        soft: 'border-border bg-surface text-foreground hover:bg-surface-strong',
        ghost: 'border-transparent bg-transparent text-secondary hover:bg-surface',
        danger: 'border-error bg-error text-error-contrast hover:opacity-90',
      },
      size: {
        sm: 'min-h-8 px-2.5 text-xs',
        md: 'min-h-9 px-3 text-sm',
        lg: 'min-h-10 px-4 text-base',
      },
    },
    defaultVariants: {
      variant: 'soft',
      size: 'md',
    },
  }
);

export type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> &
  VariantProps<typeof buttonVariants>;

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, type = 'button', ...props }, ref) => (
    <button
      ref={ref}
      type={type}
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  )
);
Button.displayName = 'Button';
