import type { OrchestrationV2ThreadProjection as Projection } from "@t3tools/contracts";
import { DateTime } from "effect";

// Only after the active-run and background checks. An explicit elevation passed
// the host's idle probes. Restoring the prior mode needs no shutdown claim if
// this thread never used the higher permissions. Never certify a shared session.
export function unusedElevation(
  { thread, runs, providerThreads }: Pick<Projection, "thread" | "runs" | "providerThreads">,
  session: Projection["providerSessions"][number],
): boolean {
  const owned = providerThreads.filter((pt) => pt.appThreadId === thread.id);
  const pt = owned[0];
  const run = runs.findLast((row) => row.status !== "queued");
  if (
    !pt ||
    owned.length !== 1 ||
    session.driver !== "codex" ||
    session.status !== "stopped" ||
    session.shutdownConfirmed !== undefined ||
    session.lastError !== null ||
    pt.providerSessionId !== session.id ||
    pt.driver !== session.driver ||
    pt.providerInstanceId !== session.providerInstanceId ||
    pt.id !== thread.activeProviderThreadId ||
    pt.status !== "idle" ||
    pt.pendingBackgroundTasks?.length !== 0 ||
    !run ||
    run.status !== "completed" ||
    !run.completedAt ||
    run.threadId !== thread.id ||
    run.providerThreadId !== pt.id ||
    run.providerInstanceId !== session.providerInstanceId ||
    run.ordinal !== pt.lastRunOrdinal ||
    run.permissionRevision === undefined ||
    thread.permissionRevision === undefined
  )
    return false;

  const count = thread.permissionRevision - run.permissionRevision;
  const history = thread.permissionHistory ?? [];
  if (count <= 0 || count > history.length) return false;
  let mode: typeof thread.runtimeMode = "approval-required";
  let time = Math.max(
    DateTime.toEpochMillis(run.completedAt),
    DateTime.toEpochMillis(pt.updatedAt),
    DateTime.toEpochMillis(session.createdAt),
  );
  for (const change of history.slice(-count)) {
    const at = Date.parse(change.at);
    if (change.source !== "explicit" || change.previous !== mode || !(at > time)) return false;
    time = at;
    mode = change.mode;
  }
  return mode === thread.runtimeMode && DateTime.toEpochMillis(session.updatedAt) > time;
}
