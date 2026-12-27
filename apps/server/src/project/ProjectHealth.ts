import type { ProjectOwnership, ProjectQueueSnapshot } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import { effectiveWorkerLimit } from "@t3tools/shared/projectCoordinator";
import { evaluateObjectives } from "./ProjectObjectives.ts";
import type { oversight } from "./ProjectOversight.ts";
import { workload } from "./ProjectCapacity.ts";

const idleGraceMs = 90_000;
type Signals = Effect.Success<ReturnType<typeof oversight>>;
type Health = ProjectQueueSnapshot["health"];
export const projectHealth = Effect.fn("project.health")(function* (
  sql: SqlClient.SqlClient,
  state: ProjectOwnership,
  signals: Signals,
  now: number,
): Effect.fn.Return<
  Health,
  import("effect/sql/SqlError").SqlError | import("@t3tools/contracts").ProjectOwnershipError
> {
  const parent = state.coordinator;
  if (!parent?.ready || state.pending || state.members.length !== 1) return;
  const plans = state.plans?.filter((p) => p.coordinator === parent.threadId && p.approval) ?? [];
  const lead = signals.find((t) => t.id === parent.threadId);
  if (!lead || lead.archived) return;
  if (
    state.outline ||
    state.plans?.some((p) => p.status === "proposed") ||
    signals.some((s) => s.issues.some((i) => ["Decision pending", "Human question"].includes(i)))
  )
    return { status: "Waiting for you" };
  if (!plans.length) return;
  const objectives = evaluateObjectives(state, signals);
  const unfinished = plans.filter((p) => !objectives.some((o) => o.id === p.id && o.accepted));
  if (!unfinished.length) return { status: "Complete" };
  if (
    state.capacity?.manual ||
    !effectiveWorkerLimit(state) ||
    !state.capacity?.agents ||
    state.capacity.agents === "off" ||
    signals.some((t) => t.issues.includes("Paused"))
  )
    return { status: "Paused" };
  if (
    signals.some(
      (t) =>
        t.nativeActive ||
        t.remoteActive ||
        t.issues.includes("In progress") ||
        (t.issues.includes("Queued") && !t.issues.includes("Blocked queue")),
    )
  ) {
    // A stale worker is a reason to investigate, never to duplicate its assignment.
    if (lead.status === "completed" && !lead.issues.length && !lead.childBlocked) {
      const [stale] = yield* sql<{
        id: string;
      }>`SELECT r.run_id id FROM orchestration_v2_projection_runs r JOIN orchestration_v2_projection_threads t USING(thread_id)
      WHERE t.project_id=${state.owner} AND t.deleted_at IS NULL AND t.archived_at IS NULL AND r.status='running'
      AND r.thread_id!=${parent.threadId} AND unixepoch(r.requested_at)<${Math.floor(now / 1000) - 1200}
      AND NOT EXISTS(SELECT 1 FROM orchestration_v2_projection_turn_items i WHERE i.run_id=r.run_id AND unixepoch(i.updated_at)>=${Math.floor(now / 1000) - 1200}) ORDER BY r.requested_at LIMIT 1`.pipe(
        Effect.orElseSucceed(() => []),
      );
      if (stale) {
        const key = "project-recovery:" + parent.threadId + ":stale:" + stale.id;
        const seen =
          yield* sql`SELECT 1 FROM orchestration_command_receipts WHERE command_id=${key}`;
        return { status: "Blocked", alert: key, recover: !seen.length };
      }
    }
    return { status: "Working" };
  }
  const load = yield* workload(sql, state);
  const review = objectives.some((o) => o.canAccept);
  const ready = unfinished.some(
    (p) => p.status === "approved" || objectives.some((o) => o.id === p.id && o.ready),
  );
  const blocked =
    (!ready && !review) ||
    load.reserved > 0 ||
    load.busy > 0 ||
    load.unconfirmed > 0 ||
    signals.some(
      (t) => !t.archived && (t.issues.length || t.childBlocked || t.status === "rolled_back"),
    ) ||
    lead.status !== "completed";
  const status = blocked ? "Blocked" : review ? "Waiting for review" : "Working";
  const [latest] = yield* sql<{
    last: number | null;
  }>`SELECT max(unixepoch(coalesce(r.completed_at,r.requested_at))) last FROM orchestration_v2_projection_runs r JOIN orchestration_v2_projection_threads t USING(thread_id) WHERE t.project_id=${state.owner} AND t.deleted_at IS NULL`;
  const approvedAt = Math.max(...plans.map((p) => Date.parse(p.approval!.at)));
  if (
    !latest?.last ||
    !Number.isFinite(approvedAt) ||
    now - Math.max(latest.last * 1000, approvedAt) < idleGraceMs
  )
    return { status };
  // Exclude coordinator-only turns so an unsuccessful recovery cannot wake itself.
  const [progress] = yield* sql<{
    seq: string;
  }>`SELECT r.run_id seq FROM orchestration_v2_projection_runs r WHERE ${sql.in(
    "r.thread_id",
    plans.map((p) => p.id),
  )} ORDER BY r.requested_at DESC,r.run_id DESC LIMIT 1`;
  const key =
    "project-recovery:" +
    parent.threadId +
    ":" +
    Math.max(...plans.map((p) => p.approval!.revision)) +
    ":" +
    (progress?.seq ?? "initial");
  const seen = yield* sql`SELECT 1 FROM orchestration_command_receipts WHERE command_id=${key}`;
  return {
    status: blocked || seen.length ? "Blocked" : review ? "Waiting for review" : "Blocked",
    alert: key,
    recover: !blocked && !seen.length,
  };
});
