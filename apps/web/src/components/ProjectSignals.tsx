import type { ProjectOwnership, ProjectQueueSnapshot, ThreadId } from "@t3tools/contracts";
import { part, plural, useGT, useMessages } from "gt-react";
import { CircleAlertIcon, InfoIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { issueSummary, type OversightRow } from "../projectAttention";
import type { ControlSection } from "./ProjectControls";
import { Button } from "./ui/button";

export function SignalRow({
  children,
  action,
  onAction,
  quiet = false,
}: {
  children: ReactNode;
  action?: string | undefined;
  onAction?: (() => void) | undefined;
  quiet?: boolean;
}) {
  const Icon = quiet ? InfoIcon : CircleAlertIcon;
  return (
    <div className="flex min-h-8 items-center py-1 text-xs">
      <span className="flex w-6 shrink-0 justify-center">
        <Icon
          aria-hidden
          className={quiet ? "size-3.5 text-muted-foreground" : "size-3.5 text-warning-foreground"}
        />
      </span>
      <span className={quiet ? "min-w-0 flex-1 text-muted-foreground" : "min-w-0 flex-1"}>
        {children}
      </span>
      {action && onAction && (
        <Button type="button" size="xs" variant="ghost-muted" onClick={onAction}>
          {action}
        </Button>
      )}
    </div>
  );
}

const SHOWN = 4;

/** Only what a person can act on now. A healthy project renders nothing here. */
export function ProjectSignals({
  state,
  snapshot,
  live,
  unlisted,
  sections,
  onSection,
  open,
}: {
  state: ProjectOwnership;
  snapshot: ProjectQueueSnapshot | null | undefined;
  live: boolean;
  /** Threads that need attention but have no row in the list. */
  unlisted: readonly OversightRow[];
  sections: ReadonlySet<ControlSection>;
  onSection: (section: ControlSection) => void;
  open: (id: ThreadId) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [all, showAll] = useState(false);
  const limit = state.capacity?.limit ?? 4;
  const load = snapshot?.workload;
  const proposed = state.plans?.filter((p) => p.status === "proposed") ?? [];
  const outcomes = snapshot?.objectives?.filter((o) => o.canAccept && !o.accepted).length ?? 0;
  const unconfirmed = load?.unconfirmed ?? 0;
  const rejected = load?.rejected ?? 0;
  const to = (section: ControlSection) =>
    sections.has(section) ? () => onSection(section) : undefined;
  return (
    <>
      {!live && (
        <SignalRow quiet>
          {snapshot
            ? gt`Live status unavailable. Showing the last known activity.`
            : gt`Live status unavailable.`}
        </SignalRow>
      )}
      {state.coordinator && !state.coordinator.ready && (
        <SignalRow>{gt`The orchestrator is not ready to assign work.`}</SignalRow>
      )}
      {proposed.length > 0 && (
        <SignalRow action={gt`Review plans`} onAction={to("plans")}>
          {proposed.length === 1
            ? gt`Plan waiting for your approval: ${{ title: proposed[0]!.title }}`
            : gt`${{ count: proposed.length }} plans waiting for your approval`}
        </SignalRow>
      )}
      {outcomes > 0 && (
        <SignalRow action={gt`Review outcomes`} onAction={to("dependencies")}>
          {gt`${plural({ count: outcomes }, { one: part`${{ count: outcomes }} outcome to accept`, other: part`${{ count: outcomes }} outcomes to accept` })}`}
        </SignalRow>
      )}
      {unconfirmed > 0 && (
        <SignalRow action={gt`Check receipts`} onAction={to("plans")}>
          {gt`${plural({ count: unconfirmed }, { one: part`${{ count: unconfirmed }} assignment has no delivery receipt`, other: part`${{ count: unconfirmed }} assignments have no delivery receipt` })}`}
        </SignalRow>
      )}
      {rejected > 0 && (
        <SignalRow action={gt`Release slots`} onAction={to("plans")}>
          {gt`${plural({ count: rejected }, { one: part`${{ count: rejected }} rejected assignment is holding a slot`, other: part`${{ count: rejected }} rejected assignments are holding slots` })}`}
        </SignalRow>
      )}
      {limit === 0 ? (
        <SignalRow action={gt`Delegation`} onAction={to("delegation")}>
          {gt`New assignments are paused.`}
        </SignalRow>
      ) : (
        load &&
        load.busy + load.reserved >= limit && (
          <SignalRow quiet action={gt`Delegation`} onAction={to("delegation")}>
            {gt`${plural({ count: limit }, { one: "The only worker slot is in use.", other: part`All ${{ count: limit }} worker slots are in use.` })}`}
          </SignalRow>
        )
      )}
      {unlisted.slice(0, all ? undefined : SHOWN).map((row) => (
        <SignalRow key={row.id} action={gt`Open`} onAction={() => open(row.id)}>
          {row.title}
          <span className="text-muted-foreground"> {issueSummary(row.issues, messages)}</span>
        </SignalRow>
      ))}
      {!all && unlisted.length > SHOWN && (
        <Button type="button" size="xs" variant="ghost-muted" onClick={() => showAll(true)}>
          {gt`Show ${{ count: unlisted.length - SHOWN }} more`}
        </Button>
      )}
    </>
  );
}
