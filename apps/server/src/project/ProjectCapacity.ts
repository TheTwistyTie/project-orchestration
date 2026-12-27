import { checkPrerequisites } from "./PlanDelegation.ts";
import { effectiveWorkerLimit } from "@t3tools/shared/projectCoordinator";
import {
  ProjectOwnership,
  RuntimeMode,
  isRuntimeModeAbove,
  ProjectOwnershipError,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
const isMode = Schema.is(RuntimeMode);
import * as Semaphore from "effect/Semaphore";
import type * as SqlClient from "effect/sql/SqlClient";

// Across websocket sessions and MCP, serialize only admission through committed dispatch.
const gates = new WeakMap<SqlClient.SqlClient, Semaphore.Semaphore>();
export function admission(sql: SqlClient.SqlClient) {
  let gate = gates.get(sql);
  if (!gate) {
    gate = Semaphore.makeUnsafe(1);
    gates.set(sql, gate);
  }
  return gate.withPermits(1);
}
// Only the slot reservation holds the shared admission gate. A slow peer must
// never block user messages, local launches or assignments to unrelated projects.
const starting = new WeakMap<SqlClient.SqlClient, Map<string, number>>();
export function reserveRemote(sql: SqlClient.SqlClient, logicalId: string) {
  const slots = starting.get(sql) ?? new Map<string, number>();
  starting.set(sql, slots);
  slots.set(logicalId, (slots.get(logicalId) ?? 0) + 1);
  return Effect.sync(() => {
    const remaining = (slots.get(logicalId) ?? 1) - 1;
    if (remaining) slots.set(logicalId, remaining);
    else slots.delete(logicalId);
  });
}
const deny = (message: string) => new ProjectOwnershipError({ message });
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(ProjectOwnership));
export const workload = Effect.fn("project.workload")(function* (
  sql: SqlClient.SqlClient,
  state: ProjectOwnership,
  own?: ThreadId,
) {
  const [row] = yield* sql<{
    busy: number;
  }>`SELECT count(*) busy FROM orchestration_v2_projection_threads t WHERE ${sql.in("t.project_id", state.members)} AND t.thread_id!=${state.coordinator?.threadId ?? ""} AND t.deleted_at IS NULL AND EXISTS(SELECT 1 FROM orchestration_v2_projection_runs r WHERE r.thread_id=t.thread_id AND r.status NOT IN ('completed','failed','interrupted','cancelled','rolled_back') AND (r.status!='queued' OR (coalesce(json_extract(t.payload_json,'$.queueControl.paused'),0)=0 AND coalesce(json_extract(r.payload_json,'$.queueHeld'),0)=0)))`;
  // A linked child has no local run. Its durable parent-side record owns the slot
  // even while the peer is disconnected or waiting on a human.
  const [remote] = yield* sql<{
    busy: number;
  }>`SELECT count(*) busy FROM orchestration_v2_projection_subagents s JOIN orchestration_v2_projection_threads t ON t.thread_id=s.thread_id WHERE ${sql.in("t.project_id", state.members)} AND s.status IN ('pending','waiting','running') AND json_extract(s.payload_json,'$.remoteChild.environmentId') IS NOT NULL`;
  const held =
    state.plans?.flatMap((p) =>
      p.assignment && p.status === "created" && p.id !== own ? [p.assignment.command] : [],
    ) ?? [];
  const received = held.length
    ? yield* sql`SELECT command_id,status FROM orchestration_command_receipts WHERE ${sql.in("command_id", held)} AND command_type='message.dispatch'`
    : [];
  const reserved = held.length - received.filter((r) => r.status === "accepted").length;
  if (!row) return yield* deny("Workload unknown.");
  return {
    busy: row.busy + (remote?.busy ?? 0) + (starting.get(sql)?.get(state.logicalId) ?? 0),
    rejected: received.filter((r) => r.status === "rejected").length,
    reserved,
    unconfirmed:
      state.plans?.filter(
        (p) =>
          p.status === "created" &&
          p.assignment?.attempted &&
          !received.some((r) => r.command_id === p.assignment?.command),
      ).length ?? 0,
  };
});
export const checkCapacity = Effect.fn("project.capacity")(function* (
  sql: SqlClient.SqlClient,
  state: ProjectOwnership,
  own?: ThreadId,
) {
  const limit = effectiveWorkerLimit(state);
  if (!limit) return yield* deny("New assignments are paused.");
  const { busy, reserved } = yield* workload(sql, state, own);
  if (busy + reserved >= limit)
    return yield* deny("Project workload limit reached. Wait for an active worker to finish.");
});
export const projectPolicy = Effect.fn("project.policy")(function* (
  sql: SqlClient.SqlClient,
  project: ProjectId,
) {
  const [row] = yield* sql<{
    record: string;
  }>`SELECT o.record FROM project_ownership o JOIN project_ownership_members m USING(logical_id) WHERE m.project_id=${project}`;
  return row ? yield* decode(row.record) : undefined;
});

// Follow creation authority, never visual grouping, references or a moved board row.
export function permissionDescendants(
  state: ProjectOwnership,
  root: ThreadId,
  rows: readonly { id: ThreadId; parent: ThreadId | null; managed: number }[],
) {
  const parentByTopic = new Map(
    state.plans?.filter((p) => p.initialMode !== undefined).map((p) => [p.id, p.coordinator]),
  );
  const children = new Map<ThreadId, ThreadId[]>();
  for (const row of rows) {
    const parent = row.parent ?? parentByTopic.get(row.id);
    if (!parent || row.managed) continue;
    const siblings = children.get(parent) ?? [];
    siblings.push(row.id);
    children.set(parent, siblings);
  }
  const visited = new Set([root]);
  for (const id of visited) {
    for (const child of children.get(id) ?? []) visited.add(child);
  }
  visited.delete(root);
  return [...visited];
}

export const readPermissionDescendants = Effect.fn("project.permissionDescendants")(function* (
  sql: SqlClient.SqlClient,
  project: ProjectId,
  root: ThreadId,
) {
  const state = yield* projectPolicy(sql, project);
  if (!state || state.pending || state.owner !== project) return [];
  const rows = yield* sql<{ id: ThreadId; parent: ThreadId | null; managed: number }>`
    SELECT thread_id AS id,
      CASE WHEN json_extract(payload_json,'$.lineage.relationshipToParent')='subagent'
        THEN json_extract(payload_json,'$.lineage.parentThreadId') END AS parent,
      CASE WHEN json_extract(payload_json,'$.creationSource')='provider'
        OR coalesce(json_extract(payload_json,'$.handoff.state'),'failed')!='failed'
        THEN 1 ELSE 0 END AS managed
    FROM orchestration_v2_projection_threads
    WHERE ${sql.in("project_id", state.members)} AND deleted_at IS NULL`;
  return permissionDescendants(state, root, rows);
});

export function initialMode(state: ProjectOwnership, parent: RuntimeMode): RuntimeMode {
  const { initial = "approval-required", maximum = "approval-required" } =
    state.permissionDefaults ?? {};
  const preference = initial === "inherit" ? parent : initial;
  const requested = isRuntimeModeAbove(preference, maximum) ? maximum : preference;
  return isRuntimeModeAbove(requested, parent) ? parent : requested;
}
export const checkAgent = Effect.fn("project.checkAgent")(function* (
  sql: SqlClient.SqlClient,
  project: ProjectId,
  thread: ThreadId,
  mode?: string,
  question?: ThreadId,
  target?: ThreadId,
) {
  const state = yield* projectPolicy(sql, project);
  if (!state) return;
  const maximum = state.permissionDefaults?.maximum ?? "approval-required";
  const policy = state.capacity?.agents ?? "off";
  if (
    state.pending ||
    state.owner !== project ||
    !state.coordinator?.ready ||
    (!question &&
      (!isMode(mode) ||
        isRuntimeModeAbove(mode, maximum) ||
        state.capacity?.manual ||
        policy === "off" ||
        !(
          thread === state.coordinator.threadId ||
          (policy === "topics" && state.topics?.rows.some((t) => t.id === thread && t.kind))
        )))
  )
    return yield* deny(
      "Use an approved project plan or enable supervised delegation for this role.",
    );
  const parent = yield* sql<{
    runtime_mode: string;
  }>`SELECT runtime_mode FROM orchestration_v2_projection_threads WHERE thread_id=${thread} AND project_id=${project} AND deleted_at IS NULL AND archived_at IS NULL AND json_extract(payload_json,'$.pendingRestriction') IS NULL AND coalesce(json_extract(payload_json,'$.queueControl.paused'),0)=0 AND coalesce(json_extract(payload_json,'$.handoff.state'),'failed')='failed'`;
  if (!parent.length) return yield* deny("The supervisor is paused or unavailable.");
  if (
    !question &&
    isMode(mode) &&
    (!isMode(parent[0]?.runtime_mode) || isRuntimeModeAbove(mode, parent[0].runtime_mode))
  )
    return yield* deny("A delegate cannot exceed its supervisor’s permissions.");
  if (!question && target && thread !== target) {
    const topic = state.topics?.rows.find((row) => row.kind && row.id === target);
    const plan = state.plans?.find((p) => p.id === target);
    if (
      plan?.approval?.maximumMode &&
      isMode(mode) &&
      isRuntimeModeAbove(mode, plan.approval.maximumMode)
    )
      return yield* deny("Review the increased permissions before dispatch.");
    if (topic)
      yield* checkPrerequisites(
        sql,
        state,
        [...new Set([...topic.dependsOn, ...(plan?.dependsOn ?? [])])],
        target,
      );
  }
  // A verified parent question to the coordinator does not occupy a worker slot.
  if (question === state.coordinator.threadId && state.capacity?.limit !== 0) return;
  yield* checkCapacity(sql, state);
});

// Unsupervised launches and schedules cannot reserve an authorized project worker.
export const checkUnmanagedTarget = Effect.fn("project.checkUnmanagedTarget")(function* (
  sql: SqlClient.SqlClient,
  project: ProjectId,
) {
  const records =
    yield* sql`SELECT project_id FROM project_ownership_members WHERE project_id=${project} LIMIT 1`;
  if (records.length) return yield* deny("Registered projects require a supervised assignment.");
});
