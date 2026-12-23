import { it, expect } from "vite-plus/test";
import { type ProjectOwnership, ThreadId } from "@t3tools/contracts";
import { evaluateObjectives } from "./ProjectObjectives.ts";
it("checks a 1254-topic chain, newer prerequisite evidence, missing vertices and cycles", () => {
  const rows = Array.from({ length: 1254 }, (_, i) => ({
    id: ThreadId.make("t" + i),
    kind: "task",
    dependsOn: i ? [ThreadId.make("t" + (i - 1))] : [],
  }));
  const signals = rows.map((r) => ({
    id: r.id,
    status: "completed",
    run: r.id,
    archived: false,
    issues: [],
  }));
  const objectives = rows.map((r, i) => ({
    id: r.id,
    run: r.id,
    dependencies: r.dependsOn,
    accepted: true,
    revision: i,
  }));
  const state = { topics: { rows }, objectives } as unknown as ProjectOwnership;
  const count = () => evaluateObjectives(state, signals).filter((t) => t.accepted).length;
  expect(count()).toBe(1254);
  expect(
    evaluateObjectives(
      state,
      signals.map((r, i) => (i === 0 ? { ...r, reviewRevision: 1 } : r)),
    ).some((t) => t.accepted),
  ).toBe(false);
  signals[0]!.archived = true;
  expect(count()).toBe(1254);
  objectives[0]!.revision = 2000;
  expect(count()).toBe(1);
  rows[0]!.dependsOn = [ThreadId.make("missing")];
  expect(count()).toBe(0);
  rows[0]!.dependsOn = [rows.at(-1)!.id];
  expect(count()).toBe(0);
});
