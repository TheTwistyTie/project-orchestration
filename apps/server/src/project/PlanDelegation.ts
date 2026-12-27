import { modelSelectionsEqual } from "@t3tools/shared/model";
import { RuntimeMode, isRuntimeModeAbove, ModelSelection } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
const isMode = Schema.is(RuntimeMode);
const decodeModel = Schema.decodeUnknownEffect(Schema.fromJsonString(ModelSelection));
import { evaluateObjectives, releasedEdges } from "./ProjectObjectives.ts";
import { oversight } from "./ProjectOversight.ts";
import {
  CommandId,
  MessageId,
  type ProjectOwnership,
  type ProjectPlan,
  type OrchestrationV2ServerCommand,
  ProjectOwnershipError,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
export type PlanMessage = Extract<OrchestrationV2ServerCommand, { type: "message.dispatch" }>;
const fail = (message: string) => new ProjectOwnershipError({ message });
export const delegatePlan = Effect.fn("project.delegatePlan")(function* (
  sql: SqlClient.SqlClient,
  state: ProjectOwnership,
  item: ProjectPlan,
  original?: ReturnType<typeof import("./ProjectKnowledge.ts").initialBrief>,
) {
  const row = state.topics?.rows.find((t) => t.id === item.id);
  if (
    !item.approval ||
    item.status !== "created" ||
    !row ||
    row.kind !== item.kind ||
    row.priority !== item.priority ||
    row.parent ||
    (row.supervisor && row.supervisor !== item.coordinator) ||
    state.pending ||
    !state.coordinator?.ready ||
    state.coordinator.threadId !== item.coordinator
  )
    return yield* fail("Review changes to the topic before assigning work.");
  if (
    row.dependsOn.length !== (item.dependsOn ?? []).length ||
    row.dependsOn.some((id) => !item.dependsOn?.includes(id))
  )
    return yield* fail("Dependencies changed. Review the plan again.");
  yield* checkPrerequisites(sql, state, row.dependsOn, item.id);
  const mode = item.initialMode ?? "approval-required";
  if (isRuntimeModeAbove(mode, state.permissionDefaults?.maximum ?? "approval-required"))
    return yield* fail("This topic exceeds the project delegation limit.");
  const targets =
    yield* sql`SELECT thread_id,runtime_mode FROM orchestration_v2_projection_threads WHERE thread_id IN (${item.coordinator},${item.id}) AND project_id=${state.owner} AND deleted_at IS NULL AND archived_at IS NULL AND json_extract(payload_json,'$.pendingRestriction') IS NULL AND coalesce(json_extract(payload_json,'$.queueControl.paused'),0)=0 AND coalesce(json_extract(payload_json,'$.handoff.state'),'failed')='failed' AND (thread_id=${item.coordinator} OR (json_extract(payload_json,'$.branch') IS NULL AND json_extract(payload_json,'$.worktreePath') IS NULL AND runtime_mode=${mode} AND coalesce(json_extract(payload_json,'$.permissionRevision'),0)=0 AND json_extract(payload_json,'$.guestShare') IS NULL))`;
  const parentMode = targets.find((t) => t.thread_id === item.coordinator)?.runtime_mode;
  if (targets.length !== 2 || !isMode(parentMode) || isRuntimeModeAbove(mode, parentMode))
    return yield* fail(
      "Check the coordinator and topic permissions, availability and queue status.",
    );
  const [target] = yield* sql<{
    model: string | null;
  }>`SELECT json_extract(payload_json,'$.modelSelection') model FROM orchestration_v2_projection_threads WHERE thread_id=${item.id}`;
  if (
    !target?.model ||
    !modelSelectionsEqual(yield* decodeModel(target.model), item.modelSelection)
  )
    return yield* fail("Restore the approved model before starting.");
  const id = item.assignment?.command ?? "plan-start:" + item.id;
  const command: PlanMessage = {
    type: "message.dispatch",
    threadId: item.id,
    commandId: CommandId.make(id),
    messageId: MessageId.make(id),
    modelSelection: item.modelSelection,
    text:
      "Approved project objective. Follow the current permission and approval rules.\n\n" +
      item.objective +
      (original
        ? "\n\nOriginal project brief for reference only. The approved objective limits scope.\n" +
          original.text
        : "") +
      "\n\nFor project questions, use t3_thread_send with projectQuestion true, mode queue, a stable clientRequestId, and supervisor threadId " +
      item.coordinator +
      ". Do not bypass native approvals.",
    attachments: original?.attachments ?? [],
    ...(original?.context ? { context: original.context } : {}),
    createdBy: "user",
    creationSource: "web",
    dispatchMode: { type: "start_immediately" },
  };
  return command;
});

// A settled display label is not completion evidence. Recheck every edge at submission.
export const checkPrerequisites = Effect.fn("project.checkPrerequisites")(function* (
  sql: SqlClient.SqlClient,
  state: ProjectOwnership,
  ids: readonly ProjectPlan["id"][],
  target?: ProjectPlan["id"],
) {
  if (!ids.length) return;
  const accepted = new Set(
    evaluateObjectives(state, yield* oversight(sql, state))
      .filter((t) => t.accepted)
      .map((t) => t.id),
  );
  const released = target ? releasedEdges(state, target) : new Set<string>();
  if (ids.some((id) => !released.has(id) && !accepted.has(id)))
    return yield* fail(
      "A prerequisite needs current, explicit objective acceptance. Review its dependencies.",
    );
});
