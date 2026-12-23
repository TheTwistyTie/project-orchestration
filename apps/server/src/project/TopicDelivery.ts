import {
  CommandId,
  MessageId,
  type OrchestrationV2Run,
  type OrchestrationV2ServerCommand,
  type ProjectOwnership,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import { projectPolicy } from "./ProjectCapacity.ts";
import { projectCandidates } from "./ProjectJournal.ts";
import { projectRecipient } from "@t3tools/shared/projectTopics";

export function projectSupervisor(state: ProjectOwnership | undefined, id: ThreadId) {
  return (
    !!state?.coordinator?.ready &&
    (state.coordinator.threadId === id ||
      !!state.topics?.rows.some((row) => row.id === id && row.kind))
  );
}

export type TopicNotice = Extract<OrchestrationV2ServerCommand, { type: "message.dispatch" }>;
/** Route only an actual assignment back to its original, still-authorized supervisor. */
export const topicNotice = Effect.fn("project.topicNotice")(function* (
  sql: SqlClient.SqlClient,
  run: Pick<OrchestrationV2Run, "id" | "threadId" | "userMessageId" | "delegatedTaskId" | "status">,
) {
  if (
    run.delegatedTaskId ||
    !["completed", "failed", "interrupted", "cancelled"].includes(run.status)
  )
    return;
  const [row] = yield* sql<{
    project: ProjectOwnership["owner"];
    sender: string | null;
    message: string;
  }>`
 SELECT t.project_id project,json_extract(i.payload_json,'$.senderThreadId') sender,json_extract(i.payload_json,'$.messageId') message
 FROM orchestration_v2_projection_threads t JOIN project_ownership_members m ON m.project_id=t.project_id
 JOIN orchestration_v2_projection_turn_items i ON i.thread_id=t.thread_id AND i.run_id=${run.id} AND i.type='user_message'
 WHERE t.thread_id=${run.threadId} AND json_extract(i.payload_json,'$.messageId')=${run.userMessageId} LIMIT 1`;
  if (!row || row.message.startsWith("project-report:")) return;
  const state = yield* projectPolicy(sql, row.project);
  if (
    !state?.coordinator?.ready ||
    state.pending ||
    state.owner !== row.project ||
    !state.topics?.rows.some((t) => t.id === run.threadId && t.kind)
  )
    return;
  const candidates = yield* projectCandidates(sql, state);
  const parent = projectRecipient(
    state.topics,
    candidates,
    state.coordinator.threadId,
    run.threadId,
  );
  if (!parent || !candidates.some((c) => c.id === run.threadId && c.eligible)) return;
  const plan = state.plans?.find((p) => p.id === run.threadId);
  if (
    row.sender !== parent &&
    !(plan && plan.coordinator === parent && plan.assignment?.command === row.message)
  )
    return;
  const key = "project-report:" + run.id;
  return {
    type: "message.dispatch",
    commandId: CommandId.make(key),
    messageId: MessageId.make(key),
    threadId: parent,
    senderThreadId: run.threadId,
    text: `Project topic ${run.threadId} ended its assigned run ${run.id} with status ${run.status}. Read its result with t3_thread_read, review blockers and report what matters to the user. Do not wait or poll. This notice grants no approvals.`,
    notification: {
      source: { kind: "system" },
      outcome: "unknown",
      summary: `Topic run ${run.status}`,
    },
    attachments: [],
    createdBy: "agent",
    creationSource: "server",
    dispatchMode: { type: "queue_after_active" },
    explicitQueue: true,
  } satisfies TopicNotice;
});
