import type { MessageResolver } from "./i18n/messages";
import { expect, it } from "vite-plus/test";
import { issueSummary, issueUrgency } from "./projectAttention";

it("prioritizes human requests ahead of failures, holds and ordinary progress", () => {
  const question = issueUrgency(["failed", "Human question"]);
  expect(issueUrgency(["Decision pending"])).toBe(question);
  const failure = issueUrgency(["Blocked queue", "Child unavailable"]);
  const hold = issueUrgency(["Restricted"]);
  expect(question).toBeLessThan(failure);
  expect(failure).toBeLessThan(hold);
  expect(hold).toBeLessThan(issueUrgency(["Queued", "In progress"]));
});

it("keeps unknown host warnings and suppresses repeated progress labels", () => {
  const resolve = (() => "Needs your decision") as MessageResolver;
  expect(issueSummary(["In progress", "Queued"], resolve)).toBe("");
  expect(issueSummary(["Queued", "Decision pending", "New host warning"], resolve)).toBe(
    "Needs your decision, New host warning",
  );
});
