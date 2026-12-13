import { useGT, T } from "gt-react";
import type { HTMLAttributes } from "react";
import { cn } from "~/lib/utils";

/**
 * AppWordmark · the "AI Thing" product mark: a small rounded "AI" tile
 * followed by the product name. Tailwind only; sized by the parent's font
 * size so it fits both the sidebar chrome and the welcome wizard header.
 */
export function AppWordmark({
  compact,
  className,
  ...props
}: HTMLAttributes<HTMLSpanElement> & { compact?: boolean }) {
  const gt = useGT();
  if (compact)
    return (
      <span
        className={cn(
          "inline-grid place-items-center rounded-sm bg-primary text-3xs font-semibold text-primary-foreground",
          className,
        )}
        {...props}
      >
        AI
      </span>
    );
  return (
    <span
      role="img"
      aria-label={gt`AI Thing`}
      className={cn("inline-flex items-center gap-1.5 font-medium tracking-tight", className)}
      {...props}
    >
      <span
        aria-hidden
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-sm bg-primary text-2xs font-semibold leading-none text-primary-foreground"
      >
        AI
      </span>
      <span className="truncate">
        <T>AI Thing</T>
      </span>
    </span>
  );
}
