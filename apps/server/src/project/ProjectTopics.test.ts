import { projectRecipient } from "@t3tools/shared/projectTopics";
import { ThreadId, type TopicBoard, type TopicEdit } from "@t3tools/contracts";
import { it, expect } from "vite-plus/test";
import { editTopics } from "./ProjectTopics.ts";
const root = ThreadId.make("root"),
  a = ThreadId.make("a"),
  b = ThreadId.make("b"),
  x = ThreadId.make("x");
const run = (board: TopicBoard | undefined, edit: TopicEdit, omit?: ThreadId) =>
  editTopics(
    board,
    edit,
    [root, a, b, x]
      .filter((id) => id !== omit)
      .map((id) => ({ id, parent: id === x ? a : root, eligible: true })),
    root,
    { at: "now", requestId: "test", revision: 1 },
  );
const ok = (result: ReturnType<typeof run>) => {
  if ("error" in result) throw Error(result.error);
  return result.board;
};
const define = (id: ThreadId): TopicEdit => ({ type: "define", id, kind: "task", priority: 2 });
const initial = ok(run(ok(run(undefined, define(a))), define(b)));
it("restores coordinator lineage and keeps unavailable unchanged supervision", () => {
  const moved = ok(run(initial, { type: "move", ids: [a], parent: b, choice: "keep" }));
  expect(ok(run(moved, { type: "undo" })).rows).toEqual(initial.rows);
  const child = ok(run(initial, define(x)));
  const edited = ok(run(child, { type: "define", id: x, kind: "task", priority: 4 }, a));
  expect(ok(run(edited, { type: "undo" }, a)).rows).toEqual(child.rows);
});
it("keeps and removes archived links, demotes topics with archived members", () => {
  const link = { type: "links", id: b, references: [a], dependsOn: [] } as const;
  const linked = ok(run(initial, link));
  expect(run(linked, link, a)).toHaveProperty("board");
  expect(run(linked, { ...link, references: [] }, a)).toHaveProperty("board");
  expect(run(linked, { type: "define", id: a, kind: null, priority: 3 }, b)).toHaveProperty(
    "board",
  );
  expect(ok(run(initial, { type: "clear", id: a })).rows).toHaveLength(1);
});
it("requires separate supervisor decisions and rejects flattening a family", () => {
  expect(run(initial, { type: "move", ids: [a, x], parent: b, choice: "keep" })).toHaveProperty(
    "error",
  );
  const nested = ok(run(initial, { type: "move", ids: [a], parent: b, choice: "keep" }));
  expect(run(nested, { type: "move", ids: [a, b], parent: null, choice: "keep" })).toHaveProperty(
    "error",
  );
});

it("snapshots explicit routing and keeps the original issuer through undo", () => {
  const candidates = [a, b, x, root].map((id) => ({
    id,
    parent: id === x ? a : root,
    eligible: true,
  }));
  const recipient = (state: TopicBoard) => projectRecipient(state, candidates, root, x);
  const previous = recipient(initial);
  const moved = ok(run(initial, { type: "move", ids: [x], parent: b, choice: "transfer" }));
  expect(previous).toBe(a);
  expect(recipient(moved)).toBe(b);
  expect(moved.journal.at(-1)?.handoffs).toEqual([
    { threadId: x, origin: a, previous: a, next: b, previousGroup: a, nextGroup: b },
  ]);
  expect(
    projectRecipient(
      moved,
      candidates.filter((t) => t.id !== b),
      root,
      x,
    ),
  ).toBeNull();
  expect(projectRecipient(moved, candidates, root, root)).toBeNull();
  const reverted = ok(run(moved, { type: "undo" }));
  expect(recipient(reverted)).toBe(a);
  expect(reverted.journal.at(-1)?.handoffs?.[0]).toMatchObject({ previous: b, next: a, origin: a });
});

it("can restore a provider origin without routing to it or inventing a recipient for a removed thread", () => {
  const candidates = [root, a, b, x].map((id) => ({
    id,
    parent: id === x ? a : root,
    eligible: id !== a,
  }));
  const apply = (state: TopicBoard, edit: TopicEdit) =>
    ok(editTopics(state, edit, candidates, root, { at: "now", requestId: "x", revision: 2 }));
  const moved = apply(initial, { type: "move", ids: [x], parent: b, choice: "transfer" });
  for (const reverted of [apply(moved, { type: "undo" }), apply(moved, { type: "clear", id: x })]) {
    expect(projectRecipient(reverted, candidates, root, x)).toBeNull();
  }
  expect(ok(run(moved, { type: "clear", id: x }, x)).journal.at(-1)?.handoffs).toEqual([]);
});
it("inherits the coordinator after setup even if priority was saved earlier", () => {
  const active = [a, root].map((id) => ({ id, parent: null, eligible: true }));
  const early = ok(
    editTopics(undefined, define(a), active, null, {
      at: "now",
      requestId: "initial",
      revision: 1,
    }),
  );
  expect(projectRecipient(early, active, null, a)).toBeNull();
  expect(projectRecipient(early, active, root, a)).toBe(root);
});
