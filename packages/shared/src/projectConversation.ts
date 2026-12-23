import { sha256 } from "@noble/hashes/sha2";
import type {
  OrchestrationV2ProjectedTurnItem as Row,
  OrchestrationV2TurnItem as Item,
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
  ThreadId,
  RunId,
  MessageId,
} from "@t3tools/contracts";
import { htmlRenderFromToolItem, sentMessageFromToolItem } from "./toolOutput.ts";

export type ActivityGroup = "all" | "user" | "agents" | "tools" | "approvals" | "errors";
type Origin = Pick<
  OrchestrationV2ConversationMessage,
  | "createdBy"
  | "creationSource"
  | "scheduledTaskId"
  | "senderThreadId"
  | "linkedSender"
  | "idleCompaction"
  | "workflowScript"
>;
export function isHumanPrompt(origin: Origin) {
  return (
    origin.createdBy === "user" &&
    (origin.creationSource === "web" || origin.creationSource === "mobile") &&
    !origin.scheduledTaskId &&
    !origin.senderThreadId &&
    !origin.linkedSender &&
    !origin.idleCompaction &&
    !origin.workflowScript
  );
}
export type ConversationSource = {
  readonly threadId: ThreadId;
  readonly runs: ReadonlyArray<
    Pick<OrchestrationV2Run, "id" | "userMessageId" | "providerThreadId">
  >;
  readonly messages: ReadonlyArray<
    Pick<
      OrchestrationV2ConversationMessage,
      "id" | "role" | "threadId" | "projectAudience" | "notification" | "delegatedCompletion"
    > &
      Origin
  >;
};
export function activityGroup(item: Item): Exclude<ActivityGroup, "all"> {
  switch (item.type) {
    case "user_message":
      return isHumanPrompt(item) ? "user" : "agents";
    case "approval_request":
    case "user_input_request":
      return "approvals";
    case "error":
      return "errors";
    case "command_execution":
    case "file_change":
    case "web_search":
    case "file_search":
    case "dynamic_tool":
    case "checkpoint":
      return "tools";
    default:
      return "agents";
  }
}
export function operationalRows(rows: readonly Row[], group: ActivityGroup) {
  return rows.filter(
    ({ item }) =>
      item.type !== "reasoning" &&
      (group === "all" ||
        activityGroup(item) === group ||
        (group === "errors" &&
          (item.status === "failed" ||
            (item.type === "command_execution" && item.outputIndicatesFailure)))),
  );
}

// Identify a reply by the message that started the run. A steer in the middle of
// an agent-initiated run must not make that run's internal replies public.
export function directConversationRows(rows: readonly Row[], source: ConversationSource) {
  const origins = new Map<MessageId, boolean>();
  const starts = new Map<RunId, MessageId>();
  // TopicDelivery queues a private system notice. Its coordinator's final report
  // has a different audience from the notice and any intermediate exchanges.
  const reports = new Set<MessageId>();
  const runs = new Map(source.runs.map((run) => [run.id, run]));
  for (const message of source.messages) {
    if (message.role !== "user") continue;
    if (
      message.threadId === source.threadId &&
      ((message.id.startsWith("project-report:") && message.senderThreadId) ||
        (message.id.startsWith("project-approval:") && !message.senderThreadId)) &&
      message.createdBy === "agent" &&
      message.creationSource === "server" &&
      message.notification?.source.kind === "system" &&
      !message.linkedSender &&
      !message.delegatedCompletion &&
      !message.scheduledTaskId &&
      !message.workflowScript &&
      !message.idleCompaction
    )
      reports.add(message.id);
    origins.set(
      message.id,
      message.threadId === source.threadId &&
        message.projectAudience?.audience !== "operational" &&
        !message.notification &&
        !message.delegatedCompletion &&
        isHumanPrompt(message),
    );
  }
  for (const { item, sourceThreadId } of rows) {
    if (sourceThreadId !== source.threadId || item.threadId !== source.threadId) continue;
    // A paged timeline may have the notification row without its message body.
    if (
      item.type === "notification" &&
      item.runId &&
      item.source.kind === "system" &&
      !item.parentItemId
    ) {
      const id = runs.get(item.runId)?.userMessageId;
      if (
        (id?.startsWith("project-report:") || id?.startsWith("project-approval:")) &&
        !origins.has(id)
      )
        reports.add(id);
    }
    if (item.type !== "user_message") continue;
    if (!origins.has(item.messageId)) origins.set(item.messageId, isHumanPrompt(item));
    if (item.runId && (item.inputIntent === "turn_start" || item.inputIntent === "queued_turn"))
      starts.set(item.runId, item.messageId);
  }
  return rows.filter(({ item, sourceThreadId, projectAudience }) => {
    if (sourceThreadId !== source.threadId || item.threadId !== source.threadId) return false;
    if (projectAudience?.audience === "operational") return false;
    // The native pending approvals footer stays actionable regardless of who initiated work.
    if (item.type === "user_input_request") return true;
    if (item.type === "user_message")
      return isHumanPrompt(item) && origins.get(item.messageId) === true;
    if (item.parentItemId) return false;
    // A coordinator can explicitly address the human even during an agent-initiated turn.
    if (
      item.type === "dynamic_tool" &&
      item.status === "completed" &&
      sentMessageFromToolItem(item) !== undefined
    )
      return true;
    if (projectAudience?.audience === "user") {
      return (
        item.type === "assistant_message" ||
        item.type === "proposed_plan" ||
        (item.type === "dynamic_tool" &&
          item.status === "completed" &&
          htmlRenderFromToolItem(item) !== undefined)
      );
    }
    if (!item.runId) return false;
    const run = runs.get(item.runId);
    const origin = run?.userMessageId ?? starts.get(item.runId);
    if (!origin) return false;
    if (
      run?.providerThreadId &&
      item.providerThreadId &&
      run.providerThreadId !== item.providerThreadId
    )
      return false;
    if (reports.has(origin)) {
      return (
        item.type === "assistant_message" &&
        item.phase === "final_answer" &&
        item.status === "completed" &&
        !item.streaming &&
        item.delivery !== "async"
      );
    }
    if (!origins.get(origin)) return false;
    switch (item.type) {
      case "assistant_message":
      case "proposed_plan":
        return true;
      case "dynamic_tool":
        return item.status === "completed" && htmlRenderFromToolItem(item) !== undefined;
      default:
        return false;
    }
  });
}

export function briefDigest(content: unknown) {
  return Array.from(sha256(new TextEncoder().encode(JSON.stringify(content))), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
