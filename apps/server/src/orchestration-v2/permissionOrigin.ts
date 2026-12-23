import type { ThreadId, RunId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type { ProjectionStoreV2Shape } from "./ProjectionStore.ts";

// Native children can have no local run. Follow the spawning node back to the run that owns the approval.
export const permissionOriginChanged = Effect.fn("Orchestrator.permissionOriginChanged")(function* (
  store: ProjectionStoreV2Shape,
  threadId: ThreadId,
  runId: RunId | null | undefined,
  createdAt: DateTime.Utc,
) {
  let owner = yield* store.getThread(threadId);
  let originId = runId;
  const seen = new Set<ThreadId>();
  while (true) {
    if (owner.pendingRestriction || owner.deletedAt !== null || seen.has(owner.id)) return true;
    seen.add(owner.id);
    if (originId) {
      const run = yield* store.getRun(owner.id, originId);
      if (run?.permissionRevision !== undefined)
        return run.permissionRevision !== (owner.permissionRevision ?? 0);
    }
    const latest = owner.permissionHistory?.at(-1);
    if (latest && Date.parse(latest.at) >= DateTime.toEpochMillis(createdAt)) return true;
    const parent = owner.lineage.parentThreadId;
    if (
      originId ||
      !parent ||
      owner.lineage.relationshipToParent !== "subagent" ||
      owner.forkedFrom?.type !== "node"
    )
      return false;
    const records = yield* store.getThreadRecords(parent, ["nodes"], {
      nodeIds: [owner.forkedFrom.nodeId],
    });
    if (!records.nodes.length) return true;
    owner = records.thread;
    originId = records.nodes[0]?.runId;
  }
});
