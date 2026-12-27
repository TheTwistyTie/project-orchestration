import { projectMetrics } from "./ProjectMetrics.ts";
import { projectHealth } from "./ProjectHealth.ts";
import { workload } from "./ProjectCapacity.ts";
import { evaluateObjectives } from "./ProjectObjectives.ts";
import { oversight, receipts } from "./ProjectOversight.ts";
import {
  ProjectOwnershipError,
  ProjectQueueSnapshot,
  type ProjectPermissionRequest,
  type ProjectId,
  type ProjectOwnership,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import { effectivePriority } from "@t3tools/shared/recipientQueue";
const known = Schema.is(ProjectOwnershipError);
const decode = Schema.decodeEffect(ProjectQueueSnapshot);
export function makeProjectQueue(
  sql: SqlClient.SqlClient,
  read: (id: ProjectId) => Effect.Effect<ProjectOwnership | null, ProjectOwnershipError>,
) {
  return Effect.fn("ProjectQueue.snapshot")(
    function* (request: ProjectPermissionRequest) {
      const state = yield* read(request.projectId);
      if (
        !state ||
        state.pending ||
        state.owner !== request.projectId ||
        state.registry !== request.registry ||
        state.logicalId !== request.logicalId ||
        state.revision !== request.revision
      )
        return yield* new ProjectOwnershipError({ message: "Refresh the owner workspace." });
      const at = yield* Clock.currentTimeMillis;
      const records = yield* sql<{
        id: string;
        priority: number | null;
        accepted: number;
        held: number;
        interval: number | null;
      }>`SELECT r.thread_id as id,json_extract(r.payload_json,'$.inbox.priority') AS priority,
 coalesce(json_extract(r.payload_json,'$.inbox.acceptedAtMs'),cast(unixepoch(r.requested_at,'subsec')*1000 AS INTEGER)) AS accepted,
 json_extract(r.payload_json,'$.inbox.intervalMs') AS interval,
 (coalesce(json_extract(r.payload_json,'$.queueHeld'),0) OR coalesce(json_extract(t.payload_json,'$.queueControl.paused'),0) OR json_extract(t.payload_json,'$.pendingRestriction') IS NOT NULL OR t.archived_at IS NOT NULL OR coalesce(json_extract(t.payload_json,'$.handoff.state'),'failed')!='failed') AS held
 FROM orchestration_v2_projection_runs r JOIN orchestration_v2_projection_threads t USING(thread_id) WHERE r.status='queued' AND t.deleted_at IS NULL AND ${sql.in("project_id", state.members)} ORDER BY r.thread_id`;
      const rows = new Map<
        string,
        {
          id: string;
          count: number;
          held: number;
          human: number;
          oldestMs: number;
          heldMs: number;
          starved: number;
          legacy: number;
        }
      >();
      for (const r of records) {
        const row = rows.get(r.id) ?? {
          id: r.id,
          count: 0,
          held: 0,
          human: 0,
          oldestMs: 0,
          heldMs: 0,
          starved: 0,
          legacy: 0,
        };
        const age = Math.max(0, at - r.accepted);
        row.count++;
        if (r.priority === 1) row.human++;
        if (!r.priority || !r.interval) row.legacy++;
        if (r.held) {
          row.held++;
          row.heldMs = Math.max(row.heldMs, age);
        } else {
          row.oldestMs = Math.max(row.oldestMs, age);
          if (
            r.priority &&
            r.priority !== 1 &&
            r.interval &&
            age >= r.interval &&
            effectivePriority({ human: false, id: 0, age, priority: r.priority }, r.interval) === 2
          )
            row.starved++;
        }
        rows.set(r.id, row);
      }
      const signals = yield* oversight(sql, state);
      for (const s of signals) if (rows.get(s.id)?.held) s.issues.push("Blocked queue");
      const health = yield* projectHealth(sql, state, signals, at);
      const objectives = evaluateObjectives(state, signals);
      const byId = new Map(signals.map((t) => [t.id, t]));
      for (const item of objectives)
        if (item.blockers.length) byId.get(item.id)?.issues.push("Blocked by prerequisite");
      const metrics = yield* projectMetrics(sql, state, at).pipe(
        Effect.orElseSucceed(() => undefined),
      );
      const remoteWorkers = yield* projectWorkers(sql, state);
      return yield* decode({
        remoteWorkers,
        ...(metrics ? { metrics } : {}),
        ...(health ? { health } : {}),
        objectives,
        oversight: signals,
        integrations: yield* sql<
          NonNullable<typeof ProjectQueueSnapshot.Type.integrations>[number]
        >`SELECT s.request_id id,s.actor,s.device,s.created_at at,json_extract(s.payload,'$.target') target,json_extract(s.payload,'$.head') head,json_extract(s.payload,'$.incoming') incoming,coalesce(json_extract(b.outcomes,'$.result'),'pending') outcome FROM project_safety s LEFT JOIN project_batch_observation b ON b.sequence=s.sequence WHERE s.logical_id=${state.logicalId} AND s.category='integration' ORDER BY s.sequence DESC LIMIT 25`,
        workload: {
          ...(yield* workload(sql, state)),
          native: signals.reduce((n, s) => n + s.nativeActive, 0),
          remote: signals.reduce((n, s) => n + s.remoteActive, 0),
        },
        receipts: yield* receipts(sql, state, new Set(signals.map((t) => t.id))),
        at,
        rows: [...rows.values()].sort(
          (a, b) => b.starved - a.starved || b.oldestMs - a.oldestMs || a.id.localeCompare(b.id),
        ),
      });
    },
    sql.withTransaction,
    Effect.tapError((error) =>
      known(error) ? Effect.void : Effect.logWarning("Queue read failed", error._tag),
    ),
    Effect.mapError((error) =>
      known(error)
        ? error
        : new ProjectOwnershipError({
            message: "Cannot verify queued work. Check the owner and refresh.",
          }),
    ),
  );
}

const validWorkerList = Schema.is(ProjectQueueSnapshot.fields.remoteWorkers);
export const projectWorkers = Effect.fn("ProjectQueue.workers")(function* (
  sql: SqlClient.SqlClient,
  state: ProjectOwnership,
) {
  const workers = yield* sql<NonNullable<typeof ProjectQueueSnapshot.Type.remoteWorkers>[number]>`
 SELECT s.thread_id parent,json_extract(s.payload_json,'$.remoteChild.topicId') topic,
 json_extract(s.payload_json,'$.remoteChild.environmentId') environmentId,
 json_extract(s.payload_json,'$.remoteChild.threadId') threadId,
 json_extract(s.payload_json,'$.remoteChild.label') label,
 coalesce(json_extract(s.payload_json,'$.remoteChild.title'),json_extract(s.payload_json,'$.title'),'Remote worker') title,
 s.status,s.updated_at updatedAt
 FROM orchestration_v2_projection_subagents s JOIN orchestration_v2_projection_threads t ON s.thread_id=t.thread_id
 WHERE t.deleted_at IS NULL AND t.archived_at IS NULL AND ${sql.in("t.project_id", state.members)}
 AND json_type(s.payload_json,'$.remoteChild')='object' ORDER BY s.started_at DESC,s.rowid DESC`;
  const seen = new Set<string>();
  return workers.filter((w) => {
    // Legacy receipts can identify only the host. They cannot open a thread.
    if (!validWorkerList([w])) return false;
    const key = JSON.stringify([w.environmentId, w.threadId]);
    if (seen.has(key) || w.environmentId === state.registry) return false;
    seen.add(key);
    return true;
  });
});
