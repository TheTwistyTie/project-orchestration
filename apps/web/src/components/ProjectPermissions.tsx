import * as SecureRandom from "effect/crypto/SecureRandom";
import {
  isRuntimeModeAbove,
  type ProjectPermissionRows,
  type ProjectOwnership,
  type ThreadId,
  type RuntimeMode,
} from "@t3tools/contracts";
import { permissionTree, restrictionPlan } from "@t3tools/shared/permissionTree";
import { useState, useRef } from "react";
import { T, useGT, useMessages } from "gt-react";
import { ArrowRightIcon } from "lucide-react";
import { cn } from "../lib/utils";
import { serverEnvironment } from "../state/server";
import { threadEnvironment } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { resolveRuntimeModeOption } from "./chat/runtimeModeConfig";
import { PaneError, PaneFacts, PaneDisclosure, PaneRow } from "./ProjectPane";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";
import { Toggle, ToggleGroup } from "./ui/toggle-group";

const ceilings = ["approval-required", "auto-accept-edits", "auto"] as const;
type Outcome = {
  id: ThreadId;
  title: string;
  status: string;
  confirmed: boolean;
  steps: readonly string[];
};
type Report = {
  problem?: string;
  /** The saved batch these outcomes belong to, when an earlier one never finished. */
  batch?: string;
  outcomes?: readonly Outcome[];
};

/** Lowers several agents at once. One agent, or more access, is the composer's permission picker. */
export function ProjectPermissions({
  state,
  primary,
  host,
}: {
  state: ProjectOwnership;
  primary: ThreadId;
  host: string;
}) {
  const gt = useGT();
  const messages = useMessages();
  const read = useAtomCommand(serverEnvironment.projectPermissions, { reportFailure: false });
  const mode = useOrchestrationCommand(threadEnvironment.setRuntimeMode, { reportFailure: false });
  const pauseQueue = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [snapshot, setSnapshot] = useState<ProjectPermissionRows>([]);
  const [root, choose] = useState(primary);
  const [selection, select] = useState(new Set<ThreadId>());
  const [ceiling, setCeiling] = useState<RuntimeMode>("approval-required");
  const [pause, hold] = useState(false);
  const [report, show] = useState<readonly Report[]>([]);
  const [confirm, review] = useState(false);
  const tree = permissionTree(snapshot, root);
  const plan = restrictionPlan(snapshot, root, selection, ceiling, pause);
  const environmentId = state.registry;
  const safety = useAtomCommand(serverEnvironment.projectSafety, { reportFailure: false });
  const scope = {
    registry: environmentId,
    logicalId: state.logicalId,
    projectId: state.owner,
    revision: state.revision,
  };
  const preview = () =>
    read({
      environmentId,
      input: {
        registry: environmentId,
        logicalId: state.logicalId,
        projectId: state.owner,
        revision: state.revision,
      },
    });
  async function refresh() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    review(false);
    show([]);
    try {
      const result = await preview();
      if (result._tag === "Failure") {
        setSnapshot([]);
        show([{ problem: gt`Could not verify permissions. Refresh the owner workspace.` }]);
        return;
      }
      const receipt = await safety({
        environmentId,
        input: { ...scope, operation: { type: "recent" } },
      });
      if (receipt._tag === "Failure") {
        setSnapshot([]);
        show([{ problem: gt`Recovery unavailable. Check the host version and access.` }]);
        return;
      }
      const unfinished = (receipt.value.open ?? []).map(({ id, batch: prior }): Report => {
        const current = new Map(permissionTree(result.value, prior.root).map((r) => [r.id, r]));
        const targeted = new Set(prior.targets.map((t) => t.id));
        const titles = new Map(result.value.map((r) => [r.id, r.title]));
        return {
          batch: id,
          outcomes: [
            ...prior.targets.map((t): Outcome => {
              const r = current.get(t.id);
              const unavailable = !r || r.managed;
              const above = !!r && isRuntimeModeAbove(r.mode, prior.ceiling);
              return {
                id: t.id,
                title: titles.get(t.id) ?? t.id,
                status: unavailable
                  ? gt`Unavailable`
                  : r.restricted
                    ? gt`Restriction pending`
                    : above
                      ? gt`Review remaining changes`
                      : gt`Within limit`,
                confirmed: !unavailable && !r.restricted && !above,
                steps: prior.pause && !r?.held ? [gt`Queue pause unconfirmed`] : [],
              };
            }),
            ...Array.from(current.values())
              .filter(
                (r) =>
                  !targeted.has(r.id) &&
                  !r.managed &&
                  (isRuntimeModeAbove(r.mode, prior.ceiling) || (prior.pause && !r.held)),
              )
              .map((r): Outcome => ({
                id: r.id,
                title: r.title,
                status: gt`Outside the reviewed selection`,
                confirmed: false,
                steps: [],
              })),
          ],
        };
      });
      show(
        result.value.length
          ? unfinished
          : [...unfinished, { problem: gt`No agents on this device to limit.` }],
      );
      setSnapshot(result.value);
      select(new Set());
      if (!result.value.some((r) => r.id === root)) choose(primary);
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }
  async function apply() {
    if (lock.current || !confirm || !plan.length) return;
    lock.current = true;
    setBusy(true);
    try {
      const current = await preview();
      if (
        current._tag === "Failure" ||
        JSON.stringify(permissionTree(current.value, root)) !== JSON.stringify(tree)
      ) {
        show([
          { problem: gt`The family changed or the owner is offline. Refresh and review again.` },
        ]);
        return;
      }
      const saved = await safety({
        environmentId,
        input: {
          ...scope,
          operation: {
            type: "prepare",
            id: SecureRandom.uuidV4Unsafe(),
            batch: {
              root,
              ceiling,
              pause,
              targets: plan.map(({ row: { id, revision, queueRevision, mode } }) => ({
                id,
                revision,
                queueRevision,
                mode,
              })),
            },
          },
        },
      });
      if (saved._tag === "Failure") {
        show([{ problem: gt`Could not record this batch. No changes sent.` }]);
        return;
      }
      const outcomes: Outcome[] = [];
      for (const { row, reduce, hold: shouldPause } of plan) {
        const threadId = row.id;
        const results: string[] = [];
        if (shouldPause) {
          const result = await pauseQueue({
            environmentId,
            input: {
              threadId,
              queueControl: { paused: true, expectedRevision: row.queueRevision },
            },
          });
          results.push(result._tag === "Success" ? gt`Queue paused` : gt`Pause unconfirmed`);
        }
        if (reduce) {
          const result = await mode({
            environmentId,
            input: {
              threadId,
              runtimeMode: ceiling,
              expectedRuntimeMode: row.mode,
              expectedPermissionRevision: row.revision,
              createdAt: new Date().toISOString(),
            },
          });
          results.push(
            result._tag === "Success" ? gt`Restriction requested` : gt`Restriction unconfirmed`,
          );
        }
        outcomes.push({
          id: row.id,
          title: row.title,
          status: gt`Unverified`,
          confirmed: false,
          steps: results,
        });
      }
      const after = await preview();
      if (after._tag === "Failure") {
        show([{ problem: gt`Owner unavailable. All changes remain unverified.` }, { outcomes }]);
        return;
      }
      const family = permissionTree(after.value, root);
      const latest = new Map(family.map((r) => [r.id, r]));
      const attempted = new Set(plan.map((item) => item.row.id));
      const verified = plan.map(({ row, hold }, i): Outcome => {
        const now = latest.get(row.id);
        const unverified = !now || now.managed;
        const above = !!now && isRuntimeModeAbove(now.mode, ceiling);
        const held = !hold || !!now?.held;
        return {
          id: row.id,
          title: row.title,
          status: unverified
            ? gt`Unverified`
            : now.restricted
              ? gt`Restriction pending`
              : above
                ? gt`Still above limit`
                : gt`Confirmed`,
          confirmed: !unverified && !now.restricted && !above && held,
          steps: [...(outcomes[i]?.steps ?? []), ...(held ? [] : [gt`Queue pause unconfirmed`])],
        };
      });
      for (const row of family) {
        if (!row.managed && !attempted.has(row.id) && isRuntimeModeAbove(row.mode, ceiling))
          verified.push({
            id: row.id,
            title: row.title,
            status: gt`Above limit, not selected`,
            confirmed: false,
            steps: [],
          });
      }
      const observed = await safety({
        environmentId,
        input: { ...scope, operation: { type: "recent" } },
      });
      show([
        ...(observed._tag === "Failure"
          ? [{ problem: gt`Recovery status unconfirmed. Refresh when connected.` }]
          : []),
        { outcomes: verified },
      ]);
    } catch {
      show([{ problem: gt`Some operations may have completed. Refresh to verify each thread.` }]);
    } finally {
      setSnapshot([]);
      review(false);
      select(new Set());
      setBusy(false);
      lock.current = false;
    }
  }
  const loaded = snapshot.length > 0;
  const modeLabel = (value: RuntimeMode) => resolveRuntimeModeOption(value, messages).label;
  const selectable = (row: ProjectPermissionRows[number]) =>
    !row.managed && (!row.restricted || pause);
  const eligible = tree.filter(selectable);
  const excluded = tree.length - eligible.length;
  const names = snapshot.map((r) => r.title);
  // The id tells two agents apart only when their titles do not.
  const rowName = (r: { id: ThreadId; title: string }) =>
    names.indexOf(r.title) === names.lastIndexOf(r.title)
      ? r.title
      : `${r.title} (${r.id.slice(-8)})`;
  const family = snapshot.find((r) => r.id === root);
  return (
    <PaneRow
      title={gt`Limit agent access`}
      description={gt`Lower permissions for several agents on ${{ host }} in one step. To give an agent more access, use the permission picker in its composer.`}
      control={
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void refresh()}>
          {busy && !confirm ? gt`Checking…` : loaded ? gt`Refresh` : gt`Choose agents`}
        </Button>
      }
    >
      <fieldset disabled={busy} className="grid min-w-0 gap-3 not-empty:pt-3">
        {report.map((entry, i) => (
          <PermissionReport key={entry.batch ?? `${i}`} entry={entry} />
        ))}
        {loaded && !confirm && (
          <div className="grid gap-4 rounded-lg border bg-card p-3">
            <div className="grid gap-1.5">
              <span className="text-xs font-medium">
                <T>Allow at most</T>
              </span>
              <ToggleGroup
                className="max-w-full flex-wrap"
                aria-label={gt`Maximum permissions`}
                disabled={busy}
                value={[ceiling]}
                onValueChange={(next) => {
                  const value = ceilings.find((m) => m === next[0]);
                  if (value) setCeiling(value);
                }}
              >
                {ceilings.map((m) => (
                  <Toggle key={m} value={m}>
                    {modeLabel(m)}
                  </Toggle>
                ))}
              </ToggleGroup>
              <p className="text-xs leading-normal text-muted-foreground">
                {resolveRuntimeModeOption(ceiling, messages).description}
              </p>
            </div>
            {snapshot.length > 1 && (
              <div className="grid gap-1.5">
                <span className="text-xs font-medium">
                  <T>Agent and its subagents</T>
                </span>
                <Select
                  value={root}
                  disabled={busy}
                  onValueChange={(value) => {
                    choose(snapshot.find((r) => r.id === value)?.id ?? primary);
                    select(new Set());
                  }}
                >
                  <SelectTrigger size="compact" aria-label={gt`Family root`}>
                    <SelectValue>{family ? rowName(family) : gt`Unavailable`}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup alignItemWithTrigger={false}>
                    {snapshot.map((r) => (
                      <SelectItem key={r.id} value={r.id}>
                        {rowName(r)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                <p className="text-xs leading-normal text-muted-foreground">
                  <T>
                    Lists the agents it started. Moving threads on this page does not change them.
                  </T>
                </p>
              </div>
            )}
            <div>
              <div className="flex min-h-7 flex-wrap items-center justify-between gap-x-3 text-xs">
                <span className="text-muted-foreground tabular-nums">
                  {gt`${{ count: selection.size }} of ${{ total: eligible.length }} selected`}
                  {excluded > 0 && ", " + gt`${{ count: excluded }} unavailable`}
                </span>
                <span className="-mr-2 flex gap-0.5">
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    disabled={!eligible.length}
                    onClick={() => select(new Set(eligible.map((r) => r.id)))}
                  >
                    <T>Select all</T>
                  </Button>
                  {selection.size > 0 && (
                    <Button size="xs" variant="ghost-muted" onClick={() => select(new Set())}>
                      <T>Clear selection</T>
                    </Button>
                  )}
                </span>
              </div>
              <ul className="max-h-72 divide-y divide-border/60 overflow-y-auto border-y border-border/60">
                {tree.map((row) => {
                  const notes = [
                    row.archived
                      ? gt`Archived link`
                      : row.provider
                        ? gt`Controlled by parent session`
                        : row.managed && !row.restricted
                          ? gt`Managed elsewhere`
                          : "",
                    row.restricted ? gt`Restriction pending` : "",
                    row.held ? gt`Queue paused` : "",
                    row.supervisor && row.supervisor !== row.parent
                      ? gt`Different assigned supervisor`
                      : "",
                  ].filter(Boolean);
                  return (
                    <li key={row.id}>
                      <label
                        className={cn(
                          "flex items-start gap-2.5 py-2 text-xs leading-normal",
                          selectable(row) ? "cursor-pointer" : "text-muted-foreground",
                        )}
                      >
                        <span className="flex h-[1lh] items-center">
                          <Checkbox
                            aria-label={rowName(row)}
                            checked={selection.has(row.id)}
                            disabled={busy || !selectable(row)}
                            onCheckedChange={(checked) => {
                              const next = new Set(selection);
                              if (checked) next.add(row.id);
                              else next.delete(row.id);
                              select(next);
                            }}
                          />
                        </span>
                        <span className="min-w-0 flex-1 wrap-anywhere">
                          <span className="font-medium">{rowName(row)}</span>
                          {notes.length > 0 && (
                            <span className="block text-muted-foreground">{notes.join(", ")}</span>
                          )}
                        </span>
                        {!row.archived && !row.provider && (
                          <span
                            className={cn(
                              "shrink-0",
                              isRuntimeModeAbove(row.mode, ceiling)
                                ? "text-warning-foreground"
                                : "text-muted-foreground",
                            )}
                          >
                            {modeLabel(row.mode)}
                          </span>
                        )}
                      </label>
                    </li>
                  );
                })}
              </ul>
            </div>
            <label className="flex cursor-pointer items-start gap-2.5 text-xs leading-normal">
              <span className="flex h-[1lh] items-center">
                <Checkbox
                  aria-label={gt`Also pause selected queues`}
                  checked={pause}
                  disabled={busy}
                  onCheckedChange={hold}
                />
              </span>
              <span>
                <span className="font-medium">
                  <T>Also pause selected queues</T>
                </span>
                <span className="block text-muted-foreground">
                  <T>Holds queued messages. Running work continues.</T>
                </span>
              </span>
            </label>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <Button size="sm" disabled={busy || !plan.length} onClick={() => review(true)}>
                {gt`Review restrictions (${{ count: plan.length }})`}
              </Button>
              {selection.size > 0 && !plan.length && (
                <span className="text-xs text-muted-foreground">
                  <T>The selected agents are already within this limit.</T>
                </span>
              )}
            </div>
          </div>
        )}
        {loaded && confirm && (
          <div
            role="group"
            aria-label={gt`Confirm restrictions`}
            className="grid gap-3 rounded-lg border border-warning/32 bg-warning-surface p-3"
          >
            <p className="text-xs leading-normal text-pretty">
              <T>
                Reducing permissions may stop current work. Each change is applied separately, so
                check every result afterwards.
              </T>
            </p>
            <ul className="max-h-72 divide-y divide-border/60 overflow-y-auto border-y border-border/60">
              {plan.map(({ row, reduce, hold: stop }) => (
                <li
                  key={row.id}
                  className="flex flex-wrap items-baseline justify-between gap-x-3 py-2 text-xs leading-normal"
                >
                  <span className="min-w-0 font-medium wrap-anywhere">{rowName(row)}</span>
                  <span className="flex flex-wrap items-center gap-x-2">
                    {reduce && (
                      <span className="flex items-center gap-1">
                        <span className="text-muted-foreground">{modeLabel(row.mode)}</span>
                        <ArrowRightIcon aria-label={gt`becomes`} className="size-3" />
                        {modeLabel(ceiling)}
                      </span>
                    )}
                    {stop && (
                      <span>
                        <T>Pause queue</T>
                      </span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap gap-1.5">
              <Button size="sm" disabled={busy} onClick={() => void apply()}>
                {busy ? gt`Applying…` : gt`Apply restrictions (${{ count: plan.length }})`}
              </Button>
              <Button size="sm" variant="ghost-muted" disabled={busy} onClick={() => review(false)}>
                <T>Cancel</T>
              </Button>
            </div>
          </div>
        )}
      </fieldset>
    </PaneRow>
  );
}

function PermissionReport({ entry }: { entry: Report }) {
  const gt = useGT();
  return (
    <>
      {entry.problem && <PaneError>{entry.problem}</PaneError>}
      {!!entry.outcomes?.length && (
        <section
          aria-label={entry.batch ? gt`Unfinished batch` : gt`Results`}
          className="rounded-lg border p-3 text-xs leading-normal"
        >
          <h5 className="font-medium">
            {entry.batch ? gt`An earlier change did not finish` : gt`Results`}
          </h5>
          <ul className="divide-y divide-border/60">
            {entry.outcomes.map((row) => (
              <li key={row.id} className="py-2">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <span className="min-w-0 wrap-anywhere">{row.title}</span>
                  <span
                    className={
                      row.confirmed ? "text-success-foreground" : "text-warning-foreground"
                    }
                  >
                    {row.status}
                  </span>
                </div>
                {row.steps.length > 0 && (
                  <p className="text-muted-foreground">{row.steps.join(", ")}</p>
                )}
              </li>
            ))}
          </ul>
          <PaneDisclosure label={gt`Details`}>
            {entry.batch && <PaneFacts facts={[[gt`Batch`, entry.batch]]} />}
            {entry.outcomes.map((row) => (
              <p key={row.id}>
                {row.title} <code>{row.id}</code>
              </p>
            ))}
          </PaneDisclosure>
        </section>
      )}
    </>
  );
}
