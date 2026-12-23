import type { EnvironmentThreadShell as Thread } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, ProjectOwnership, ProjectQueueSnapshot } from "@t3tools/contracts";
import { dashboardActivity, needsAttention, workspaceKey } from "./projectDashboard";

export type ConversationState =
  | "active"
  | "idle"
  | "settled"
  | "offline"
  | "review"
  | "descendant"
  | "paused"
  | "waiting";
export function conversationState(t: Thread, online: boolean): ConversationState {
  const activity = dashboardActivity(t);
  if (!online) return "offline";
  if (
    (needsAttention(t) && activity !== "failed") ||
    activity === "working" ||
    activity === "queued" ||
    activity === "waiting" ||
    t.runtime?.activeRunId ||
    t.source.activeRunId
  )
    return "active";
  if (
    t.pendingSubagentRequest ||
    t.pendingGuestMessageCount ||
    t.pendingBackgroundTasks.length ||
    t.runningSubagentCount ||
    t.source.pendingRuntimeRequest ||
    t.limitRecovery
  )
    return "waiting";
  if (t.handoff && t.handoff.state !== "departed") return "review";
  if (t.goal && t.goal.status !== "complete")
    return t.goal.status === "paused" ? "paused" : "waiting";
  if (t.settledOverride === "settled") return "settled";
  if (t.source.latestVisibleMessage?.role === "user") return "review";
  if (activity === "failed") return "active";
  if (
    t.latestRun?.status === "failed" ||
    t.runtime?.lastError ||
    t.runtime?.status === "interrupted" ||
    t.latestRun?.status === "interrupted"
  )
    return "review";
  if (t.settledOverride === "active" || t.pinnedAt) return "idle";
  if (t.handoff?.state === "departed") return "settled";
  if (t.latestRun?.status === "completed" || activity === "completed") return "idle";
  if (t.source.historyOrigin === "v1_import")
    return t.latestUserMessageAt && !t.source.latestVisibleMessage ? "review" : "settled";
  return t.visibleItemCount > 0 ? "review" : "idle";
}

export function classifyProject(
  threads: readonly Thread[],
  online: readonly EnvironmentId[],
  state: ProjectOwnership | null,
  signals?: ReadonlySet<string>,
) {
  const statuses = new Map<Thread, ConversationState>();
  const registry = new Map(threads.map((t) => [workspaceKey(t.environmentId, t.id), t]));
  const parents = new Map(state?.topics?.rows.map((row) => [row.id, row.parent]));
  const pending = threads.filter((t) => {
    const status = conversationState(t, online.includes(t.environmentId));
    if (
      t.environmentId === state?.registry &&
      signals?.has(t.id) &&
      (status === "idle" || status === "settled")
    ) {
      statuses.set(t, "descendant");
      return true;
    }
    statuses.set(t, status);
    return status !== "settled" && status !== "idle";
  });
  for (const child of pending) {
    const parentIds = [
      child.lineage?.relationshipToParent === "subagent" ? child.lineage.parentThreadId : null,
      child.environmentId === state?.registry ? parents.get(child.id) : null,
    ];
    for (const id of parentIds) {
      if (!id) continue;
      const parent = registry.get(workspaceKey(child.environmentId, id));
      if (parent && (statuses.get(parent) === "settled" || statuses.get(parent) === "idle")) {
        statuses.set(parent, "descendant");
        pending.push(parent);
      }
    }
  }
  return statuses;
}

export function unresolvedEvidence(snapshot: ProjectQueueSnapshot | null | undefined) {
  const result = new Set<string>();
  for (const row of snapshot?.oversight ?? [])
    if (row.childBlocked || row.failures?.length || row.issues.some((i) => i !== "In progress"))
      result.add(row.id);
  for (const objective of snapshot?.objectives ?? [])
    if (!objective.accepted) {
      result.add(objective.id);
      for (const blocker of objective.blockers) result.add(blocker);
    }
  for (const row of snapshot?.rows ?? []) if (row.count || row.held) result.add(row.id);
  return result;
}
export function importEvidence(
  t: Thread,
  status: ConversationState | undefined,
  verified: boolean,
) {
  if (t.source.historyOrigin !== "v1_import" || t.id.startsWith("independent:t3/orchestration-"))
    return null;
  if (status === "offline") return "offline";
  if (status === "descendant") return "blocked";
  if (!verified) return "unknown";
  if (
    t.latestRun?.status === "failed" ||
    t.latestRun?.status === "interrupted" ||
    t.runtime?.lastError ||
    t.runtime?.status === "failed" ||
    t.runtime?.status === "interrupted"
  )
    return "failure";
  if (status === "active" || status === "waiting" || status === "paused") return "running";
  if (status === "settled" && !t.settledOverride) return "inferred";
  if (status !== "settled" && t.source.latestVisibleMessage?.role === "user") return "question";
  if (status === "settled" && t.settledOverride === "settled") return "history";
  return "review";
}
