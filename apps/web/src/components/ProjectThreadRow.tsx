import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { useMessages } from "gt-react";
import { FolderIcon, PinIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useNowMinute } from "../hooks/useNowMinute";
import { cn } from "../lib/utils";
import { formatElapsedDurationLabel, formatRelativeTimeLabel } from "../timestampFormat";

export type ThreadRowStatus = {
  label: string;
  tone: "attention" | "failed" | "working" | "quiet";
  since?: string | null | undefined;
};
type TopicPriority = { level: 2 | 3 | 4 | 5; name: string; label: string };
const priorityTone = {
  2: "text-orange-700 dark:text-orange-300",
  3: "text-violet-700 dark:text-violet-300",
  4: "text-sky-700 dark:text-sky-300",
  5: "text-muted-foreground",
};
function PriorityMark({ level, name, label }: TopicPriority) {
  return (
    <SharedTooltipTrigger
      label={label}
      render={<span className="order-first inline-flex shrink-0" />}
    >
      <span
        role="img"
        aria-label={label}
        className={cn(
          "inline-flex items-center gap-1.5 rounded bg-current/8 px-1.5 py-0.5 text-2xs leading-4 font-medium tabular-nums",
          priorityTone[level],
        )}
      >
        <span className="flex h-3 items-end gap-px" aria-hidden>
          {[5, 4, 3, 2].map((rank, i) => (
            <span
              key={rank}
              className={cn("w-0.5 rounded-xs bg-current", rank < level && "opacity-20")}
              style={{ height: 3 * (i + 1) }}
            />
          ))}
        </span>
        {name}
      </span>
    </SharedTooltipTrigger>
  );
}

/** What the organized tree adds to a plain thread row. */
export type ThreadRowSlots = {
  priority?: TopicPriority | undefined;
  group?: { count: number; label: string } | undefined;
  leading?: ReactNode;
  actions?: ReactNode;
  links?: ReactNode;
  meta?: readonly string[];
};

const toneClassName = {
  attention: "font-medium text-warning-foreground",
  failed: "font-medium text-destructive",
  working: "font-medium text-info-foreground",
  quiet: "text-muted-foreground",
} as const;

export function ProjectThreadRow({
  title,
  pinned = false,
  group,
  priority,
  selected,
  status,
  finishedAt,
  note,
  urgent,
  meta,
  onOpen,
  leading,
  actions,
  links,
}: {
  title: string;
  pinned?: boolean;
  selected: boolean;
  /** Null when the thread is at rest: the row then shows only when it last did something. */
  status: ThreadRowStatus | null;
  finishedAt: string;
  note: string;
  /** The note asks for a person or reports a failure. */
  urgent: boolean;
  meta: readonly string[];
  onOpen: () => void;
  priority?: TopicPriority | undefined;
  group?: { count: number; label: string } | undefined;
  leading?: ReactNode;
  actions: ReactNode;
  links?: ReactNode;
}) {
  const messages = useMessages();
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const detail = meta.filter(Boolean).join(" · ");
  return (
    <div
      data-selected={selected}
      data-pinned={pinned}
      data-topic-group={group ? true : undefined}
      className="project-thread-row group/row relative rounded-md"
    >
      <div className="flex items-start rounded-md bg-inherit">
        <span className="flex h-9 w-6 shrink-0 items-center justify-center">
          {pinned ? <PinIcon aria-hidden className="size-3.5 text-muted-foreground" /> : leading}
        </span>
        <button
          type="button"
          data-dashboard-navigate
          aria-pressed={selected}
          className="min-w-0 flex-1 rounded-md py-2 pr-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          onClick={onOpen}
        >
          <span className="flex items-baseline gap-3">
            <span className="flex min-w-0 flex-1 items-center gap-2 text-sm leading-5">
              {group && <FolderIcon aria-hidden className="size-4 shrink-0 text-info-foreground" />}
              <span className={cn("truncate", group && "font-semibold")}>{title}</span>
              {priority && <PriorityMark {...priority} />}
              {group && group.count > 0 && (
                <span className="rounded bg-muted px-1.5 text-xs tabular-nums text-muted-foreground">
                  <span aria-hidden>{group.count}</span>
                  <span className="sr-only">{group.label}</span>
                </span>
              )}
            </span>
            <span
              className={cn(
                "shrink-0 text-xs tabular-nums pointer-fine:group-hover/row:opacity-0 pointer-fine:group-has-focus-visible/row:opacity-0",
                toneClassName[status?.tone ?? "quiet"],
              )}
            >
              {status
                ? status.label +
                  (status.since
                    ? " " + formatElapsedDurationLabel(status.since, now, messages)
                    : "")
                : formatRelativeTimeLabel(finishedAt, now, messages)}
            </span>
          </span>
          {note && (
            <span
              className={cn(
                "block text-xs leading-4.5",
                urgent ? "text-warning-foreground" : "text-muted-foreground",
              )}
            >
              {note}
            </span>
          )}
          {detail && (
            <span className="block truncate text-xs leading-4.5 text-muted-foreground">
              {detail}
            </span>
          )}
        </button>
        {/* Row actions take the status's place on hover, so they cost no width at rest. */}
        <div className="flex h-9 shrink-0 items-center gap-0.5 rounded-md bg-inherit pr-1 pointer-fine:absolute pointer-fine:top-0 pointer-fine:right-0 pointer-fine:opacity-0 pointer-fine:group-hover/row:opacity-100 pointer-fine:group-has-focus-visible/row:opacity-100 has-[[role=alert]]:h-auto pointer-fine:has-[[role=alert]]:static pointer-fine:has-[[role=alert]]:opacity-100">
          {actions}
        </div>
      </div>
      {links}
    </div>
  );
}
