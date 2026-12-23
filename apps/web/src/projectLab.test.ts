import { faultExercise, faultSizes } from "./projectFaults";
import {
  remapReview,
  historyBoard,
  advanceReplay,
  convertHistory,
  simulate,
  totalTicks,
} from "./historyConversion";
import { describe, expect, it } from "vite-plus/test";
import { openHistory, simulatedTopics } from "./projectLab";
function fixture(body: string, count = 1, version = 1) {
  const thread = {
    title: "Test",
    updated: "2026-12-20",
    archived: false,
    count,
    start: 0,
    end: new Blob([body]).size,
  };
  return new Blob([JSON.stringify({ version, project: "Test", threads: [thread] }), "\n", body]);
}
const conversation = JSON.stringify([
  { role: "assistant", text: "Ready · 地球", time: "2026-12-20" },
]);
describe("Local project history", () => {
  it("reads UTF-8 ranges and refuses unknown thread IDs", async () => {
    const source = await openHistory(fixture(conversation));
    expect((await source.read(0))[0]?.text).toBe("Ready · 地球");
    await expect(source.read(1)).rejects.toThrow();
  });
  it("rejects malformed and truncated indexes", async () => {
    await expect(openHistory(new Blob(["bad"]))).rejects.toThrow();
    await expect(openHistory(fixture(conversation, 1, 2))).rejects.toThrow();
    await expect(openHistory(fixture(conversation).slice(0, -1))).rejects.toThrow();
  });
  it("checks role and message count before displaying a thread", async () => {
    const source = await openHistory(fixture(conversation, 2));
    await expect(source.read(0)).rejects.toThrow();
    const invalid = await openHistory(fixture(conversation.replace("assistant", "tool")));
    await expect(invalid.read(0)).rejects.toThrow();
  });
  it("simulates both hosts and keeps message totals independent of rows", () => {
    const children = simulatedTopics.flatMap((t) => [...t.children]);
    expect(new Set(children.map((c) => c.host)).size).toBe(2);
    expect(children.reduce((sum, c) => sum + c.queue, 0)).toBe(8);
    expect(children.length).toBe(6);
  });
});

it("locates a message beyond the first page and aborts stale local searches", async () => {
  const messages = Array.from({ length: 110 }, (_, i) => ({
    role: "user",
    time: String(i),
    text: i === 109 ? "Second HOST" : "ordinary",
  }));
  const source = await openHistory(fixture(JSON.stringify(messages), messages.length));
  const controller = new AbortController();
  expect(await source.search("host", controller.signal)).toEqual([
    { index: 0, position: 109, matches: 1, excerpt: "Second HOST" },
  ]);
  controller.abort();
  await expect(source.search("anything", controller.signal)).rejects.toThrow();
});

it("isolates file identities, validates coverage and keeps partial substring matches", async () => {
  const source = await openHistory(fixture(conversation));
  const other = await openHistory(fixture(conversation.replace("Ready", "Other")));
  expect(other.identity).not.toBe(source.identity);
  expect((await openHistory(fixture(conversation))).identity).toBe(source.identity);
  const signal = new AbortController().signal;
  const hits = await source.search("EAD", signal);
  expect(hits).toHaveLength(1);
  await source.build(signal, () => {});
  expect(await source.search("EAD", signal)).toEqual(hits);
  expect(await source.search("地球", signal)).toHaveLength(1);
  expect(await other.search("EAD", signal)).toHaveLength(0);
  await expect(openHistory(new Blob([fixture(conversation), "extra"]))).rejects.toThrow();
});
it("does not merge repeated titles or guess ambiguous decisions", () => {
  const rows = convertHistory(
    ["UI", "UI", "Review map", "Orbital"].map((title) => ({ title, updated: "today" })),
    { "1": { group: "Assets", kind: "Task", decision: "Superseded", supervisor: null } },
  );
  expect(rows[0]).toMatchObject({
    confidence: "Needs review",
    group: "Interface",
    decision: "Unreviewed",
  });
  expect(rows[1]).toMatchObject({ confidence: "Reviewed", group: "Assets", repeated: true });
  expect(rows[2]?.group).toBe("Unassigned");
  expect(rows[3]?.confidence).toBe("Needs review");
});
it("replays both hosts with idempotent delivery after a lost acknowledgement", () => {
  const outage = simulate(totalTicks, true),
    recovered = simulate(totalTicks, false);
  expect(outage.waiting).toBe(150);
  expect(outage.internal.length + outage.waiting).toBe(400);
  expect(recovered.retries).toBe(10);
  expect(new Set(recovered.internal).size).toBe(400);
  expect(recovered.inbox).toHaveLength(3);
  expect(simulate(0, false).internal).toEqual([]);
  expect(simulate(totalTicks, false)).toEqual(recovered);
});

it("drains the actual pending messages on reconnect without replaying delivered work", () => {
  const outage = advanceReplay(simulate(5, false), 20, true);
  const recovered = advanceReplay(outage, 20, false);
  expect(recovered.internal.slice(0, outage.internal.length)).toEqual(outage.internal);
  expect(recovered.waiting).toBe(0);
  expect(recovered.answered).toBe(17);
  expect(new Set(recovered.internal)).toEqual(new Set(simulate(20, false).internal));
  expect(advanceReplay(recovered, 20, true)).toEqual(recovered);
});

it("searches both sides of interrupted coverage then resumes exactly once", async () => {
  const chunks = Array.from({ length: 20 }, (_, i) =>
    JSON.stringify([
      { role: "assistant", time: "time", text: i === 1 || i === 19 ? "matching" : "other" },
    ]),
  );
  let pos = 0;
  const threads = chunks.map((chunk) => {
    const start = pos;
    pos += new Blob([chunk]).size;
    return { title: "Example", archived: false, updated: "now", count: 1, start, end: pos };
  });
  const source = await openHistory(
    new Blob([JSON.stringify({ version: 1, project: "A", threads }), "\n", ...chunks]),
  );
  const controller = new AbortController();
  await expect(
    source.build(controller.signal, (n) => {
      if (n === 16) controller.abort();
    }),
  ).rejects.toThrow();
  const signal = new AbortController().signal;
  const hits = await source.search("match", signal);
  expect(hits.map((h) => h.index)).toEqual([1, 19]);
  expect((await source.build(signal, () => {})).covered).toBe(20);
  expect(await source.search("match", signal)).toEqual(hits);
});

it("projects corrected archive rows onto the host graph and rejects cycles", () => {
  const threads = ["One", "Two"].map((title) => ({ title, updated: "now" }));
  const task = { group: "World", kind: "Task", decision: "Current", supervisor: null } as const;
  const child = { ...task, parent: 0, manager: 0, priority: 2 } as const;
  const lost = { ...child, parent: 3, manager: 4, locked: true };
  const before = convertHistory(threads, { 0: lost, 1: lost });
  expect(historyBoard(convertHistory(threads, { 0: task, 1: lost }), before)).toHaveProperty(
    "board",
  );
  expect(
    historyBoard(convertHistory(threads, { 0: task, 1: { ...lost, parent: 7 } }), before),
  ).toHaveProperty("error");
  const graph = historyBoard(convertHistory(threads, { 0: task, 1: child }));
  if ("error" in graph) throw Error(graph.error);
  expect(graph.board.rows.at(-1)).toMatchObject({
    parent: "copy-0",
    supervisor: "copy-0",
    priority: 2,
  });
  expect(
    historyBoard(convertHistory(threads, { 0: { ...task, parent: 1 }, 1: child })),
  ).toHaveProperty("error");
  expect(
    historyBoard(convertHistory(threads, { 0: { ...task, manager: 1 }, 1: child })),
  ).toHaveProperty("error");
  expect(historyBoard(convertHistory(threads, { 1: child }))).toHaveProperty("error");
});

it("uses local prompt hints and preserves manual corrections", async () => {
  const body = JSON.stringify([{ role: "user", text: "planet terrain", time: "now" }]);
  const archive = await openHistory(fixture(body));
  await archive.build(new AbortController().signal, () => {});
  const input = [{ title: "Follow up", updated: "now" }];
  expect(convertHistory(input, {}, archive.evidence)[0]?.group).toBe("World");
  expect(
    convertHistory(
      input,
      {
        "0": { group: "Assets", locked: true, kind: "Task", decision: "Current", supervisor: null },
      },
      archive.evidence,
    )[0]?.group,
  ).toBe("Assets");
});
it("keeps reviewed relationships across reordered v2 archives and refuses missing references", async () => {
  const ids = ["thread:subagent:fixture", "f990df12-07aa-481d-b712-011ce2090502"];
  const archive = (order: string[]) =>
    new Blob([
      JSON.stringify({
        version: 2,
        projectId: "f990df12-07aa-481d-b712-011ce2090500",
        project: "Fixture",
        threads: order.map((threadId, i) => ({
          title: "Thread " + i,
          threadId,
          updated: "now",
          count: 0,
          archived: false,
          start: i * 2,
          end: i * 2 + 2,
        })),
      }),
      "\n",
      "[][]",
    ]);
  const a = await openHistory(archive(ids)),
    b = await openHistory(archive(ids.toReversed()));
  expect(a.reviewIdentity).toBe(b.reviewIdentity);
  expect(a.identity).not.toBe(b.identity);
  const review = {
    "0": {
      group: "Assets",
      kind: "Task",
      decision: "Current",
      parent: 1,
      manager: 1,
      supervisor: null,
      locked: true,
    },
  } as const;
  expect(remapReview(review, a.order!, b.order!)["1"]).toMatchObject({
    parent: 0,
    manager: 0,
    locked: true,
  });
  expect(() => remapReview(review, ids, ids.slice(0, 1))).toThrow();
  await expect(openHistory(archive([ids[0]!, ids[0]!]))).rejects.toThrow();
});

it.each(faultSizes)("accounts for every synthetic request after faults at %i threads", (size) => {
  const r = faultExercise(size);
  expect(r).toEqual(faultExercise(size));
  expect(r.completed + r.conflicts + r.interrupted + r.unknown).toBe(size);
  expect(r.before + r.reconnected + r.recovered + r.lateReceipts).toBe(r.completed);
  expect(r.duplicates).toBe(r.recovered + r.reconnected);
  expect(r.order).toEqual([2, 3, 0, 1]);
  const ids = Array.from({ length: size }, (_, i) => i);
  const complete = ids.filter((id) => id % 17 && id % 13 && id % 11);
  const late = ids.filter((id) => id % 17 && id % 13 && id % 11 === 0 && id % 2 === 0);
  expect(r.lateReceipts).toBe(late.length);
  expect(r.staleRejected).toBe((r.unknown + late.length) * 2);
  expect(r.completed).toBe(complete.length + late.length);
  expect(r.agedWait).toBe(12);
  expect(r.saturatedWait).toBe(size);
  expect(r.paged).toBe(r.escalations);
  expect(r.pages).toBe(Math.ceil(r.escalations / 50));
  expect(r.escalations).toBe(
    [...complete, ...late].filter((id) => id % 3 === 0).length + r.conflicts,
  );
});

it("bounds header reads before attempting to parse oversized input", async () => {
  await expect(openHistory(new Blob([" ".repeat(4 * 1024 * 1024), "\n"]))).rejects.toThrow(
    "History index too large",
  );
});

it("opens a ten thousand thread v2 index with opaque subagent IDs", async () => {
  const threads = Array.from({ length: 10000 }, (_, i) => ({
    threadId: "thread:subagent:" + i,
    title: "Plan " + i,
    updated: "2026-12-21",
    count: 0,
    start: i * 2,
    end: i * 2 + 2,
    archived: false,
  }));
  const source = await openHistory(
    new Blob([
      JSON.stringify({ version: 2, projectId: "sample", project: "Sample", threads }),
      "\n",
      "[]".repeat(threads.length),
    ]),
  );
  expect(source.order?.length).toBe(10000);
  expect(await source.read(9999)).toEqual([]);
});
