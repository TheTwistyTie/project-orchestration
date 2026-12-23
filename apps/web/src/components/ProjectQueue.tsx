import type { ProjectOwnership, ProjectQueueSnapshot, ThreadId } from "@t3tools/contracts";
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
    fail(false);
    if (!background) {
      setSnapshot(undefined);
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
      else setSnapshot(result.value);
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
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <button
          className="rounded-md border px-2 py-1"
          disabled={busy}
          onClick={() => void refresh()}
        >
          {busy ? gt`Checking…` : gt`Refresh queues`}
        </button>
        {snapshot && !error && <time>{new Date(snapshot.at).toLocaleTimeString()}</time>}
      </div>
      <label>
        <T>Age new machine messages one level every</T>{" "}
        <select
          className="rounded border bg-background"
          disabled={busy || !writable}
          value={state.agingMinutes ?? 5}
          onChange={(e) => {
            const selected = ([1, 5, 15, 30] as const).find((i) => i === Number(e.target.value));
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
      <p className="text-muted-foreground">
        <T>
          Wait includes pauses and offline time. Unheld messages can still wait for provider limits
          or checks. Mixed queues retain native order. Long waits flag machine messages at P2 after
          at least one interval.
        </T>
      </p>
      {error && (
        <p role="alert">
          <T>Queue unavailable. Refresh the owner workspace.</T>
        </p>
      )}
      {snapshot?.rows.length === 0 && (
        <p>
          <T>No queued messages</T>
        </p>
      )}
      {!error &&
        snapshot?.rows.slice(0, limit).map((r) => (
          <button
            key={r.id}
            className="block w-full rounded-md border px-2 py-1 text-left hover:bg-muted"
            onClick={() => open(r.id)}
          >
            <strong className="block truncate">{name(r.id)}</strong>
            {r.count} <T>queued</T> · {r.human} <T>human</T>
            {r.count > r.held && (
              <>
                {" "}
                · <T>Oldest unheld</T> {duration(r.oldestMs)}
              </>
            )}
            {r.held > 0 && (
              <>
                {" "}
                · {r.held} <T>held</T> ({duration(r.heldMs)})
              </>
            )}
            {r.starved > 0 && (
              <span className="block font-medium text-foreground">
                {r.starved} <T>long waits</T>
              </span>
            )}
            {r.legacy > 0 && (
              <>
                {" "}
                · {r.legacy} <T>unclassified</T>
              </>
            )}
          </button>
        ))}
      {snapshot && snapshot.rows.length > limit && (
        <button onClick={() => more(limit + 25)}>
          <T>Show more queues</T>
        </button>
      )}
      {!!snapshot?.receipts?.length && !error && (
        <div>
          <h3 className="py-1 font-medium">
            <T>Recent receipts</T>
          </h3>
          {snapshot.receipts.map((r) => (
            <button
              key={r.message}
              className="block w-full truncate rounded py-1 text-left hover:bg-muted"
              onClick={() => open(r.id)}
            >
              {name(r.id)} · {r.status} · {r.message}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
