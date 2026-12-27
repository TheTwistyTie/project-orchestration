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
import { testScope } from "./Delivery.ts";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import { projectRecipient } from "@t3tools/shared/projectTopics";

export function projectSupervisor(state: ProjectOwnership | undefined, id: ThreadId) {
  return (
    !!state?.coordinator?.ready &&
    (state.coordinator.threadId === id ||
      !!state.topics?.rows.some((row) => row.id === id && row.kind))
  );
}

export type TopicNotice = Extract<OrchestrationV2ServerCommand, { type: "message.dispatch" }>;
/** Queue only after the approval transaction commits. Retries reuse the receipt. */
export function approvalNotice(state: ProjectOwnership, id: ThreadId): TopicNotice | undefined {
  const parent = state.coordinator;
  const plan = state.plans?.find((p) => p.id === id && p.status === "approved");
  if (
    !parent?.ready ||
    !plan?.approval ||
    plan.coordinator !== parent.threadId ||
    state.pending ||
    state.capacity?.manual ||
    plan.brief
  )
    return;
  const key = "project-approval:" + parent.threadId + ":" + plan.approval.revision;
  return {
    type: "message.dispatch",
    commandId: CommandId.make(key),
    messageId: MessageId.make(key),
    threadId: parent.threadId,
    text: "Project plan approval recorded. Use t3_project_topic list to check current approved scope. Create approved topics in dependency order. Check prior deliveries and goals, dispatch independent ready work within delegation, permissions and capacity rules, then end your turn. Recheck blocked work on completion. No further chat confirmation is needed. Never assume new scope is approved.",
    notification: {
      source: { kind: "system" },
      outcome: "unknown",
      summary: "Project plan approved",
    },
    attachments: [],
    createdBy: "agent",
    creationSource: "server",
    dispatchMode: { type: "queue_after_active" },
    explicitQueue: true,
  };
}
/** Include reviewer continuations but never echo a supervisor report. */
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
    author: string | null;
    message: string;
    delegated: number;
  }>`
 SELECT t.project_id project,i.type='notification' delegated,json_extract(i.payload_json,'$.createdBy') author,json_extract(i.payload_json,'$.senderThreadId') sender,coalesce(json_extract(i.payload_json,'$.messageId'),${run.userMessageId}) message
 FROM orchestration_v2_projection_threads t JOIN project_ownership_members m ON m.project_id=t.project_id
 JOIN orchestration_v2_projection_turn_items i ON i.thread_id=t.thread_id AND i.run_id=${run.id} WHERE t.thread_id=${run.threadId} AND (
 (i.type='user_message' AND json_extract(i.payload_json,'$.messageId')=${run.userMessageId})
 OR (i.type='notification' AND json_extract(i.payload_json,'$.source.kind')='delegated_task'
 AND json_extract(i.payload_json,'$.id')=${"turn-item:message:" + encodeURIComponent(run.userMessageId)})) LIMIT 1`;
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
    !row.delegated &&
    row.sender !== parent &&
    !(row.sender === null && row.author === "user") &&
    !(plan && plan.coordinator === parent && plan.assignment?.command === row.message)
  )
    return;
  const changes = yield* sql<{
    path: string;
  }>`SELECT DISTINCT json_extract(payload_json,'$.fileName') path FROM orchestration_v2_projection_turn_items WHERE run_id=${run.id} AND thread_id=${run.threadId} AND type='file_change' AND json_type(payload_json,'$.fileName')='text' LIMIT 17`.pipe(
    Effect.orElseSucceed(() => []),
  );
  const verification = testScope(
    changes.map((c) => c.path),
    state.agentSettings?.delivery === "production",
  );
  const key = "project-report:" + run.id;
  const report = formatThreadLink(
    { environmentId: state.registry, threadId: run.threadId },
    "Full report",
  );
  const milestone =
    run.status !== "completed"
      ? ""
      : parent === state.coordinator.threadId
        ? `For a substantial result, use send_to_user before dispatching more work. Summarize the outcome, your review, tests and remaining limits in a few sentences. Include this exact link to the source thread: ${report}. Skip duplicate or routine updates. `
        : `Pass substantial results and this source link to the orchestrator in your own report: ${report}. `;
  return {
    type: "message.dispatch",
    commandId: CommandId.make(key),
    messageId: MessageId.make(key),
    threadId: parent,
    senderThreadId: run.threadId,
    text: `Project topic ${run.threadId} ended run ${run.id} with status ${run.status}. Read its result with t3_thread_read, review blockers and report what matters to the user. ${milestone}${verification} ${parent === state.coordinator.threadId && run.status === "completed" ? "Use t3_project_goal action goals. If the result fulfills the objective, mark it complete with action complete, id " + run.threadId + " and run " + run.id + ". After review, recheck approved dependencies and dispatch newly ready work within capacity. If incomplete, coordinate remaining work." : ""} Do not wait or poll. This notice grants no approvals.`,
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
