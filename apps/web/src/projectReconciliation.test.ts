import type { JournalRecord, ProjectOwnership } from "@t3tools/contracts";
import {
  assignmentReview,
  compareProjects,
  combineActivity,
  independentBriefs,
} from "./projectReconciliation";
import { it, expect } from "vite-plus/test";
import { previewReconciliation, type ProjectChange } from "./projectReconciliation";
const a: ProjectChange = {
  origin: "gaming",
  id: "1",
  kind: "decision",
  subject: "layout",
  value: "columns",
};
const b = { ...a, origin: "mac" };
it("combines disconnected histories regardless of delivery order and drops repeated deliveries", () => {
  const c = { ...b, id: "2", kind: "branch" as const, subject: "new-branch" };
  const preview = previewReconciliation([a, b, c, b]);
  expect(preview).toEqual(previewReconciliation([c, a, b, a]));
  expect(preview.changes).toHaveLength(3);
  expect(preview.conflicts).toHaveLength(0);
});
it("keeps conflicting changes for review, including duplicate IDs with altered payloads", () => {
  const preview = previewReconciliation([a, { ...a, value: "tabs" }, { ...b, value: "stack" }]);
  expect(preview.changes).toHaveLength(3);
  expect(preview.conflicts).toHaveLength(2);
});
it("flags repeated tasks, branch collisions and uncertain external actions", () => {
  for (const kind of ["branch", "task", "external"] as const) {
    expect(
      previewReconciliation([
        { ...a, kind },
        { ...b, kind },
      ]).conflicts,
    ).toHaveLength(1);
  }
  expect(previewReconciliation([{ ...a, kind: "external" }]).conflicts).toHaveLength(1);
});

it("keeps independent decisions and authority separate until review", () => {
  const a = {
    registry: "win",
    logicalId: "x",
    members: ["p"],
    coordinator: { ready: true },
    decisionLog: [{ id: "d", statement: "A", rationale: "B" }],
    knowledge: [{ direction: "One" }],
  } as unknown as ProjectOwnership;
  const b = {
    ...a,
    registry: "mac",
    knowledge: [{ direction: "Two" }],
    decisionLog: [
      ...a.decisionLog!,
      { id: "r", statement: "A", rationale: "C" },
      { id: "t", statement: "T", rationale: "U" },
    ],
  } as unknown as ProjectOwnership;
  const result = compareProjects(a, b);
  expect(result.direction).toBe("review");
  expect(result.ownership).toBe(true);
  expect(result.decisions.map((d) => d.kind)).toEqual(["duplicate", "rationale", "review"]);
  const entry = {
    sequence: 1,
    id: "m",
    kind: "post",
    at: "2026-01-01",
    text: "one",
  } as JournalRecord;
  const history = combineActivity([
    {
      owner: a,
      rows: [entry, entry, { ...entry, text: "altered" }, { ...entry, path: [], kind: "ask" }],
    },
    { owner: b, rows: [entry] },
  ]);
  expect(history.events).toHaveLength(3);
  expect(history.conflicts).toHaveLength(1);
  expect(a.decisionLog).toHaveLength(1);
});

it("compares full replacement history without relying on device dates", () => {
  const project = (statements: string[]) =>
    ({
      members: [],
      decisionLog: statements.map((statement, i) => ({
        id: String(i),
        supersedes: i ? String(i - 1) : null,
        statement,
      })),
    }) as unknown as ProjectOwnership;
  const root = project(["A"]),
    a = project(["A", "B", "C"]),
    b = project(["A", "D"]);
  expect(compareProjects(a, b).decisions[0]?.kind).toBe("replacement");
  expect(compareProjects(a, root).decisions[0]?.kind).toBe("local-old");
  expect(compareProjects(root, a).decisions[0]?.kind).toBe("peer-old");
});

it("previews only approved unstarted handoffs without sharing source paths or authorizations", () => {
  const local = {
    registry: "a",
    coordinator: { ready: true, threadId: "root" },
    plans: [
      { coordinator: "root", approval: { actor: "private" }, title: "review", status: "approved" },
      { status: "submitted", approval: {}, coordinator: "root" },
    ],
  } as unknown as ProjectOwnership;
  const peer = {
    registry: "b",
    members: ["p"],
    reservations: [
      {
        workspace: "p",
        branch: "t3/test",
        threadId: "independent:t3/test",
        start: { baseCommit: "commit", source: "private" },
      },
    ],
  } as unknown as ProjectOwnership;
  const briefs = independentBriefs(local, peer);
  expect(briefs).toHaveLength(1);
  expect(briefs[0]?.targets[0]?.brief).toContain("commit");
  expect(briefs[0]?.targets[0]?.brief).not.toContain("private");
  expect(independentBriefs(local, { ...peer, pending: peer.members[0]! })).toHaveLength(0);
});

it("flags branch collisions, different bases, duplicate assignments and divergent objectives without merging", () => {
  const make = (registry: string, objective: string, status: string) =>
    ({
      registry,
      plans: [
        { id: registry, title: registry === "a" ? " Build  It" : "build it", objective, status },
      ],
      reservations: [{ branch: "same", start: { baseCommit: registry } }],
    }) as unknown as ProjectOwnership;
  const a = make("a", "FIX", "approved"),
    b = make("b", "FIX", "approved");
  const kinds = (peer: ProjectOwnership) => assignmentReview(a, peer).items.map((r) => r.kind);
  expect(kinds(b)).toEqual(["branch", "base", "duplicate"]);
  expect(kinds(make("b", "Fix", "approved"))).toContain("duplicate");
  expect(kinds(make("b", "other", "submitted"))).toEqual(["started", "branch", "conflict", "base"]);
  expect(kinds(make("b", "Fix", "created"))).toContain("duplicate");
  const held = make("b", "Fix", "created");
  const reserved = {
    ...held,
    plans: held.plans!.map((p) => ({ ...p, assignment: { attempted: false } })),
  } as unknown as ProjectOwnership;
  expect(kinds(reserved)).toContain("reserved");
  expect(kinds(make("b", "FIX", "submitted"))).toContain("started");
  expect(
    assignmentReview(a, { ...b, plans: Array.from({ length: 25 }, () => b.plans![0]!) }).more,
  ).toBe(7);
});
