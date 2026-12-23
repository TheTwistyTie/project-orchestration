import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { useRef, useState } from "react";
import { ThreadId } from "@t3tools/contracts";
import { render } from "../test/render";
import { preserveDashboardFocus, switchDashboardComposer } from "./dashboardInput";
import { usePasteToFocusComposer } from "./components/chat/usePasteToFocusComposer";
import { makeWorkspaceFileDropHandlers } from "./components/chat/workspaceFileDrop";

function Pane({
  name,
  paste,
  drop,
  hidden = false,
}: {
  name: string;
  paste: () => boolean;
  drop: (files: File[]) => void;
  hidden?: boolean;
}) {
  const [pane, setPane] = useState<HTMLDivElement | null>(null);
  const ref = useRef({
    pasteTextAtEnd: paste,
    isModelPickerOpen: () => false,
  });
  usePasteToFocusComposer(ThreadId.make("same"), ref, pane);
  const handlers = makeWorkspaceFileDropHandlers({
    addFiles: drop,
    addFolders: () => {},
    setDragActive: () => {},
  });
  return (
    <div
      data-dashboard-composer={name}
      data-side-chat-pane
      hidden={hidden}
      ref={setPane}
      tabIndex={-1}
      onDrop={handlers.onDrop}
    >
      <span>{name} timeline</span>
      <div contentEditable role="textbox" data-testid="composer-editor" aria-label={name} />
    </div>
  );
}
function setup(hide = false) {
  const left = vi.fn(() => true),
    right = vi.fn(() => true),
    leftFiles = vi.fn(),
    rightFiles = vi.fn(),
    navigate = vi.fn();
  const view = (
    <div className="dashboard-workspace" onMouseDownCapture={preserveDashboardFocus}>
      <Pane name="direct" paste={left} drop={leftFiles} />
      <button type="button" data-dashboard-navigate onClick={navigate}>
        Open thread
      </button>
      <input aria-label="Filter" />
      <Pane name="activity" paste={right} drop={rightFiles} hidden={hide} />
    </div>
  );
  return { left, right, leftFiles, rightFiles, navigate, view };
}
it("keeps typing focus during navigation and cycles only visible composers", async () => {
  const { view, navigate } = setup();
  await using screen = await render(view, { router: false });
  const direct = screen.getByLabelText("direct");
  const other = screen.getByLabelText("activity");
  await userEvent.click(direct);
  await userEvent.click(screen.getByText("Open thread"));
  expect(navigate).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(direct.element());
  expect(switchDashboardComposer(document.activeElement)).toBe(true);
  expect(document.activeElement).toBe(other.element());
  expect(switchDashboardComposer(document.activeElement)).toBe(true);
  expect(document.activeElement).toBe(direct.element());
});
it("does not redirect input into a hidden conversation", async () => {
  const { view } = setup(true);
  await using screen = await render(view, { router: false });
  const direct = screen.getByLabelText("direct");
  await userEvent.click(direct);
  expect(switchDashboardComposer(document.activeElement)).toBe(false);
});
it("routes timeline paste and file drops to their pane, leaving search and editable paste alone", async () => {
  const { view, left, right, rightFiles, leftFiles } = setup();
  await using screen = await render(view, { router: false });
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", "test");
  for (const el of [
    screen.getByLabelText("Filter"),
    screen.getByLabelText("direct"),
    screen.getByText("activity timeline"),
  ]) {
    el.element().dispatchEvent(
      new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }),
    );
  }
  expect(left).not.toHaveBeenCalled();
  expect(right).toHaveBeenCalledOnce();
  const file = new File(["hello"], "note.txt", { type: "text/plain" });
  const dataTransfer = new DataTransfer();
  dataTransfer.items.add(file);
  screen
    .getByText("activity timeline")
    .element()
    .dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
  expect(leftFiles).not.toHaveBeenCalled();
  expect(rightFiles).toHaveBeenCalledWith([file]);
});
