import type { MouseEvent } from "react";
import type { ExperimentEntry } from "@/lib/registry";
import { EmptyFeed } from "./EmptyFeed";
import { RoomBackdrop } from "./RoomBackdrop";

export interface FeedIndexProps {
  items: readonly ExperimentEntry[];
  onSelect: (index: number) => void;
  active?: boolean;
  sectionRef?: (node: HTMLElement | null) => void;
}

function isPlainLeftClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0;
}

export function FeedIndex({ items, onSelect, active = true, sectionRef }: FeedIndexProps) {
  if (items.length === 0) {
    return (
      <section
        ref={sectionRef}
        data-index="0"
        className="relative flex h-full w-full shrink-0 snap-start snap-always flex-col items-center justify-center overflow-hidden px-6"
      >
        <RoomBackdrop active={active} cornerSide="left" />
        <div className="relative z-10">
          <EmptyFeed />
        </div>
      </section>
    );
  }

  return (
    <section
      ref={sectionRef}
      data-index="0"
      data-screen="index"
      className="relative flex h-full w-full shrink-0 snap-start snap-always flex-col items-center justify-center overflow-hidden px-6"
    >
      <RoomBackdrop active={active} cornerSide="left" />
      <nav
        aria-label="Experiments"
        className="relative z-10 w-full max-w-[260px] -translate-y-[6vh] text-left"
      >
        <ul className="flex flex-col gap-2">
          {items.map((experiment, index) => (
            <li key={experiment.slug}>
              <a
                href={`/e/${experiment.slug}`}
                onPointerEnter={() => experiment.preload()}
                onFocus={() => experiment.preload()}
                onClick={(event) => {
                  if (!isPlainLeftClick(event)) return;
                  event.preventDefault();
                  onSelect(index + 1);
                }}
                className="inline-block py-0.5 font-mono text-[13px] tracking-[0.04em] text-foreground/80 no-underline transition-colors hover:text-link-hover focus-visible:text-link-hover focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-fg"
              >
                {experiment.slug}
              </a>
            </li>
          ))}
        </ul>
      </nav>
    </section>
  );
}
