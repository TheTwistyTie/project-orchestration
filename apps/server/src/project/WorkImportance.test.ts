import { ThreadId, type TopicRow } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { workImportance } from "./WorkImportance.ts";
const topic = (id: string, priority: TopicRow["priority"], parent?: string): TopicRow => ({
  id: ThreadId.make(id),
  kind: "persistent",
  parent: parent ? ThreadId.make(parent) : null,
  priority,
  supervisor: null,
  references: [],
  dependsOn: [],
});
const done = (id: string) => ({ id, status: "completed", childBlocked: false, issues: [] });
const worker = (
  id: string,
  child: string | null,
  importance: TopicRow["priority"] | null,
  status = "running",
) => ({ id, child, importance, status });
it("uses the highest running rating even below the original level and drops completed workers", () => {
  const topics = [topic("parent", 2)];
  const high = worker("parent", "high", 3),
    low = worker("parent", "low", 5);
  const rows = [done("parent"), done("high"), done("low")];
  expect(workImportance(topics, rows, [low, high]).get("parent")).toBe(3);
  const after = workImportance(topics, rows, [low, { ...high, status: "completed" }]);
  expect(after.get("parent")).toBe(5);
  expect(after.get("high")).toBeNull();
  expect(workImportance(topics, rows, []).get("parent")).toBeNull();
});
it("rolls up nested remote work and prioritizes running work over pending work", () => {
  const topics = [topic("root", 5), topic("branch", 4, "root")];
  const work = [worker("branch", null, 2, "pending"), worker("branch", null, 3)];
  expect(workImportance(topics, [], work).get("root")).toBe(3);
  expect(workImportance(topics, [], [worker("branch", null, 2)]).get("root")).toBe(2);
  expect(workImportance(topics, [], [worker("branch", null, null)]).get("root")).toBe(4);
});
it("keeps unfinished work rated and restores the planned rating when work resumes", () => {
  const topics = [topic("a", 3)];
  for (const row of [
    { ...done("a"), status: "queued" },
    { ...done("a"), status: "running" },
    { ...done("a"), issues: ["Decision pending"] },
    { ...done("a"), childBlocked: true },
  ])
    expect(workImportance(topics, [row], []).get("a")).toBe(3);
});
