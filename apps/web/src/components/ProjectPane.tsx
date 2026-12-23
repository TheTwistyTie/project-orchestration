import { ChevronRightIcon, CircleAlertIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { useClientSettings } from "../hooks/useSettings";
import { cn } from "../lib/utils";
import { formatDateTimeTimestamp } from "../timestampFormat";
import { Alert, AlertDescription } from "./ui/alert";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "./ui/empty";

/** A recorded time in the reader's clock setting, or the raw value when it is not a date. */
export function useRecordedTime() {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return (at: string) => formatDateTimeTimestamp(at, timestampFormat) || at;
}

export function PaneStack({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("flex max-w-2xl flex-col gap-6 pt-1 pb-4", className)} {...props} />;
}

/** A labelled list of rows. The label is quieter than the rows it introduces. */
export function PaneGroup({
  label,
  detail,
  description,
  children,
}: {
  label: ReactNode;
  detail?: ReactNode;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section>
      <div className="flex min-h-7 items-center justify-between gap-3 text-xs text-muted-foreground">
        <h3 className="font-medium">{label}</h3>
        {detail && <span className="shrink-0 tabular-nums">{detail}</span>}
      </div>
      {description && (
        <p className="pb-2 text-xs leading-normal text-pretty text-muted-foreground">
          {description}
        </p>
      )}
      <div className="divide-y divide-border/60 border-t border-border/60">{children}</div>
    </section>
  );
}

/** One setting or action. The control drops below the text when the pane is narrow. */
export function PaneRow({
  title,
  description,
  control,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  control?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 grow basis-52">
          <h4 className="text-sm leading-5 font-medium wrap-anywhere">{title}</h4>
          {description && (
            <div className="text-xs leading-normal text-pretty text-muted-foreground wrap-anywhere">
              {description}
            </div>
          )}
        </div>
        {control && (
          <div className="flex max-w-full min-w-0 flex-wrap items-center gap-1.5">{control}</div>
        )}
      </div>
      {children}
    </div>
  );
}

export function PaneDisclosure({
  label,
  children,
  className,
  ...props
}: Omit<ComponentProps<"details">, "children"> & { label: ReactNode; children: ReactNode }) {
  return (
    <details className={cn("text-xs text-muted-foreground", className)} {...props}>
      <summary className="flex min-h-7 w-fit max-w-full cursor-pointer list-none items-center gap-1 rounded-md pr-1.5 font-medium outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
        <ChevronRightIcon
          aria-hidden
          className="size-3.5 shrink-0 transition-transform motion-reduce:transition-none [[open]>summary>&]:rotate-90"
        />
        <span className="min-w-0 wrap-anywhere">{label}</span>
      </summary>
      <div className="pb-1 pl-4.5 leading-normal wrap-anywhere">{children}</div>
    </details>
  );
}

/** Identifiers and provenance: needed to audit an entry, not to read it. */
export function PaneFacts({ facts }: { facts: readonly (readonly [string, ReactNode])[] }) {
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs leading-normal">
      {facts.map(([label, value]) =>
        value ? (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="text-foreground/85 wrap-anywhere">{value}</dd>
          </div>
        ) : null,
      )}
    </dl>
  );
}

export function PaneError({ children }: { children: ReactNode }) {
  return (
    <Alert variant="error" size="compact">
      <CircleAlertIcon />
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

export function PaneEmpty({
  title,
  description,
  children,
}: {
  title: ReactNode;
  description: ReactNode;
  children?: ReactNode;
}) {
  return (
    <Empty size="compact">
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      {children && <EmptyContent>{children}</EmptyContent>}
    </Empty>
  );
}
