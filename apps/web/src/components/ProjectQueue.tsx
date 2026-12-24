import { type ProjectOwnership, type ProjectQueueSnapshot, ThreadId } from "@t3tools/contracts";
import {
  CircleAlert,
  CircleCheck,
  ChevronRight,
  CornerDownRight,
  History,
  ListOrdered,
  RefreshCw,
  Settings2,
} from "lucide-react";
import { Button } from "./ui/button";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { useEffect, useEffectEvent, useState, useRef } from "react";
import { T, useGT } from "gt-react";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";

export function ProjectQueue({
  state,
  active,
  writable,
  name,
  open,
}: {
  state: ProjectOwnership;
  /** Polls only while its section is on screen. */
  active: boolean;
  writable: boolean;
  name: (id: ThreadId) => string;
  open: (id: ThreadId) => void;
}) {
  const gt = useGT();
  const [snapshot, setSnapshot] = useState<ProjectQueueSnapshot>();
  const [busy, wait] = useState(false);
  const [error, fail] = useState(false);
  const [limit, more] = useState(25);
  const read = useAtomCommand(serverEnvironment.projectQueue, { reportFailure: false });
  const change = useAtomCommand(serverEnvironment.projectOwnershipChange, { reportFailure: false });
  const environmentId = state.registry;
  const scope = {
    projectId: state.owner,
    registry: environmentId,
    logicalId: state.logicalId,
    revision: state.revision,
  };
  const generation = useRef(0);
  async function refresh(agingMinutes?: 1 | 5 | 15 | 30, background = false) {
    const token = ++generation.current;
    wait(true);

    if (!background) {
      more(25);
    }
    try {
      if (agingMinutes) {
        const result = await change({
          environmentId,
          input: {
            ...scope,
            action: "aging",
            agingMinutes,
            requestId: SecureRandom.uuidV4Unsafe(),
            destination: null,
            directoryRevision: 0,
          },
        });
        if (token !== generation.current) return;
        if (result._tag === "Failure") fail(true);
        return;
      }
      const result = await read({ environmentId, input: scope });
      if (token !== generation.current) return;
      if (result._tag === "Failure") fail(true);
      else {
        fail(false);
        setSnapshot(result.value);
      }
    } catch {
      if (token === generation.current) fail(true);
    } finally {
      if (token === generation.current) wait(false);
    }
  }
  const load = useEffectEvent((revision: number) => {
    if (state.revision === revision) void refresh(undefined, true);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep a host refresh timer only while the queue panel is visible
  useEffect(() => {
    if (!active) return;
    const revision = state.revision;
    const initial = window.setTimeout(() => load(revision), 0);
    const timer = window.setInterval(() => load(revision), 30000);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(timer);
      generation.current++;
    };
  }, [state.revision, active]);
  const duration = (ms: number) =>
    ms >= 86400000
      ? Math.floor(ms / 86400000) + " " + gt`days`
      : ms >= 3600000
        ? Math.floor(ms / 3600000) + " " + gt`h`
        : ms < 60000
          ? gt`<1 min`
          : Math.floor(ms / 60000) + " " + gt`min`;
  const [settings, setSettings] = useState(false);
  const [historyLimit, setHistoryLimit] = useState(8);
  const rows = snapshot?.rows ?? [];
  const total = rows.reduce((sum, row) => sum + row.count, 0);
  // Older hosts append the recipient and permission revision to the delivery label.
  const deliveries = (snapshot?.receipts ?? []).map((receipt) => {
    const [status, route] = receipt.status.split(" → ");
    const target = route?.split(" · permission r")[0];
    const recipient =
      target === state.coordinator?.threadId && target
        ? gt`Orchestrator`
        : target
          ? name(ThreadId.make(target))
          : null;
    return {
      ...receipt,
      status,
      recipient,
      problem: ["Failed", "Blocked", "Unconfirmed", "Delivered to host · interrupted"].includes(
        status ?? "",
      ),
    };
  });
  const issues = deliveries.filter((d) => d.problem);
  const history = deliveries.filter((d) => !d.problem);
  const renderDelivery = (item: (typeof deliveries)[number]) => (
    <button
      type="button"
      key={item.message}
      onClick={() => open(item.id)}
      className="group flex w-full items-center gap-2 rounded-md px-2 py-2 text-left hover:bg-muted/60 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
    >
      {item.problem ? (
        <CircleAlert className="size-3.5 shrink-0 text-warning-foreground" />
      ) : (
        <CornerDownRight className="size-3.5 shrink-0 text-muted-foreground" />
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{name(item.id)}</span>
        <span className="block truncate text-muted-foreground">
          {item.message.startsWith("question/") ? gt`Question` : gt`Note`}
          {item.recipient && <> · {item.recipient}</>}
        </span>
      </span>
      <span className={item.problem ? "text-warning-foreground" : "text-muted-foreground"}>
        {item.status === "Delivered to host · interrupted" ? gt`Interrupted` : item.status}
      </span>
      <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
    </button>
  );
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-1">
        <div role="status" className="flex min-w-0 flex-1 items-center gap-2 text-sm font-medium">
          {error ? (
            <CircleAlert className="size-4 text-destructive" />
          ) : !snapshot || total ? (
            <ListOrdered className="size-4 text-info-foreground" />
          ) : (
            <CircleCheck className="size-4 text-success-foreground" />
          )}
          {error
            ? gt`Queue unavailable`
            : !snapshot
              ? gt`Checking queue…`
              : total === 0
                ? gt`No messages waiting`
                : total === 1
                  ? gt`1 message waiting`
                  : gt`${{ total }} messages waiting`}
        </div>
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-sm"
          aria-label={gt`Refresh queue`}
          title={
            snapshot && !error
              ? gt`Last checked ${{ time: new Date(snapshot.at).toLocaleTimeString() }}`
              : gt`Refresh queue`
          }
          disabled={busy}
          onClick={() => void refresh()}
        >
          <RefreshCw
            className={busy ? "size-3.5 animate-spin motion-reduce:animate-none" : "size-3.5"}
          />
        </Button>
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-sm"
          aria-expanded={settings}
          aria-label={gt`Queue settings`}
          title={gt`Queue settings`}
          onClick={() => setSettings(!settings)}
        >
          <Settings2 className="size-4" />
        </Button>
      </div>
      {settings && (
        <div className="space-y-2 rounded-lg bg-muted/45 p-3">
          <label className="flex flex-wrap items-center justify-between gap-2 font-medium">
            <T>Raise agent message priority every</T>
            <select
              className="rounded-md border bg-background px-2 py-1"
              disabled={busy || !writable}
              value={state.agingMinutes ?? 5}
              onChange={(e) => {
                const selected = ([1, 5, 15, 30] as const).find(
                  (i) => i === Number(e.target.value),
                );
                if (selected) void refresh(selected);
              }}
            >
              {[1, 5, 15, 30].map((i) => (
                <option key={i} value={i}>
                  {i} <T>min</T>
                </option>
              ))}
            </select>
          </label>
          <p className="max-w-prose leading-relaxed text-muted-foreground">
            <T>
              New agent messages move up one level per interval. Your messages stay first. Paused
              and offline time counts. Mixed queues keep their original order.
            </T>
          </p>
        </div>
      )}
      {error ? (
        <p role="alert" className="text-muted-foreground">
          <T>Check the host connection and refresh the queue.</T>
        </p>
      ) : (
        snapshot && (
          <>
            {total > 0 && (
              <div className="divide-y divide-border/60">
                {rows
                  .toSorted(
                    (a, b) =>
                      Number(b.human > 0) - Number(a.human > 0) ||
                      Number(b.held + b.starved > 0) - Number(a.held + a.starved > 0) ||
                      Math.max(b.oldestMs, b.heldMs) - Math.max(a.oldestMs, a.heldMs),
                  )
                  .slice(0, limit)
                  .map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => open(r.id)}
                      className="flex w-full items-center gap-3 rounded-md px-2 py-3 text-left hover:bg-muted/60"
                    >
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-sm font-semibold tabular-nums">
                        {r.count}
                      </span>
                      <span className="min-w-0 flex-1 space-y-1">
                        <span className="block truncate text-sm font-medium">{name(r.id)}</span>
                        <span className="flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground">
                          {r.human > 0 && (
                            <span className="text-info-foreground">
                              {r.human} <T>from you</T>
                            </span>
                          )}
                          {r.count > r.held && (
                            <span>
                              <T>Oldest waiting</T> {duration(r.oldestMs)}
                            </span>
                          )}
                          {r.held > 0 && (
                            <span className="text-warning-foreground">
                              {r.held} <T>on hold</T> · {duration(r.heldMs)}
                            </span>
                          )}
                          {r.starved > 0 && (
                            <span className="text-warning-foreground">
                              {r.starved} <T>delayed</T>
                            </span>
                          )}
                          {r.legacy > 0 && (
                            <span>
                              {r.legacy} <T>unclassified</T>
                            </span>
                          )}
                        </span>
                      </span>
                      <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                    </button>
                  ))}
                {rows.length > limit && (
                  <Button variant="ghost-muted" size="sm" onClick={() => more(limit + 25)}>
                    <T>Show more queues</T>
                  </Button>
                )}
              </div>
            )}
            {issues.length > 0 && (
              <section>
                <h3 className="pb-1 font-medium">
                  <T>Check delivery</T>
                </h3>
                {issues.map(renderDelivery)}
              </section>
            )}
            {history.length > 0 && (
              <details className="group/history border-t border-border/60">
                <summary className="flex cursor-pointer list-none items-center gap-2 py-3 font-medium text-muted-foreground hover:text-foreground">
                  <History className="size-3.5" />
                  <span>
                    <T>Recent deliveries</T>
                  </span>
                  <span className="tabular-nums">{history.length}</span>
                  <ChevronRight className="ml-auto size-3.5 group-open/history:rotate-90" />
                </summary>
                {history.slice(0, historyLimit).map(renderDelivery)}
                {history.length > historyLimit && (
                  <Button
                    variant="ghost-muted"
                    size="sm"
                    onClick={() => setHistoryLimit(historyLimit + 8)}
                  >
                    <T>Show more deliveries</T>
                  </Button>
                )}
              </details>
            )}
          </>
        )
      )}
    </div>
  );
}
