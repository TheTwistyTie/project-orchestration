import { historyReviewStore } from "./historyReviewStore";
import { restoreReview } from "./routes/_chat.project-lab";
import * as Schema from "effect/Schema";
import {
  getLocalStorageItem,
  setLocalStorageItem,
  removeLocalStorageItem,
  LocalStorageOperationError,
} from "./hooks/useLocalStorage";
import { remapReview } from "./historyConversion";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../test/render";
import { historyProjectSchema, History, Replay } from "./routes/_chat.project-lab";
it("keeps the simulated conversation usable during replay and resets it", async () => {
  await using screen = await render(<Replay />);
  await screen.getByText("Fault simulator").click();
  await screen.getByRole("button", { name: "Run 10000 threads" }).click();
  await expect
    .element(screen.getByText(/First human → Second human → Aged request → New blocker/))
    .toBeVisible();
  await screen.getByRole("button", { name: "Play" }).click();
  await screen.getByLabelText("Simulated prompt").fill("Update please");
  await screen.getByRole("button", { name: "Send" }).click();
  await expect.element(screen.getByText("Update please")).toBeVisible();
  await expect.element(screen.getByText(/Coordinator · .* updates received/)).toBeVisible();
  await screen.getByRole("button", { name: "Reset replay" }).click();
  await expect.element(screen.getByText("Update please")).toHaveLength(0);
});
it("keeps corrected grouping scoped to the opened copy and resets one item", async () => {
  const { default: styles } = await import("~/index.css?inline");
  await using screen = await render(
    <div style={{ height: 700 }}>
      <style>{styles}</style>
      <History />
    </div>,
  );
  const file = (text: string) => {
    const body = JSON.stringify([{ role: "user", text, time: "now" }]);
    const entry = {
      title: "Review UI",
      updated: "today",
      archived: false,
      count: 1,
      start: 0,
      end: new Blob([body]).size,
    };
    return new File(
      [JSON.stringify({ version: 1, project: "Atlas", threads: [entry] }), "\n", body],
      "copy.t3history",
    );
  };
  const open = async (text: string) => {
    await userEvent.upload(screen.getByLabelText("Open local history"), file(text));
    await screen.getByRole("button", { name: /Review UI/ }).click();
    await expect.element(screen.getByText(text, { exact: true })).toBeVisible();
  };
  await open("First copy");
  await screen.getByText(/Review assignment/).click();
  await screen.getByLabelText("Protect from bulk changes").click();
  await screen.getByRole("combobox", { name: "Group", exact: true }).selectOptions("Assets");
  await screen.getByRole("button", { name: "Preview" }).click();
  await screen.getByRole("button", { name: "Keep supervisors" }).click();
  await expect.element(screen.getByText(/Assets .*Review assignment/)).toBeVisible();
  await screen.getByRole("combobox", { name: "Test project" }).selectOptions("B");
  await screen.getByRole("button", { name: /Review UI/ }).click();
  await expect.element(screen.getByText(/Unassigned .*Review assignment/)).toBeVisible();
  await screen.getByText(/Review assignment/).click();
  await screen.getByLabelText(/All filtered results/).click();
  await screen.getByRole("button", { name: "Preview" }).click();
  await screen.getByRole("button", { name: "Keep supervisors" }).click();
  await expect
    .element(screen.getByText(/Unassigned .* Thread .* Bulk assigned/).first())
    .toBeVisible();
  await screen.getByRole("button", { name: "Undo assignment" }).click();
  await expect.element(screen.getByText(/Unassigned .* Thread .* Bulk assigned/)).toHaveLength(0);
  await screen.getByRole("button", { name: "Reset test project" }).click();
  await screen.getByRole("button", { name: "Confirm reset B" }).click();
  await screen.getByRole("combobox", { name: "Test project" }).selectOptions("A");
  await open("Second copy");
  await expect.element(screen.getByText(/Unassigned .*Review assignment/)).toBeVisible();
  await open("First copy");
  await screen.getByText(/Assets .*Review assignment/).click();
  await expect.element(screen.getByLabelText("Protect from bulk changes")).toBeChecked();
  await screen.getByLabelText(/All filtered results/).click();

  await expect.element(screen.getByRole("button", { name: "Preview" })).toBeDisabled();
  await screen.getByLabelText(/All filtered results/).click();
  await screen.getByRole("button", { name: "Reset this thread" }).click();
  await expect.element(screen.getByText(/Unassigned .*Review assignment/)).toBeVisible();
});

const isStorageFailure = Schema.is(LocalStorageOperationError);
it("round-trips a ten thousand thread review slot without retaining the fixture", () => {
  const key = "checkpoint-c-fixture-" + SecureRandom.uuidV4Unsafe();
  const order = Array.from({ length: 10000 }, () => SecureRandom.uuidV4Unsafe());
  const current = Object.fromEntries(
    order.map((_, i) => [
      i,
      {
        group: "Gameplay",
        kind: "Thread",
        decision: "Unreviewed",
        supervisor: null,
        locked: true,
        priority: 3,
      } as const,
    ]),
  );
  const sample: typeof historyProjectSchema.Type = { current, undo: current, order };
  try {
    setLocalStorageItem(key, sample, historyProjectSchema);
    const first = getLocalStorageItem(key, historyProjectSchema)!;
    expect(remapReview(first.current, first.order!, order.toReversed())["9999"]?.locked).toBe(true);
    try {
      setLocalStorageItem(key + "-second", sample, historyProjectSchema);
      expect(getLocalStorageItem(key + "-second", historyProjectSchema)?.order).toHaveLength(10000);
    } catch (cause) {
      expect(cause).toBeInstanceOf(LocalStorageOperationError);
      if (!isStorageFailure(cause)) throw cause;
      expect(cause.operation).toBe("write");
      expect(cause.cause).toMatchObject({ name: "QuotaExceededError" });
      expect(getLocalStorageItem(key + "-second", historyProjectSchema)).toBeNull();
    }
    expect(getLocalStorageItem(key, historyProjectSchema)?.order).toEqual(order);
  } finally {
    removeLocalStorageItem(key);
    removeLocalStorageItem(key + "-second");
  }
});

it("migrates corrections once, rejects stale edits and retains temporarily missing threads", async () => {
  const key = "migration-" + SecureRandom.uuidV4Unsafe();
  const raw = JSON.stringify({
    order: ["a", "b"],
    current: {
      0: { group: "Assets", kind: "Thread", supervisor: null, decision: "Current", parent: 1 },
    },
    undo: null,
  });
  localStorage.setItem(key, raw);
  expect(await historyReviewStore(key)).toBe(raw);
  expect(localStorage.getItem(key)).toBeNull();
  expect(() => restoreReview({ order: ["a"] }, "malformed")).toThrow();
  const missing = restoreReview({ order: ["b"] }, raw);
  expect(missing.order).toEqual(["b", "a"]);
  expect(missing.current["1"]?.parent).toBe(0);
  const updated = JSON.stringify(missing);
  await historyReviewStore(key, { expected: raw, next: updated });
  await expect(historyReviewStore(key, { expected: raw, next: null })).rejects.toThrow();
  expect(
    restoreReview({ order: ["a", "b"] }, await historyReviewStore(key)).current["0"]?.parent,
  ).toBe(1);
  await historyReviewStore(key, { expected: updated, next: null });
});
