import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11.5px] font-medium leading-tight whitespace-nowrap shrink-0",
  {
    variants: {
      variant: {
        neutral: "bg-surface-sub border-border text-text-muted",
        ok: "bg-ok-soft border-ok-border text-ok",
        warn: "bg-warn-soft border-warn-border text-warn",
        danger: "bg-danger-soft border-danger-border text-danger",
        info: "bg-info-soft border-info-border text-info",
        chip: "rounded bg-surface-sub border-border-subtle text-text-muted px-1.5 py-0.5 text-[11px]",
      },
    },
    defaultVariants: {
      variant: "neutral",
    },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}
