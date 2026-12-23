import { messagePriority, effectivePriority, recipientOrder } from "@t3tools/shared/recipientQueue";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { queuedRunsInDeliveryOrder } from "./QueuedRunOrder.ts";

const at = (time: string) => DateTime.makeUnsafe(`2026-01-01T${time}Z`);
const delegatedCompletion = {
  generation: 1,
  parentRunId: "run:parent",
  taskIds: ["task:child"],
};
const notification = {
  source: { kind: "background_task" },
  outcome: "updated",
  summary: "Background activity updated",
};

describe("queued run delivery order", () => {
  it.each([
    ["completions", { delegatedCompletion }],
    ["wake notifications", { notification }],
  ])("delivers %s and queued messages in request order, keeping manual queue order", (_, kind) => {
    const projection = {
      messages: [
        { id: "message:old" },
        { id: "message:moved" },
        { id: "message:earlier-automatic", ...kind },
        { id: "message:later-automatic", ...kind },
      ],
      runs: [
        {
          id: "run:old",
          ordinal: 3,
          queuePosition: 2,
          requestedAt: at("10:00:00"),
          status: "queued",
          userMessageId: "message:old",
        },
        {
          id: "run:moved",
          ordinal: 4,
          queuePosition: 1,
          requestedAt: at("10:02:00"),
          status: "queued",
          userMessageId: "message:moved",
        },
        {
          id: "run:earlier-automatic",
          ordinal: 2,
          queuePosition: 3,
          requestedAt: at("09:59:00"),
          status: "queued",
          userMessageId: "message:earlier-automatic",
        },
        {
          id: "run:later-automatic",
          ordinal: 5,
          queuePosition: 4,
          requestedAt: at("10:03:00"),
          status: "queued",
          userMessageId: "message:later-automatic",
        },
      ],
    } as never;

    expect(queuedRunsInDeliveryOrder(projection).map((run) => run.id)).toEqual([
      "run:earlier-automatic",
      "run:moved",
      "run:old",
      "run:later-automatic",
    ]);
  });

  it("keeps manual queue order for queued messages when history holds automatic ones", () => {
    const projection = {
      messages: [
        { id: "message:delivered-wake", notification },
        { id: "message:first" },
        { id: "message:moved" },
      ],
      runs: [
        {
          id: "run:delivered-wake",
          ordinal: 1,
          requestedAt: at("09:00:00"),
          status: "completed",
          userMessageId: "message:delivered-wake",
        },
        {
          id: "run:first",
          ordinal: 2,
          queuePosition: 2,
          requestedAt: at("10:00:00"),
          status: "queued",
          userMessageId: "message:first",
        },
        {
          id: "run:moved",
          ordinal: 3,
          queuePosition: 1,
          requestedAt: at("10:01:00"),
          status: "queued",
          userMessageId: "message:moved",
        },
      ],
    } as never;

    expect(queuedRunsInDeliveryOrder(projection).map((run) => run.id)).toEqual([
      "run:moved",
      "run:first",
    ]);
  });

  it("keeps request order for a wake saved behind a later completion", () => {
    // Positions an older server saved after moving the message to the end of the queue: it put
    // completions first and counted the wake as a message.
    const projection = {
      messages: [
        { id: "message:wake", notification },
        { id: "message:user" },
        { id: "message:completion", delegatedCompletion },
      ],
      runs: [
        {
          id: "run:wake",
          ordinal: 1,
          queuePosition: 2,
          requestedAt: at("10:00:00"),
          status: "queued",
          userMessageId: "message:wake",
        },
        {
          id: "run:user",
          ordinal: 2,
          queuePosition: 3,
          requestedAt: at("10:01:00"),
          status: "queued",
          userMessageId: "message:user",
        },
        {
          id: "run:completion",
          ordinal: 3,
          queuePosition: 1,
          requestedAt: at("10:02:00"),
          status: "queued",
          userMessageId: "message:completion",
        },
      ],
    } as never;

    expect(queuedRunsInDeliveryOrder(projection).map((run) => run.id)).toEqual([
      "run:wake",
      "run:user",
      "run:completion",
    ]);
  });

  it("keeps a requeued wake ahead of the later wakes it was placed before", () => {
    const projection = {
      messages: [
        { id: "message:requeued", notification },
        { id: "message:waiting", notification },
      ],
      runs: [
        {
          id: "run:waiting",
          ordinal: 1,
          queuePosition: 2,
          requestedAt: at("10:00:00"),
          status: "queued",
          userMessageId: "message:waiting",
        },
        {
          id: "run:requeued",
          ordinal: 2,
          queuePosition: 1,
          requestedAt: at("10:05:00"),
          status: "queued",
          userMessageId: "message:requeued",
        },
      ],
    } as never;

    expect(queuedRunsInDeliveryOrder(projection).map((run) => run.id)).toEqual([
      "run:requeued",
      "run:waiting",
    ]);
  });
});

it("keeps manual human order ahead of aged agents and treats missing evidence conservatively", () => {
  const user = { createdBy: "user", role: "user", creationSource: "web" };
  const projection = {
    messages: [
      { id: 1, ...user, senderThreadId: "parent" },
      { id: 2, ...user, notification },
      { id: 3, ...user },
      { id: 4, ...user, creationSource: "mobile" },
      { id: 5, ...user, delegatedCompletion },
      { id: 6, ...user, creationSource: "mcp" },
    ],
    runs: [1, 2, 3, 4, 5, 6, 7, 8].map((id) => ({
      id,
      userMessageId: id,
      status: id === 8 ? "running" : "queued",
      ordinal: id,
      queuePosition: id === 4 ? 1 : id,
      requestedAt: at("10:00:00"),
    })),
  } as never;
  const now = DateTime.toEpochMillis(at("10:00:00"));
  expect(
    queuedRunsInDeliveryOrder(projection, { now, interval: 1000 }).map((r) => r.ordinal),
  ).toEqual([4, 3, 5, 1, 6, 2, 7]);
  expect(
    queuedRunsInDeliveryOrder(projection, { now: now + 4000, interval: 1000 }).map(
      (r) => r.ordinal,
    ),
  ).toEqual([4, 3, 1, 2, 5, 6, 7]);
});

it("bounds aging at P2 even with a future timestamp or malformed priority", () => {
  const low = { human: false, priority: 6, age: 0, id: 1 };
  expect([-1, 0, 9, 10, 39, 40, 1000].map((age) => effectivePriority({ ...low, age }, 10))).toEqual(
    [6, 6, 6, 5, 3, 2, 2],
  );
  expect(effectivePriority({ ...low, priority: 1 }, 10)).toBe(6);
  expect(effectivePriority(low, 0)).toBe(6);
  expect(effectivePriority({ ...low, age: NaN }, 10)).toBe(6);
  expect(
    recipientOrder(
      [
        { ...low, position: 2 },
        { ...low, id: 2, position: 1 },
        { ...low, human: true, id: 3 },
        { ...low, id: 4, sendNext: true },
      ],
      10,
    ).map((item) => item.id),
  ).toEqual([4, 3, 2, 1]);
  const items = [
    { ...low, age: 200 },
    { ...low, id: 3, human: true },
    { ...low, id: 2, human: true },
  ];
  expect(recipientOrder(items, 10).map((item) => item.id)).toEqual([2, 3, 1]);
  expect(items.map((item) => item.id)).toEqual([1, 3, 2]);
});

it("distinguishes a manual continuation from provider output", () => {
  const resume = {
    role: "user",
    createdBy: "user",
    creationSource: "web",
    notification: { source: { kind: "system" } },
  };
  expect(messagePriority(resume as never)).toBe(1);
  expect(
    messagePriority({ ...resume, createdBy: "agent", creationSource: "provider" } as never),
  ).toBe(5);
});

it("orders stored arrivals with different intervals, prerequisites and explicit overrides", () => {
  const runs = [4, 3, 1, 1, 5, 5, 4].map((priority, index) => ({
    status: "queued",
    ordinal: index + 1,
    queuePosition: index + 1,
    inbox: {
      priority,
      reason: index === 4 ? "buffered" : "message",
      intervalMs: index === 0 ? 10 : 100,
      acceptedAtMs: 0,
      sendNext: index === 6,
      beforePrompt: index === 5,
    },
  }));
  const projection = { runs, messages: [] } as never;
  const sequence = (now: number) =>
    queuedRunsInDeliveryOrder(projection, now).map((r) => r.ordinal);
  expect(sequence(0)).toEqual([5, 6, 7, 3, 4, 2, 1]);
  expect(sequence(20)).toEqual([5, 6, 7, 3, 4, 1, 2]);
  expect(sequence(-50)).toEqual(sequence(0));
  expect(
    queuedRunsInDeliveryOrder(
      { runs: [...runs, { ordinal: 8, status: "queued" }], messages: [] } as never,
      20,
    ).map((r) => r.ordinal),
  ).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
});

it.each([1000, 5000, 10000])(
  "preserves every ID under %i mixed arrivals and clock changes",
  (size) => {
    const runs = Array.from({ length: size }, (_, i) => ({
      status: "queued",
      ordinal: i + 1,
      userMessageId: "m-" + i,
      inbox: {
        priority: i % 7 === 0 ? 1 : 2 + (i % 5),
        reason: i % 7 === 0 ? "human" : "message",
        acceptedAtMs: i * 10,
        intervalMs: 60000,
      },
    })).reverse();
    const projection = { runs, messages: [] } as never;
    for (const time of [0, 60000, 600000, 100]) {
      const result = queuedRunsInDeliveryOrder(projection, time);
      expect(result.length).toBe(size);
      const ids = new Set(result.map((r) => String(r.userMessageId)));
      expect(ids.size).toBe(size);
      expect(runs.every((r) => ids.has(r.userMessageId))).toBe(true);
      const expected = [...runs].sort((a, b) => {
        const weight = (m: typeof a) =>
          m.inbox.priority === 1
            ? 1
            : Math.max(
                2,
                m.inbox.priority - Math.floor(Math.max(0, time - m.inbox.acceptedAtMs) / 60000),
              );
        return weight(a) - weight(b) || a.ordinal - b.ordinal;
      });
      expect(result.every((r, index) => r.ordinal === expected[index]?.ordinal)).toBe(true);
      const count = Math.ceil(size / 7);
      expect(result.slice(0, count).every((r, i) => r.ordinal === i * 7 + 1)).toBe(true);
      expect(result.slice(count).every((r) => r.inbox?.priority !== 1)).toBe(true);
      if (time === 600000)
        expect(
          result.slice(count).every((r, i, list) => !i || r.ordinal > list[i - 1]!.ordinal),
        ).toBe(true);
    }
  },
);
