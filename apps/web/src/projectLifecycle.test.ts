import { describe, it, expect } from "vite-plus/test";
import type { EnvironmentThreadShell as Thread } from "@t3tools/client-runtime/state/models";
import {
  importEvidence,
  unresolvedEvidence,
  conversationState,
  classifyProject,
} from "./projectLifecycle";

function shell(id: string, extra: Record<string, unknown> = {}): Thread {
  return {
    id,
    environmentId: "a",
    pendingBackgroundTasks: [],
    visibleItemCount: 3,
    source: { historyOrigin: "v1_import" },
    ...extra,
  } as unknown as Thread;
}
describe("project conversation lifecycle", () => {
  it("settles historical copies without certifying task success", () => {
    expect(
      conversationState(shell("regular", { latestRun: { status: "completed" }, source: {} }), true),
    ).toBe("idle");
    expect(
      conversationState(
        shell("manual", { settledOverride: "active", latestRun: { status: "interrupted" } }),
        true,
      ),
    ).toBe("review");
    expect(conversationState(shell("import", { latestUserMessageAt: "2026-01-01" }), true)).toBe(
      "review",
    );
    expect(conversationState(shell("old"), true)).toBe("settled");
    expect(conversationState(shell("old", { settledOverride: "active" }), true)).toBe("idle");
    expect(conversationState(shell("old"), false)).toBe("offline");
    expect(conversationState(shell("unknown", { source: {} }), true)).toBe("review");
    expect(conversationState(shell("empty", { source: {}, visibleItemCount: 0 }), true)).toBe(
      "idle",
    );
  });
  it("keeps outstanding work visible despite settlement", () => {
    for (const extra of [
      { hasPendingApprovals: true },
      { hasPendingUserInput: true },
      { hasActionableProposedPlan: true },

      { runtime: { status: "queued" } },
      { pendingGuestMessageCount: 1 },
      { pendingBackgroundTasks: [{}] },
      { goal: { status: "paused" } },
      { runningSubagentCount: 1 },
    ]) {
      expect(
        conversationState(shell("new", { settledOverride: "settled", ...extra }), true),
      ).not.toBe("settled");
    }
  });
  it("keeps failures visible until a manual settlement and never suppresses a new request", () => {
    const failure = shell("failed", { runtime: { status: "failed" } });
    expect(conversationState(failure, true)).toBe("active");
    expect(conversationState({ ...failure, settledOverride: "settled" }, true)).toBe("settled");
    expect(
      conversationState(
        { ...failure, settledOverride: "settled", hasPendingApprovals: true },
        true,
      ),
    ).toBe("active");
  });
  it("retains parent context without crossing device boundaries", () => {
    const parent = shell("p"),
      other = shell("p", { environmentId: "b" });
    const lineage = (parentThreadId: string) => ({
      relationshipToParent: "subagent",
      parentThreadId,
    });
    const child = shell("c", { lineage: lineage("p") }),
      leaf = shell("l", { lineage: lineage("c"), hasPendingApprovals: true });
    const result = classifyProject(
      [parent, other, child, leaf],
      [parent.environmentId, other.environmentId],
      null,
    );
    expect(result.get(parent)).toBe("descendant");
    expect(result.get(child)).toBe("descendant");
    expect(result.get(other)).toBe("settled");
  });
});

it("keeps unsettled objectives, blockers and missing children out of bulk history", () => {
  const t = shell("a", { settledOverride: "settled" });
  const snapshot = {
    rows: [],
    at: 0,
    objectives: [{ id: "a", accepted: false, ready: true, blockers: ["b"] }],
    oversight: [{ id: "c", childBlocked: true, issues: [] }],
  };
  const signals = unresolvedEvidence(
    snapshot as unknown as Parameters<typeof unresolvedEvidence>[0],
  );
  expect([...signals].sort()).toEqual(["a", "b", "c"]);
  expect(importEvidence(t, "descendant", true)).toBe("blocked");
  expect(importEvidence(t, "settled", true)).toBe("history");
  expect(importEvidence(t, "offline", true)).toBe("offline");
  expect(importEvidence(shell("normal", { source: {} }), "settled", true)).toBeNull();
});

it("separates accepted objectives from failed children and unverified evidence", () => {
  const t = shell("p", { settledOverride: "settled" });
  const state = { registry: "a" } as unknown as Parameters<typeof classifyProject>[2];
  const snapshot = {
    rows: [],
    at: 0,
    objectives: [{ id: "p", accepted: true, ready: false, blockers: [] }],
    oversight: [{ id: "child", issues: [], failures: [{}] }],
  };
  const signals = unresolvedEvidence(
    snapshot as unknown as Parameters<typeof unresolvedEvidence>[0],
  );
  expect([...signals]).toEqual(["child"]);
  const status = classifyProject([t], [t.environmentId], state, signals).get(t);
  expect(importEvidence(t, status, true)).toBe("history");
  expect(importEvidence(t, status, false)).toBe("unknown");
});
