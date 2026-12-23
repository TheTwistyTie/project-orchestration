import type {
  ProjectPlanRequest,
  ProjectOwnership,
  ProjectQueueSnapshot,
  ThreadId,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { CheckIcon, CircleDashedIcon } from "lucide-react";
import { useState } from "react";
import { issueSummary, issueUrgency } from "../projectAttention";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import {
  PaneDisclosure,
  PaneEmpty,
  PaneError,
  PaneFacts,
  PaneGroup,
  PaneStack,
  useRecordedTime,
} from "./ProjectPane";
import { ExpandableText } from "./settings/ExpandableText";
import { Button, InlineButton } from "./ui/button";
import { Input } from "./ui/input";

type Goal = NonNullable<ProjectQueueSnapshot["objectives"]>[number];
const tones = {
  attention: "font-medium text-warning-foreground",
  failed: "font-medium text-destructive",
  working: "font-medium text-info-foreground",
  done: "text-success-foreground",
  quiet: "text-muted-foreground",
} as const;

export function ProjectObjectives({
  state,
  snapshot,
  writable,
  open,
  onPlans,
}: {
  state: ProjectOwnership;
  snapshot: ProjectQueueSnapshot;
  writable: boolean;
  open: (id: ThreadId) => void;
  onPlans: (() => void) | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const recorded = useRecordedTime();
  const change = useAtomCommand(serverEnvironment.projectPlan, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState(false);
  const [resolving, resolve] = useState("");
  const [reason, setReason] = useState("");
  const decisions = new Map(state.objectives?.map((a) => [a.id, a]));
  const signals = new Map(snapshot.oversight?.map((t) => [t.id, t]));
  const rows = new Map(state.topics?.rows.map((r) => [r.id, r]));
  const plans = new Map(state.plans?.map((p) => [p.id, p]));
  const goals = snapshot.objectives ?? [];
  const reviews = state.failureReviews ?? [];
  const failures =
    snapshot.oversight?.flatMap(
      (s) => s.failures?.map((f) => ({ ...f, id: s.id, run: s.run })) ?? [],
    ) ?? [];
  const states: Record<string, string> = {
    running: gt`In progress`,
    queued: gt`Queued`,
    completed: gt`Completed`,
    failed: gt`Failed`,
    interrupted: gt`Interrupted`,
    cancelled: gt`Cancelled`,
    unavailable: gt`Unavailable`,
  };
  const thread = (id: ThreadId) => (
    <InlineButton
      disabled={!signals.has(id)}
      className="max-w-full wrap-anywhere [--inline-button-text-align:start] [--inline-button-white-space:normal]"
      onClick={() => open(id)}
    >
      {signals.get(id)?.title ?? id}
    </InlineButton>
  );
  async function decide(operation: ProjectPlanRequest["operation"]) {
    setBusy(true);
    fail(false);
    try {
      const result = await change({
        environmentId: state.registry,
        input: {
          registry: state.registry,
          projectId: state.owner,
          logicalId: state.logicalId,
          revision: state.revision,
          operation,
        },
      });
      fail(result._tag === "Failure");
      if (result._tag === "Success") {
        setReason("");
        resolve("");
      }
    } catch {
      fail(true);
    } finally {
      setBusy(false);
    }
  }
  /** `rank` puts what a person can act on first. */
  function progress(goal: Goal): { label: string; tone: keyof typeof tones; rank: number } {
    const signal = signals.get(goal.id);
    const issues = signal?.issues ?? [];
    if (goal.accepted) return { label: gt`Accepted`, tone: "done", rank: 5 };
    if (goal.blockers.length) return { label: gt`Blocked`, tone: "quiet", rank: 2 };
    if (goal.canAccept) return { label: gt`Ready to review`, tone: "attention", rank: 0 };
    if (goal.ready) return { label: gt`Ready to start`, tone: "quiet", rank: 3 };
    if (signal?.childBlocked) return { label: gt`Review child work`, tone: "attention", rank: 1 };
    if (issues.length && issueUrgency(issues) < 3)
      return {
        label: gt`Needs attention`,
        tone: issueUrgency(issues) === 1 ? "failed" : "attention",
        rank: 1,
      };
    if (issues.includes("In progress")) return { label: gt`In progress`, tone: "working", rank: 4 };
    if (issues.includes("Queued")) return { label: gt`Queued`, tone: "quiet", rank: 4 };
    const status = signal?.status;
    return { label: status ? (states[status] ?? status) : gt`Unavailable`, tone: "quiet", rank: 4 };
  }
  function renderGoal(goal: Goal) {
    const signal = signals.get(goal.id);
    const run = signal?.run;
    const reopen = decisions.get(goal.id)?.accepted && !goal.canAccept;
    const { label, tone } = progress(goal);
    const objective = plans.get(goal.id)?.objective;
    const prerequisites = rows.get(goal.id)?.dependsOn ?? [];
    // The list of prerequisites below already says this one.
    const note = issueSummary(
      signal?.issues.filter((i) => i !== "Blocked by prerequisite") ?? [],
      messages,
    );
    return (
      <li key={goal.id} className="grid gap-1.5 py-3">
        <div className="flex items-baseline justify-between gap-4 text-sm leading-5">
          <h4 className="min-w-0">{thread(goal.id)}</h4>
          <span className={`shrink-0 text-xs ${tones[tone]}`}>{label}</span>
        </div>
        {note && <p className="text-xs leading-normal text-warning-foreground">{note}</p>}
        {objective && (
          <ExpandableText
            text={objective}
            collapsedClassName="line-clamp-2"
            expandLabel={gt`Show full goal`}
            className="text-xs leading-normal text-muted-foreground"
          />
        )}
        {prerequisites.length > 0 && (
          <ul aria-label={gt`Prerequisites`} className="grid gap-1 text-xs leading-normal">
            {prerequisites.map((id) => {
              const blocking = goal.blockers.includes(id);
              const blocker = signals.get(id);
              const Icon = blocking ? CircleDashedIcon : CheckIcon;
              return (
                <li key={id} className="flex items-start gap-1.5">
                  <Icon
                    aria-hidden
                    className={
                      blocking
                        ? "mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                        : "mt-0.5 size-3.5 shrink-0 text-success"
                    }
                  />
                  <span className="min-w-0">
                    {thread(id)}{" "}
                    <span className="text-muted-foreground">
                      {blocking
                        ? issueSummary(blocker?.issues ?? [], messages) ||
                          (blocker?.issues.length
                            ? gt`In progress`
                            : blocker?.status
                              ? (states[blocker.status] ?? blocker.status)
                              : gt`Unavailable or not started`)
                        : gt`Accepted`}
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        {writable && state.coordinator?.ready && run && (goal.canAccept || reopen) && (
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => void decide({ id: goal.id, run, type: reopen ? "reopen" : "accept" })}
            >
              {reopen ? <T>Reopen goal</T> : <T>Accept this run</T>}
            </Button>
            {!reopen && (
              <Button size="xs" variant="ghost-muted" onClick={() => open(goal.id)}>
                <T>Open thread</T>
              </Button>
            )}
          </div>
        )}
      </li>
    );
  }
  if (!goals.length && !failures.length && !reviews.length)
    return (
      <PaneEmpty
        title={gt`No goals yet`}
        description={gt`Topics become goals here, with what is blocking each one and when its result is ready to accept. Start with a plan.`}
      >
        {onPlans && (
          <Button size="sm" variant="outline" onClick={onPlans}>
            <T>Open plans</T>
          </Button>
        )}
      </PaneEmpty>
    );
  const accepted = goals.filter((goal) => goal.accepted);
  const unfinished = goals
    .filter((goal) => !goal.accepted)
    .toSorted((a, b) => progress(a).rank - progress(b).rank);
  return (
    <PaneStack>
      {error && (
        <PaneError>
          <T>Not saved. Check the current state below, then try again.</T>
        </PaneError>
      )}
      {failures.length > 0 && (
        <PaneGroup
          label={gt`Failed runs`}
          detail={failures.length}
          description={gt`Resolving a failure clears that blocker only. It does not accept the goal.`}
        >
          {failures.map((f) => {
            const key = JSON.stringify(f);
            const run = f.run;
            return (
              <div key={key} className="grid gap-1.5 py-3">
                <div className="flex items-baseline justify-between gap-4 text-sm leading-5">
                  <h4 className="min-w-0">{thread(f.id)}</h4>
                  <span className={`shrink-0 text-xs ${tones.failed}`}>{states[f.outcome]}</span>
                </div>
                <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                  <PaneDisclosure label={f.source === "thread" ? gt`Main run` : gt`Subagent run`}>
                    <PaneFacts
                      facts={[
                        [gt`Run`, run ?? gt`Not recorded`],
                        [gt`Source`, f.source],
                      ]}
                    />
                  </PaneDisclosure>
                  {writable && run && resolving !== key && (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy}
                      onClick={() => {
                        resolve(key);
                        setReason("");
                      }}
                    >
                      <T>Resolve…</T>
                    </Button>
                  )}
                </div>
                {writable && run && resolving === key && (
                  <form
                    className="grid gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!busy && reason.trim())
                        void decide({ ...f, type: "resolveFailure", run, reason: reason.trim() });
                    }}
                  >
                    <Input
                      size="compact"
                      autoFocus
                      aria-label={gt`Reason for resolving failure`}
                      placeholder={gt`Why can work continue?`}
                      value={reason}
                      maxLength={400}
                      onChange={(e) => setReason(e.target.value)}
                    />
                    <div className="flex gap-1.5">
                      <Button
                        type="submit"
                        size="xs"
                        variant="outline"
                        disabled={busy || !reason.trim()}
                      >
                        <T>Resolve failure</T>
                      </Button>
                      <Button
                        size="xs"
                        variant="ghost-muted"
                        disabled={busy}
                        onClick={() => resolve("")}
                      >
                        <T>Cancel</T>
                      </Button>
                    </div>
                  </form>
                )}
              </div>
            );
          })}
        </PaneGroup>
      )}
      {goals.length > 0 && (
        <PaneGroup
          label={gt`Goals`}
          detail={gt`${{ accepted: accepted.length }} of ${{ total: goals.length }} accepted`}
          description={
            goals.some((goal) => goal.canAccept)
              ? gt`Accepting covers the latest run only. A new run needs another review.`
              : undefined
          }
        >
          {unfinished.length > 0 && (
            <ul className="divide-y divide-border/60">{unfinished.map(renderGoal)}</ul>
          )}
          {accepted.length > 0 && (
            <PaneDisclosure
              open={unfinished.length === 0 || undefined}
              className="py-1"
              label={gt`${{ count: accepted.length }} accepted`}
            >
              <ul className="divide-y divide-border/60 text-foreground">
                {accepted.map(renderGoal)}
              </ul>
            </PaneDisclosure>
          )}
        </PaneGroup>
      )}
      {reviews.length > 0 && (
        <PaneDisclosure label={gt`Resolved failures (${{ count: reviews.length }})`}>
          <ul className="divide-y divide-border/60">
            {reviews.toReversed().map((r) => (
              <li key={r.revision} className="grid gap-1 py-2">
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-foreground">
                  <span className="min-w-0">
                    {thread(r.id)}{" "}
                    <span className="text-muted-foreground">{states[r.outcome]}</span>
                  </span>
                  {r.withdrawn ? (
                    <span className="text-muted-foreground">
                      <T>Withdrawn</T>
                    </span>
                  ) : (
                    writable &&
                    !reviews.some(
                      (x) =>
                        x.revision > r.revision &&
                        x.id === r.id &&
                        x.source === r.source &&
                        x.run === r.run &&
                        x.outcome === r.outcome,
                    ) && (
                      <Button
                        size="xs"
                        variant="ghost-muted"
                        disabled={busy}
                        onClick={() =>
                          void decide({ type: "withdrawReview", revision: r.revision })
                        }
                      >
                        <T>Withdraw review</T>
                      </Button>
                    )
                  )}
                </div>
                <p className="text-foreground">{r.reason}</p>
                <PaneFacts
                  facts={[
                    [gt`Reviewed`, recorded(r.at)],
                    [gt`By`, r.actor],
                    [gt`Run`, r.run],
                    [gt`Source`, r.source],
                  ]}
                />
              </li>
            ))}
          </ul>
        </PaneDisclosure>
      )}
    </PaneStack>
  );
}
