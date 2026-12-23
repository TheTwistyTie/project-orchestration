import type { ProjectQueueSnapshot } from "@t3tools/contracts";
import { msg } from "gt-react";
import type { MessageResolver } from "./i18n/messages";

export type OversightRow = NonNullable<ProjectQueueSnapshot["oversight"]>[number];

/** 0 needs a person, 1 failed, 2 is held up, 3 is ordinary progress. */
export function issueUrgency(issues: readonly string[]) {
  if (issues.some((i) => i === "Decision pending" || i === "Human question")) return 0;
  if (issues.some((i) => /failed|unavailable|interrupted|cancelled/i.test(i))) return 1;
  return issues.some((i) => !["In progress", "Queued", "Blocked by prerequisite"].includes(i))
    ? 2
    : 3;
}

const known = new Map([
  ["Decision pending", msg("Needs your decision")],
  ["Human question", msg("Has a question for you")],
  ["Parent question", msg("Has a question for its supervisor")],
  ["Question from unavailable thread", msg("Question from an unavailable thread")],
  ["Paused", msg("Queue paused")],
  ["Restricted", msg("Access change or handoff pending")],
  ["failed", msg("Last run failed")],
  ["interrupted", msg("Last run was interrupted")],
  ["cancelled", msg("Last run was cancelled")],
  ["Child unavailable", msg("A subagent is unavailable")],
  ["Unresolved child", msg("A child thread needs attention")],
  ["Blocked queue", msg("Queued messages are held")],
  ["Blocked by prerequisite", msg("Waiting on a prerequisite")],
]);

/** The row's status already says when work is running or queued. */
export function issueSummary(issues: readonly string[], resolve: MessageResolver) {
  return issues
    .filter((i) => i !== "In progress" && i !== "Queued")
    .map((i) => {
      const text = known.get(i);
      return text ? resolve(text) : i;
    })
    .join(", ");
}
