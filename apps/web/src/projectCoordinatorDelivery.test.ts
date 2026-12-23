import { expect, it } from "vite-plus/test";
import { submissionAttempt, coordinatorReceipt } from "./projectCoordinatorDelivery";
it("retries only the same uncertain send in the originating editor", async () => {
  const data = new Map<string, string>();
  const storage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => data.set(k, v),
    removeItem: (k: string) => data.delete(k),
  };
  const first = submissionAttempt(
    "direct",
    ["host", "thread", "prompt", "model"],
    "first",
    { environmentId: "host", threadId: "thread" },
    storage,
  );
  await first.reserve("client");
  expect([...data.values()][0]).not.toContain("prompt");
  first.settle(true);
  const attempt = (editor = "direct", host = "host", model = "model") =>
    submissionAttempt(
      editor,
      [host, "thread", "prompt", model],
      "next",
      { environmentId: host, threadId: "thread" },
      storage,
    );
  expect(attempt("activity").id).toBe("next");
  expect(attempt("direct", "other").id).toBe("next");
  const changed = attempt("direct", "host", "new");
  expect(changed.id).toBe("first");
  expect(changed.changed).toBe(true);
  await expect(changed.reserve("client")).rejects.toThrow();
  expect(attempt().recovering).toBe(true);
  expect(attempt().id).toBe("first");
  attempt().settle(false);
  expect(attempt().id).toBe("next");
});

it("recovers after termination before settlement and rejects a competing reservation", async () => {
  const data = new Map<string, string>();
  const storage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => data.set(k, v),
    removeItem: (k: string) => data.delete(k),
  };
  const make = (id: string) =>
    submissionAttempt("direct", "body", id, { environmentId: "host", threadId: "t" }, storage);
  const a = make("a"),
    b = make("b");
  await a.reserve("client");
  expect([...data.values()][0]).toContain(`"originClientId":"client"`);
  await expect(b.reserve("client")).rejects.toThrow();
  const reopened = make("c");
  expect(reopened.recovering).toBe(true);
  expect(reopened.id).toBe("a");
  reopened.settle(false);
  expect(make("d").id).toBe("d");
});

it("checks the old id even when an idle send becomes a steer after reconnect", async () => {
  let raw: string | null = null;
  const storage = {
    getItem: () => raw,
    setItem: (_key: string, value: string) => {
      raw = value;
    },
    removeItem: () => {
      raw = null;
    },
  };
  const make = (mode: string) =>
    submissionAttempt(
      "editor",
      ["same draft", mode],
      "id-" + mode,
      { environmentId: "host", threadId: "thread" },
      storage,
    );
  const first = make("auto");
  await first.reserve("profile");
  first.settle(true);
  const retry = make("steer");
  expect(retry.recovering).toBe(true);
  expect(retry.id).toBe("id-auto");
  expect(retry.changed).toBe(true);
  await expect(retry.reserve("profile")).rejects.toThrow();
  retry.settle(false);
  expect(make("steer").id).toBe("id-steer");
});

it("blocks a damaged receipt without erasing it or sending a replacement", async () => {
  const saved = JSON.stringify({
    id: "broken",
    environmentId: "box",
    threadId: "one",
    submittedAt: 0,
  });
  const storage = {
    getItem: () => saved,
    setItem: () => {
      throw Error("unexpected write");
    },
    removeItem: () => {
      throw Error("unexpected removal");
    },
  };
  const attempt = submissionAttempt(
    "editor",
    "text",
    "new",
    { environmentId: "box", threadId: "one" },
    storage,
  );
  await expect(attempt.reserve("profile")).rejects.toThrow("Delivery receipt unavailable");
});

it("keeps first-send identity across a reupload but not a replacement", () => {
  const message = (id: string) =>
    ({ messageId: id, attachments: [{ id }], text: "brief" }) as unknown as Parameters<
      typeof coordinatorReceipt
    >[1];
  const prior = coordinatorReceipt("owner", message("one"), null, "stable-draft");
  expect(coordinatorReceipt("owner", message("two"), prior, "stable-draft")).toEqual(prior);
  expect(coordinatorReceipt("owner", message("two"), prior, "changed-draft").id).toBe("two");
});
