/** The shortcut that jumps to a thread row, shown over the row while the jump modifier is held. */
export function JumpHintBadge(props: { label: string }) {
  return (
    <span
      aria-hidden
      data-jump-hint
      className="pointer-events-none absolute right-1.5 top-1/2 z-10 inline-flex h-5 -translate-y-1/2 items-center rounded-full border border-border/80 bg-background/95 px-1.5 font-mono text-3xs font-medium tracking-tight text-foreground shadow-sm"
    >
      {props.label}
    </span>
  );
}
