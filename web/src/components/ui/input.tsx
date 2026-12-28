import * as React from "react";
import { cn } from "@/lib/utils";

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, type = "text", ...props }, ref) => (
    <input
      ref={ref}
      type={type}
      className={cn(
        "flex h-9 w-full rounded-md border border-border bg-surface px-3 py-1.5 text-[13px] text-text transition-colors",
        "hover:border-text-muted/60 focus-visible:border-brand disabled:cursor-not-allowed disabled:opacity-50",
        className
      )}
      {...props}
    />
  )
);
Input.displayName = "Input";

export const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.TextareaHTMLAttributes<HTMLTextAreaElement>
>(({ className, ...props }, ref) => (
  <textarea
    ref={ref}
    className={cn(
      "flex min-h-[96px] w-full resize-y rounded-md border border-border bg-surface px-3 py-2 font-mono text-[12.5px] text-text transition-colors",
      "hover:border-text-muted/60 focus-visible:border-brand disabled:cursor-not-allowed disabled:opacity-50",
      className
    )}
    {...props}
  />
));
Textarea.displayName = "Textarea";

export function FieldLabel({
  htmlFor,
  children,
  hint,
  className,
}: {
  htmlFor?: string;
  children: React.ReactNode;
  hint?: string;
  className?: string;
}) {
  return (
    <label htmlFor={htmlFor} className={cn("flex flex-col gap-1 text-[12.5px] font-medium text-text", className)}>
      <span className="flex items-baseline justify-between gap-2">
        <span>{children}</span>
        {hint && <span className="text-[11.5px] font-normal text-text-muted">{hint}</span>}
      </span>
    </label>
  );
}
