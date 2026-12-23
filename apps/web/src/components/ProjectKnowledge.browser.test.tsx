import { ProjectId, type ProjectOwnership } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { fakeTimers, act, render } from "../../test/render";
import { KnowledgeView, KnowledgeRefreshControl } from "./ProjectKnowledge";
const refresh = vi.fn();
const projectId = ProjectId.make("p");

const record = {
  owner: projectId,
  revision: 2,
  coordinator: { threadId: "root", ready: true },
  decisionLog: [
    { id: "original", statement: "Old target", supersedes: null },
    { id: "new", statement: "Local only", rationale: "Scope", supersedes: "original" },
  ],
  knowledge: [
    {
      summary: "A city on Mars",
      version: 1,
      generatedAt: "2026-12-01T12:00:00Z",
      sourceIds: ["m"],
      modelSelection: { model: "demo" },
      direction: "Build a habitat",
    },
  ],
} as unknown as ProjectOwnership;
it("opens without a model call and supports manual refresh without editing the summary", async () => {
  await using screen = await render(
    <KnowledgeView record={record} canRefresh pending={false} refresh={refresh} error="" />,
  );
  expect(refresh).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: /Project knowledge/ }).click();
  await expect.element(screen.getByText("Build a habitat", { exact: false })).toBeVisible();
  await expect.element(screen.getByText("Local only · Scope")).toBeVisible();
  await expect.element(screen.getByText("Old target", { exact: false })).toHaveLength(0);
  await expect.element(screen.getByText(/Decisions changed since/)).toBeVisible();
  await expect.element(screen.getByRole("dialog")).toBeVisible();
  await screen
    .getByRole("dialog")
    .element()
    .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await expect.element(screen.getByRole("dialog")).toHaveLength(0);
  await screen.getByRole("button", { name: "Refresh project summary" }).click();
  expect(refresh).toHaveBeenCalledOnce();
});

it("waits for new completion evidence and honors the automatic switch", async () => {
  const request = vi.fn();
  const view = (working: boolean, completedAt: string | undefined, automatic = true) => (
    <KnowledgeRefreshControl
      enabled
      working={working}
      automatic={automatic}
      completedAt={completedAt}
      request={request}
      revision={undefined}
    >
      {null}
    </KnowledgeRefreshControl>
  );
  using _timers = fakeTimers();
  await using screen = await render(view(false, "one"));
  await act(() => vi.advanceTimersByTimeAsync(16000));
  expect(request).not.toHaveBeenCalled();
  await screen.rerender(view(false, "one"));
  await act(() => vi.advanceTimersByTimeAsync(16000));
  expect(request).not.toHaveBeenCalled();
  await screen.rerender(view(true, undefined));
  await screen.rerender(view(false, "two"));
  await act(() => vi.advanceTimersByTimeAsync(16000));
  expect(request).toHaveBeenCalledExactlyOnceWith(true);
  await screen.rerender(view(false, "three", false));
  await act(() => vi.advanceTimersByTimeAsync(16000));
  expect(request).toHaveBeenCalledOnce();
});
