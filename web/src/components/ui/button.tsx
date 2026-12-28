import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md border font-medium transition-colors duration-150 select-none disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer shrink-0",
  {
    variants: {
      variant: {
        primary: "bg-brand border-brand text-brand-fg hover:bg-brand-hover hover:border-brand-hover font-semibold",
        secondary: "bg-surface-sub border-border text-text hover:bg-surface-elevated hover:border-text-muted/60",
        outline: "bg-surface border-border text-text hover:bg-surface-sub hover:border-text-muted/60",
        ghost: "bg-transparent border-transparent text-text-muted hover:bg-surface-sub hover:text-text",
        danger: "bg-danger-soft border-danger-border text-danger hover:bg-danger hover:border-danger hover:text-white",
      },
      size: {
        sm: "h-7.5 px-2.5 text-xs",
        md: "h-8.5 px-3 text-[13px]",
        icon: "h-7.5 w-7.5 p-0",
        "icon-md": "h-8.5 w-8.5 p-0",
      },
    },
    defaultVariants: {
      variant: "secondary",
      size: "md",
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  loading?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, loading = false, disabled, children, type = "button", ...props }, ref) => (
    <button
      ref={ref}
      type={type}
      className={cn(buttonVariants({ variant, size }), className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading && <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin shrink-0" aria-hidden="true" />}
      {children}
    </button>
  )
);
Button.displayName = "Button";
