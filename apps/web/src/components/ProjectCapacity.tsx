import { effectiveWorkerLimit } from "@t3tools/shared/projectCoordinator";
import type { ProjectOwnership, ProjectQueueSnapshot } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useId, useState } from "react";
import { cn } from "../lib/utils";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import {
  PaneDisclosure,
  PaneError,
  PaneFacts,
  PaneRow,
  PaneStack,
  useRecordedTime,
} from "./ProjectPane";
import { InlineButton } from "./ui/button";
import { Radio, RadioGroup } from "./ui/radio-group";
import { Toggle, ToggleGroup } from "./ui/toggle-group";

type Policy = NonNullable<ProjectOwnership["capacity"]>;
const roles = ["manual", "off", "coordinator", "topics"] as const;
const limits = [0, 1, 2, 4, 8] as const;
const budgets = [6000, 12000, 24000] as const;

/** One mark per worker slot, so a full or overcommitted limit is visible before it is read. */
function Slots({ busy, reserved, limit }: { busy: number; reserved: number; limit: number }) {
  const total = Math.min(32, Math.max(limit, busy + reserved));
  return (
    <div aria-hidden className="flex max-w-sm gap-1">
      {Array.from({ length: total }, (_, i) => (
        <span
          key={i}
          className={cn(
            "h-1.5 min-w-1 flex-1 rounded-full",
            limit > 0 && i >= limit
              ? "bg-warning"
              : i < busy
                ? "bg-primary"
                : i < busy + reserved
                  ? "bg-primary/45"
                  : "bg-foreground/12",
          )}
        />
      ))}
    </div>
  );
}

export function ProjectCapacity({
  state,
  writable,
  load,
  metrics,
  integrations,
  onAccess,
}: {
  state: ProjectOwnership;
  writable: boolean;
  metrics?: ProjectQueueSnapshot["metrics"];
  load: ProjectQueueSnapshot["workload"];
  integrations: ProjectQueueSnapshot["integrations"];
  /** Opens the permission limits for agents that already exist. */
  onAccess?: (() => void) | undefined;
}) {
  const gt = useGT();
  const recorded = useRecordedTime();
  const modeLabel = useId();
  const change = useAtomCommand(serverEnvironment.projectPlan, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const limit = effectiveWorkerLimit(state);
  const { agents = "off", manual = false } = state.capacity ?? {};
  const locked = !writable || busy;
  async function update(next: Pick<Policy, "agents" | "limit" | "contextBudget" | "manual">) {
    setBusy(true);
    setError(false);
    try {
      const result = await change({
        environmentId: state.registry,
        input: {
          projectId: state.owner,
          registry: state.registry,
          logicalId: state.logicalId,
          revision: state.revision,
          operation: { type: "capacity", ...next },
        },
      });
      setError(result._tag === "Failure");
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  const modes = {
    manual: {
      label: gt`Manual`,
      description: gt`Waits for your direction before suggesting work.`,
    },
    off: {
      label: gt`Assisted`,
      description: gt`Suggests work. Delegation is off.`,
    },
    coordinator: {
      label: gt`Supervised orchestration`,
      description: gt`Only the orchestrator can delegate within the project’s permission limit.`,
    },
    topics: {
      label: gt`Autonomous orchestration`,
      description: gt`The orchestrator and topic organizers can delegate within the project’s permission limit.`,
    },
  };
  const free = load ? Math.max(0, limit - load.busy - load.reserved) : 0;
  const usage = load
    ? [
        load.busy > 0 && gt`${{ count: load.busy }} busy`,
        load.reserved > 0 && gt`${{ count: load.reserved }} reserved`,
        load.unconfirmed > 0 && gt`${{ count: load.unconfirmed }} unconfirmed`,
        !!load.rejected && gt`${{ count: load.rejected }} rejected`,
        load.native > 0 && gt`${{ count: load.native }} provider subagents, last reported`,
        load.remote > 0 && gt`${{ count: load.remote }} remote, unverified`,
      ].filter(Boolean)
    : [];
  return (
    <PaneStack>
      {metrics && (
        <details className="text-xs">
          <summary className="cursor-pointer font-medium">
            <T>Development performance</T> · {metrics.runs} <T>runs</T>
          </summary>
          <dl className="mt-2 grid grid-cols-2 gap-2">
            {[
              [gt`Agent hours`, (metrics.agentMinutes / 60).toFixed(1)],
              [gt`Delegated tasks`, metrics.workers],
              [gt`Remote assignments`, metrics.remote],
              [gt`Independent reviews`, metrics.reviews],
              [gt`Context compactions`, metrics.compactions],
            ].map(([label, value]) => (
              <div key={label}>
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="text-sm font-medium tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-2 text-muted-foreground">
            <T>Agent time includes overlapping runs on this host. Updated every minute.</T>
          </p>
        </details>
      )}
      <div className="grid gap-2">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4">
          <p className="text-sm font-medium">
            {!load
              ? gt`Workload not verified`
              : limit === 0
                ? gt`New assignments are paused`
                : free === 0
                  ? gt`No free slots`
                  : gt`${{ free }} of ${{ limit }} slots free`}
          </p>
          <p className="text-xs text-muted-foreground tabular-nums">
            {!load
              ? gt`Waiting for the project host to report.`
              : usage.length > 0
                ? usage.join(", ")
                : gt`No workers running`}
          </p>
        </div>
        {load && <Slots busy={load.busy} reserved={load.reserved} limit={limit} />}
        {!!load?.native && (
          <p className="text-xs leading-normal text-muted-foreground">
            <T>Provider subagents can overlap these counts. This limit cannot hold them back.</T>
          </p>
        )}
      </div>
      {error && (
        <PaneError>
          <T>Not saved. Check the current settings, then try again.</T>
        </PaneError>
      )}
      <section className="grid gap-2">
        <h3 id={modeLabel} className="text-sm font-medium">
          <T>Orchestration mode</T>
        </h3>
        <RadioGroup
          aria-labelledby={modeLabel}
          disabled={locked}
          value={manual ? "manual" : agents}
          onValueChange={(value) => {
            const role = roles.find((r) => r === value);
            if (role)
              void update({
                agents: role === "manual" ? "off" : role,
                manual: role === "manual",
                limit: state.capacity?.limit ?? 4,
              });
          }}
        >
          {roles.map((role) => (
            <label key={role} className="flex cursor-pointer items-start gap-2.5">
              <span className="flex h-5 items-center">
                <Radio value={role} aria-label={modes[role].label} />
              </span>
              <span className="min-w-0">
                <span className="block text-sm leading-5">{modes[role].label}</span>
                <span className="block text-xs leading-normal text-pretty text-muted-foreground">
                  {modes[role].description}
                </span>
              </span>
            </label>
          ))}
        </RadioGroup>
      </section>
      <div className="divide-y divide-border/60 border-y border-border/60">
        <PaneRow
          title={gt`Worker limit`}
          description={gt`Applies to new assignments. Pausing leaves running work and direct messages alone.`}
          control={
            <ToggleGroup
              aria-label={gt`Worker limit for new assignments`}
              disabled={locked}
              value={[String(state.capacity?.limit ?? 4)]}
              onValueChange={(next) => {
                const n = limits.find((value) => String(value) === next[0]);
                if (n !== undefined) void update({ agents, limit: n });
              }}
            >
              {limits.map((n) => (
                <Toggle key={n} value={String(n)}>
                  {n || gt({ context: "verb, stop new assignments" })`Pause`}
                </Toggle>
              ))}
            </ToggleGroup>
          }
        />
      </div>
      {onAccess && (
        <p className="-mt-3 text-xs leading-normal text-muted-foreground">
          <T>These settings do not change what existing agents may do.</T>{" "}
          <InlineButton onClick={onAccess}>
            <T>Limit agent access</T>
          </InlineButton>
        </p>
      )}
      <div>
        <PaneDisclosure label={gt`Advanced`}>
          <div className="text-foreground">
            <PaneRow
              title={gt`Snapshot size`}
              description={gt`Project data sent with an assignment, in characters. Instructions are not counted.`}
              control={
                <ToggleGroup
                  aria-label={gt`Snapshot size`}
                  disabled={locked}
                  value={[String(state.capacity?.contextBudget ?? 12000)]}
                  onValueChange={(next) => {
                    const contextBudget = budgets.find((value) => String(value) === next[0]);
                    if (contextBudget)
                      void update({ limit: state.capacity?.limit ?? 4, agents, contextBudget });
                  }}
                >
                  {budgets.map((n) => (
                    <Toggle key={n} value={String(n)}>
                      {n.toLocaleString()}
                    </Toggle>
                  ))}
                </ToggleGroup>
              }
            />
          </div>
          {state.capacity && (
            <PaneFacts
              facts={[
                [gt`Settings changed`, recorded(state.capacity.at)],
                [gt`By`, state.capacity.actor],
                [gt`Session`, state.capacity.device],
              ]}
            />
          )}
        </PaneDisclosure>
        {!!state.history?.length && (
          <PaneDisclosure label={gt`Recent activity on this host`}>
            <ul className="divide-y divide-border/60">
              {state.history.toReversed().map((row) => (
                <li key={row.revision} className="py-1.5">
                  <span className="text-foreground">
                    {row.action} {row.subject}
                  </span>
                  <span className="block">
                    {[recorded(row.at), row.actor, row.device].join(", ")}
                  </span>
                </li>
              ))}
            </ul>
          </PaneDisclosure>
        )}
        {!!integrations?.length && (
          <PaneDisclosure label={gt`Recent integration approvals`}>
            <p>
              <T>
                Observed means the destination later matched the approved commit. Inspect pending or
                unconfirmed outcomes before retrying.
              </T>
            </p>
            <ul className="divide-y divide-border/60">
              {integrations.map((i) => (
                <li key={i.id} className="py-1.5">
                  <span className="text-foreground">
                    {i.target}, {i.outcome}
                  </span>
                  <code className="block">
                    {i.head} → {i.incoming}
                  </code>
                  <span className="block">{[`${i.at} UTC`, i.actor, i.device].join(", ")}</span>
                </li>
              ))}
            </ul>
          </PaneDisclosure>
        )}
      </div>
    </PaneStack>
  );
}
