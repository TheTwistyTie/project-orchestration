import { createModelCapabilities } from "@t3tools/shared/model";
import { PROJECT_COORDINATOR_PREFIX, ProjectId, ProviderInstanceId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { createMemoryHistory } from "@tanstack/react-router";
import {
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import {
  CommandId,
  EnvironmentId,
  ProjectOwnershipError,
  NodeId,
  RuntimeRequestId,
  ProviderSessionId,
  ORCHESTRATION_V2_WS_METHODS,
  ThreadId,
  WS_METHODS,
  type OrchestrationV2ThreadLaunchInput,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import {
  COMPOSER_CONTEXT_CLIPBOARD_MIME,
  decodeComposerContextFragment,
} from "@t3tools/shared/composerContextClipboard";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import type * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily, and its first transform (React Compiler over ~4k lines)
// takes 6-11s; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import {
  composerFileNeedsReattach,
  DraftId,
  readComposerDraftPrompt,
  useComposerDraftStore,
} from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { buildMessageContext } from "~/lib/composerContextRecords";
import {
  forgetVoiceRecording,
  readVoiceRecording,
  saveVoiceRecording,
} from "~/lib/voiceRecordingStore";
import { useRightPanelStore } from "~/rightPanelStore";
import { getRouter } from "~/router";
import { buildAskAboutPullRequestHandoff } from "~/components/pullRequest/pullRequestDetail.logic";
import { writeHandoffToComposer } from "~/components/pullRequest/usePullRequestActions";
import { openThreadPopout, threadPopoutWindow } from "~/threadPopoutStore";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  dispatchedCommands,
  shellOf,
  installFakeEnvironment,
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  publishRuntimeMode,
  rejectPendingCommand,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { act, render, stubGlobal } from "../../test/render";

const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  ),
  (char) => char.charCodeAt(0),
);

/** Accepts every attachment upload without sending its bytes, until disposed. */
function acceptAttachmentUploads(): Disposable {
  const mint = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
    Effect.succeed({ attachmentId: "upload-1", relativeUrl: "/upload", expiresAt: 0 }),
  );
  // Sending verifies each ready upload still exists on the server.
  const verify = answerRpc(WS_METHODS.assetsCreateUrl, () =>
    Effect.succeed({ relativeUrl: "/upload-1", expiresAt: 0 }),
  );
  const status = vi.spyOn(XMLHttpRequest.prototype, "status", "get").mockReturnValue(200);
  const send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(function (
    this: XMLHttpRequest,
  ) {
    queueMicrotask(() => this.dispatchEvent(new ProgressEvent("load")));
  });
  return {
    [Symbol.dispose]: () => {
      send.mockRestore();
      status.mockRestore();
      mint[Symbol.dispose]();
      verify[Symbol.dispose]();
    },
  };
}

// One input event, where typing a key at a time takes seconds on a loaded CI runner.
const insertText = (text: string) => cdp().send("Input.insertText", { text });

/** Holds every call to `method` until `release`, then ends it with `end`, until disposed. */
class LaunchRefused extends Schema.TaggedError<LaunchRefused>()("LaunchRefused", {}) {}

function holdRpc<Input>(method: string, end: Effect.Effect<never, Error>) {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const calls: Input[] = [];
  const answer = answerRpc(method, (input: Input) => {
    calls.push(input);
    return Effect.promise(() => held).pipe(Effect.andThen(end));
  });
  return { calls, release, [Symbol.dispose]: () => answer[Symbol.dispose]() };
}

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

// Null runs the real compression; a test sets it to hold an image in preparation.
const compression = vi.hoisted(() => ({ gate: null as Promise<void> | null }));
vi.mock(import("~/lib/imageCompression"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    prepareImageForAttachment: async (...args) => {
      await compression.gate;
      return actual.prepareImageForAttachment(...args);
    },
  };
});

it("a new draft does not load its reserved thread before the server lists it", async () => {
  using _environment = installFakeEnvironment([]);
  using fetchSpy = vi.spyOn(globalThis, "fetch");
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-27443");
  const threadId = ThreadId.make("thread-27443");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, { threadId });

  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  // The shell snapshot has arrived once the sidebar lists the project, so the connection is up.
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  const threadRequests = fetchSpy.mock.calls
    .map(([input]) => String(input instanceof Request ? input.url : input))
    .filter((url) => url.includes(`/api/orchestration/threads/${threadId}/`));
  // A 404 here marks the thread deleted, and the view never loads it once the send creates it.
  expect(threadRequests).toEqual([]);
});

it("a first New worktree send reaches launch while Git status is pending", async () => {
  using _environment = installFakeEnvironment([]);
  using _refs = answerRpc(WS_METHODS.vcsListRefs, () =>
    Effect.succeed({
      refs: [],
      isRepo: true,
      hasPrimaryRemote: false,
      nextCursor: null,
      totalCount: 0,
    }),
  );
  using _layoutCommands = answerRpc(WS_METHODS.workspaceLayoutCommands, () =>
    Effect.succeed({ commands: [] }),
  );
  using launch = holdRpc<OrchestrationV2ThreadLaunchInput>(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    Effect.fail(new LaunchRefused()),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-git-status-pending");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-git-status-pending"),
      envMode: "worktree",
      workspaceExplicit: true,
    });
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
  await userEvent.click(editor);
  await insertText("Start without waiting for status");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launch.calls).toHaveLength(1));
  expect(launch.calls[0]?.workspaceStrategy).toEqual({ type: "worktree" });
  const projectCheck = page.getByText("Check project and base branch", { exact: true }).first();
  await expect.element(projectCheck).toBeVisible();
  const setup = page.getByRole("region", { name: "Worktree setup" });
  await expect.element(setup.getByText("Check out files")).toBeVisible();
  await expect.element(setup.getByText("Start agent")).toBeVisible();
  await userEvent.click(setup.getByRole("button", { name: "Details" }));
  await expect.element(setup.getByText("Project", { exact: true })).toBeVisible();
  launch.release();
  await expect.element(projectCheck).not.toBeInTheDocument();
  await expect.element(editor).toHaveTextContent("Start without waiting for status");
});

it.each(["image only", "text with an image"] as const)(
  "a failed first send (%s) keeps the new draft and lets the user copy any failed message text",
  async (kind) => {
    using _environment = installFakeEnvironment([]);
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const slug = kind.replaceAll(" ", "-");
    const draftId = DraftId.make(`draft-${slug}-refused`);
    useComposerDraftStore
      .getState()
      .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
        threadId: ThreadId.make(`thread-${slug}-refused`),
      });
    // A refusal fails at once; an interrupted launch would wait for a reconnect and be resent.
    using launch = holdRpc(
      ORCHESTRATION_V2_WS_METHODS.launchThread,
      Effect.fail(new LaunchRefused()),
    );
    const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
    await router.load();
    await using _app = await render(<AppRoot router={router} />, {
      // AppRoot brings its own router.
      router: false,
    });
    using _uploads = acceptAttachmentUploads();
    const editor = page.getByTestId("composer-editor");
    await expect.element(editor).toBeVisible();
    // The send needs the project, which arrives with the shell snapshot.
    await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

    // Each case starts blank, so the pasted image sits beside the text rather than inline.
    expect(editor.element().textContent).toBe("");
    await userEvent.click(editor);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
    if (kind === "text with an image") await insertText("Describe this");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(launch.calls).toHaveLength(1));
    await userEvent.keyboard("next draft");
    await expect.element(editor).toHaveTextContent("next draft");
    launch.release();

    await expect.element(page.getByText("Message not sent")).toBeVisible();
    await expect.element(editor).toHaveTextContent("next draft");
    if (kind === "image only") {
      // With no text there is nothing to copy.
      expect(page.getByText("Copy message", { exact: true }).query()).toBeNull();
      return;
    }

    const copied = new DataTransfer();
    using _copyText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockImplementation(async (text) => {
        copied.setData("text/plain", text);
      });
    using _copy = vi.spyOn(navigator.clipboard, "write").mockImplementation(async (items) => {
      for (const item of items) {
        for (const type of item.types) {
          const blob = await item.getType(type);
          if (type.startsWith("image/")) copied.items.add(new File([blob], "shot.png", { type }));
          else copied.setData(type, await blob.text());
        }
      }
    });
    await page.getByRole("button", { name: "Copy message", exact: true }).click();
    await vi.waitFor(() => expect(copied.getData("text/plain")).toContain("Describe this"));
    await editor.click();
    await act(() =>
      editor
        .element()
        .dispatchEvent(
          new ClipboardEvent("paste", { clipboardData: copied, bubbles: true, cancelable: true }),
        ),
    );
    expect(editor.element().textContent).toContain("Describe this");
    await vi.waitFor(() =>
      expect(page.getByRole("img", { name: "shot.png" }).elements()).toHaveLength(1),
    );
  },
);

it.each(["new", "existing"] as const)(
  "Enter while an image compresses shows a cancellable banner, cancels on edit or Esc, and still sends after leaving a %s thread",
  async (kind) => {
    const thread = threadWithHistory(`upload-wait-${kind}`, 1);
    const other = threadWithHistory(`upload-wait-other-${kind}`, 1);
    using _environment = installFakeEnvironment(kind === "existing" ? [thread, other] : [other], {
      acceptCommands: true,
    });
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const draftId = DraftId.make(`draft-upload-wait-${kind}`);
    if (kind === "new") {
      useComposerDraftStore
        .getState()
        .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
          threadId: thread.id,
        });
    }
    using launch = holdRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, Effect.interrupt);
    const router = getRouter(
      createMemoryHistory({
        initialEntries: [kind === "new" ? `/draft/${draftId}` : `/${ENVIRONMENT_ID}/${thread.id}`],
      }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, {
      // AppRoot brings its own router.
      router: false,
    });
    const compressed = Promise.withResolvers<void>();
    compression.gate = compressed.promise;
    using _compression = { [Symbol.dispose]: () => (compression.gate = null) };
    using _uploads = acceptAttachmentUploads();
    const editor = page.getByTestId("composer-editor");
    await expect.element(editor).toBeVisible();
    await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

    await userEvent.click(editor);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );

    // Enter arms the send and shows the banner plus a disabled spinner button.
    await userEvent.keyboard("check image{Enter}");
    await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
    const waitingButton = page.getByRole("button", { name: "Sending when ready", exact: true });
    await expect.element(waitingButton).toBeDisabled();
    await expect.element(waitingButton).toHaveAttribute("aria-busy", "true");

    // Typing disarms the queued send and keeps the edit.
    await userEvent.keyboard(" now");
    await expect.element(page.getByText("Sending once image is ready")).not.toBeInTheDocument();
    await expect.element(editor).toHaveTextContent("check image now");

    // Enter arms again; Esc cancels cleanly.
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByText("Sending once image is ready")).not.toBeInTheDocument();

    // Enter arms again; leaving the thread still sends once the image is ready.
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
    await router.navigate({ to: `/${ENVIRONMENT_ID}/${other.id}` });
    await expect.element(page.getByText(`Answer 0 for upload-wait-other-${kind}.`)).toBeVisible();

    compressed.resolve();
    await vi.waitFor(() => {
      if (kind === "new") {
        expect(launch.calls).toHaveLength(1);
      } else {
        expect(dispatchedCommands()).toContainEqual(
          expect.objectContaining({
            type: "message.dispatch",
            threadId: thread.id,
            attachments: [expect.objectContaining({ type: "image", id: "upload-1" })],
          }),
        );
      }
    });
    launch.release();
  },
);

it("a file picked after the phone composer collapses still attaches", async () => {
  const thread = threadWithHistory("thread-40993", 1);
  using _environment = installFakeEnvironment([thread]);
  await page.viewport(390, 844);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  using _uploads = acceptAttachmentUploads();
  const editor = page.getByTestId("composer-editor");
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await userEvent.click(editor);
  await expect.element(page.getByRole("button", { name: "Attach files" })).toBeVisible();
  const input = document.querySelector<HTMLInputElement>(
    'form[data-chat-composer-form] input[type="file"]',
  );
  expect(input).not.toBeNull();

  // Opening the native picker blurs the editor, which collapses the phone composer.
  (editor.element() as HTMLElement).blur();
  await expect.element(page.getByRole("button", { name: "Attach files" })).not.toBeInTheDocument();
  const files = new DataTransfer();
  files.items.add(new File([PNG], "picked.png", { type: "image/png" }));
  input!.files = files.files;
  input!.dispatchEvent(new Event("change", { bubbles: true }));

  await expect.element(page.getByRole("img", { name: "picked.png" })).toBeVisible();
});

it("a stashed prompt ending in a file chip restores with the chip", async () => {
  using _environment = installFakeEnvironment([]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-28338");
  const drafts = useComposerDraftStore.getState();
  drafts.setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
    threadId: ThreadId.make("thread-28338"),
  });
  drafts.setPrompt(draftId, "Check [package.json](package.json) ");
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const chip = page.getByRole("button", { name: "Preview package.json" });
  await expect.element(chip).toBeVisible();
  // The stash shortcut is a no-op until the shell snapshot lists the project.
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");
  await expect.element(chip).not.toBeInTheDocument();
  await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");

  await vi.waitFor(() => expect(editor.element().textContent).toContain("Check"));
  expect(editor.element().textContent).not.toContain("[package.json](package.json)");
  await expect.element(chip).toBeVisible();
});

// regression: #52584 "Ask a question" left the caret before the pull request chip, so `/` opened no menu
it("a draft opened with a pull request chip starts with the caret after the chip", async () => {
  using _environment = installFakeEnvironment([]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  // Mirrors "Ask a question": open a new draft, then write the handoff once navigation resolves.
  const draftId = DraftId.make("draft-52584");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-52584"),
    });
  await act(async () => {
    await router.navigate({ to: "/draft/$draftId", params: { draftId } });
    writeHandoffToComposer(
      draftId,
      buildAskAboutPullRequestHandoff({
        number: 7,
        title: "Change README",
        url: "https://github.com/acme/widgets/pull/7",
        headBranch: "feature",
        baseBranch: "main",
        state: "open",
        isDraft: false,
      }),
    );
  });
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor.getByRole("button", { name: /#7/ })).toBeVisible();
  await expect.element(editor).toHaveFocus();

  await insertText("/");
  // Typed text belongs after the chip; before it, `/` touches the chip's link and reads as a path.
  await vi.waitFor(() => expect(editor.element().textContent?.trimEnd().endsWith("/")).toBe(true));
});

it("a rejected send leaves the timeline when a new draft was typed meanwhile", async () => {
  const thread = threadWithHistory("rejected-send", 1);
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => command.type === "message.dispatch",
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("Failed prompt{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("message.dispatch"),
  );
  await expect.element(page.getByText("Failed prompt")).toBeVisible();
  await userEvent.keyboard("Next draft");

  await rejectPendingCommand("Attachment 'sample.png' cannot be sent.");

  await expect.element(page.getByText("Attachment 'sample.png' cannot be sent.")).toBeVisible();
  await expect.element(page.getByText("Failed prompt")).not.toBeInTheDocument();
  expect(editor.element().textContent).toContain("Next draft");
});

it("Enter on an empty prompt resumes an interrupted thread", async () => {
  const history = threadWithHistory("interrupted", 1);
  const interruptedRun = { ...history.runs[0]!, status: "interrupted" as const };
  const thread = { ...history, runs: [interruptedRun] };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByRole("button", { name: "Resume thread" })).toBeVisible();

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Enter}");

  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ manualContinuationOfRunId: interruptedRun.id }),
    ),
  );
});

it("Escape in the empty composer shows Stop as Stopping, like a click", async () => {
  const history = threadWithHistory("stopping", 1);
  const runningRun = { ...history.runs[0]!, status: "running" as const, completedAt: null };
  const thread = { ...history, runs: [runningRun] };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByRole("button", { name: "Stop generation" })).toBeVisible();

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Escape}");

  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: expect.stringMatching(/^(thread\.stop|run\.interrupt)$/) }),
    ),
  );
  // The accepted interrupt's events never arrive, so the run stays active, as it does while
  // the provider is still stopping.
  await expect
    .element(page.getByRole("button", { name: "Stopping" }), { timeout: 2_000 })
    .toBeDisabled();
});

it("/side sends the draft's attachments and context, and keeps them when it does not start", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("side-attachments", 1);
  let holdFork = false;
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => holdFork && command.type === "thread.fork",
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  using _uploads = acceptAttachmentUploads();
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  const image = page.getByRole("img", { name: "shot.png" });
  const sendImageToSideChat = async () => {
    await userEvent.click(editor);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    await expect.element(image).toBeVisible();
    await insertText("/side what is this?");
    await userEvent.keyboard("{Enter}");
    await expect.element(image).not.toBeInTheDocument();
  };
  // The tab opens once the start finished; until then `/side` refuses another side chat.
  const sideChatTabs = page.getByRole("button", { name: "Side chat", exact: true });
  const sentMessage = async (fields: Record<string, unknown>, openTabs: number) => {
    await vi.waitFor(() =>
      expect(dispatchedCommands()).toContainEqual(
        expect.objectContaining({ type: "message.dispatch", ...fields }),
      ),
    );
    await expect.element(sideChatTabs).toHaveLength(openTabs);
  };

  await sendImageToSideChat();
  await sentMessage(
    {
      text: "what is this?",
      attachments: [expect.objectContaining({ type: "image", id: "upload-1" })],
      context: {
        version: 1,
        records: [expect.objectContaining({ kind: "image", attachmentId: "upload-1" })],
      },
    },
    1,
  );

  // A reply alone is enough to send.
  await page.getByRole("button", { name: "Reply to this response" }).first().click();
  await userEvent.click(editor);
  await insertText("/side ");
  await userEvent.keyboard("{Enter}");
  await sentMessage(
    {
      context: expect.objectContaining({
        records: [expect.objectContaining({ kind: "response" })],
      }),
    },
    2,
  );

  // A failed start puts the message back after the draft typed meanwhile.
  holdFork = true;
  await sendImageToSideChat();
  await insertText("next draft");
  await vi.waitFor(() =>
    expect(dispatchedCommands().filter((command) => command.type === "thread.fork")).toHaveLength(
      3,
    ),
  );
  await rejectPendingCommand("Side chats are paused.");
  await expect.element(image).toBeVisible();
  await vi.waitFor(() =>
    expect((editor.element() as HTMLElement).innerText.split("\n").filter(Boolean)).toEqual([
      "next draft",
      "/side what is this?",
    ]),
  );
});

it("/side in a thread pop-out starts nothing and keeps the draft", async () => {
  const thread = threadWithHistory("side-popout", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const prompt = "/side what is this?";
  useComposerDraftStore.getState().setPrompt(threadRef, prompt);

  expect(await openThreadPopout(threadRef, () => import("./threadPopoutChat"))).toBe(true);
  const popout = threadPopoutWindow(threadRef)!.document;
  const send = await vi.waitFor(() => {
    const button = popout.querySelector<HTMLButtonElement>('button[type="submit"]');
    expect(button?.disabled).toBe(false);
    return button!;
  });
  send.click();

  // The text once went to the thread as an ordinary message.
  await vi.waitFor(() =>
    expect(`${document.body.textContent}${popout.body.textContent}`).toContain(
      "Side chat not started",
    ),
  );
  expect(dispatchedCommands().map((sent) => sent.type)).not.toContain("message.dispatch");
  expect(readComposerDraftPrompt(threadRef)).toBe(prompt);
});

it("returns focus to the pop-out composer when one of its menus closes", async () => {
  const thread = threadWithHistory("menu-focus-popout", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  expect(await openThreadPopout(threadRef, () => import("./threadPopoutChat"))).toBe(true);
  const popoutWindow = threadPopoutWindow(threadRef)!;
  const popout = popoutWindow.document;
  const trigger = await vi.waitFor(() => {
    const button = popout.querySelector<HTMLButtonElement>('button[aria-label="GPT-5.4"]');
    expect(button).not.toBeNull();
    return button!;
  });
  // The main window keeps focus on its own field while the user works in the pop-out.
  const mainInput = document.body.appendChild(document.createElement("input"));
  using _mainInput = { [Symbol.dispose]: () => mainInput.remove() };
  mainInput.focus();

  await act(async () => {
    trigger.focus();
    trigger.click();
  });
  await vi.waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("true"));
  const PopoutKeyboardEvent = (popoutWindow as typeof window).KeyboardEvent;
  await act(async () => {
    popout.activeElement?.dispatchEvent(
      new PopoutKeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });

  await vi.waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("false"));
  await vi.waitFor(() =>
    expect(popout.activeElement?.getAttribute("contenteditable")).toBe("true"),
  );
});

it("copies selected Markdown and user context chips in a thread pop-out", async () => {
  const baseThread = threadWithHistory("copy-popout", 1);
  const messageContext = buildMessageContext({
    terminalContexts: [
      {
        id: "term-popout-1",
        threadId: baseThread.id,
        createdAt: "2026-01-01T00:00:00.000Z",
        terminalId: "default",
        terminalLabel: "Terminal 1",
        lineStart: 1,
        lineEnd: 2,
        text: "echo popout-context-ok",
      },
    ],
    reviewComments: [],
    previewAnnotations: [],
  })!;
  const terminalRecord = messageContext.records[0]!;
  const userMessageText = `Check ${formatComposerContextReference(terminalRecord)} please`;
  const firstUserItem = baseThread.items[0]!;
  const thread = {
    ...baseThread,
    items: [
      firstUserItem.type === "user_message"
        ? { ...firstUserItem, text: userMessageText, context: messageContext }
        : firstUserItem,
      ...baseThread.items.slice(1),
    ],
  };
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const answer = `Answer 0 for ${thread.id}.`;
  await expect.element(page.getByText(answer)).toBeVisible();

  expect(await openThreadPopout(threadRef, () => import("./threadPopoutChat"))).toBe(true);
  const popout = threadPopoutWindow(threadRef)!.document;
  const paragraph = await vi.waitFor(() => {
    const match = [...popout.querySelectorAll("p")].find((p) => p.textContent === answer);
    expect(match).toBeDefined();
    return match!;
  });
  const range = popout.createRange();
  range.selectNodeContents(paragraph);
  const selection = popout.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const clipboardData = new DataTransfer();
  paragraph.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, clipboardData }));

  // The handler once read the main window's selection and left the copy to the browser.
  expect(clipboardData.getData("text/plain")).toBe(answer);

  // Context chips were dropped because the handler read the main window's empty selection.
  window.getSelection()?.removeAllRanges();
  const userParagraph = await vi.waitFor(() => {
    const match = [...popout.querySelectorAll("p")].find(
      (p) => p.textContent?.includes("Check") && p.textContent?.includes("please"),
    );
    expect(match).toBeDefined();
    return match!;
  });
  const userRange = popout.createRange();
  userRange.selectNodeContents(userParagraph);
  selection.removeAllRanges();
  selection.addRange(userRange);
  const userClipboardData = new DataTransfer();
  userParagraph.dispatchEvent(
    new ClipboardEvent("copy", {
      bubbles: true,
      cancelable: true,
      clipboardData: userClipboardData,
    }),
  );

  expect(userClipboardData.getData("text/plain")).toBe(userMessageText);
  expect(
    decodeComposerContextFragment(userClipboardData.getData(COMPOSER_CONTEXT_CLIPBOARD_MIME))
      ?.records,
  ).toEqual([terminalRecord]);
});

it("accepts a suggested prompt when clicking the Tab hint", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const thread = threadWithHistory("thread-desktop-suggestion", 1);
  using _environment = installFakeEnvironment([thread], {
    settings: { promptSuggestionsEnabled: true },
  });
  using _suggestion = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion, () =>
    Stream.make({ runId: thread.runs[0]!.id, text: "Run the checks" }).pipe(
      Stream.concat(Stream.never),
    ),
  );
  await page.viewport(1280, 800);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await page.getByRole("button", { name: "Use suggested prompt" }).click();
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveFocus();
  await expect.element(editor).toHaveTextContent("Run the checks");
});

it("shows and accepts a suggested prompt on touch-only iPad and collapsed phone composers", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const thread = threadWithHistory("thread-touch-suggestion", 1);
  const runId = thread.runs[0]!.id;
  using _environment = installFakeEnvironment([thread], {
    settings: { promptSuggestionsEnabled: true },
  });
  using _suggestion = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion, () =>
    Stream.make({ runId, text: "Check the touch composer tests" }).pipe(
      Stream.concat(Stream.never),
    ),
  );
  const realMatchMedia = window.matchMedia.bind(window);
  using _touchOnly = vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    if (query === "(any-pointer: fine)" || query === "(pointer: coarse)") {
      return {
        matches: query === "(pointer: coarse)",
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      } as MediaQueryList;
    }
    return realMatchMedia(query);
  });
  await page.viewport(390, 844);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });

  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  // Collapsed phone composer surfaces the suggestion before expanding.
  await expect
    .element(page.getByRole("button", { name: "Expand composer" }))
    .toHaveTextContent("Check the touch composer tests");
  await page.getByRole("button", { name: "Expand composer" }).click();
  await page.getByRole("button", { name: "Use suggested prompt" }).click();
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveTextContent("Check the touch composer tests");
  await userEvent.click(editor);
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{Backspace}");
  await vi.waitFor(() => expect(editor.element().textContent).toBe(""));

  // At iPad width with no fine pointer, the expanded composer shows and accepts the suggestion.
  await page.viewport(820, 1180);
  await expect.element(page.getByText(/Check the touch composer tests/)).toBeVisible();
  await page.getByRole("button", { name: "Use suggested prompt" }).click();
  await expect.element(editor).toHaveTextContent("Check the touch composer tests");
});

it("pastes oversized local files as path chips in full access and keeps the limit error otherwise", async () => {
  const thread = threadWithHistory("oversized-local-paste", 1);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  await userEvent.click(editor);
  await insertText("extract this OLD please");
  await userEvent.keyboard(
    "{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{Shift>}{ArrowLeft}{ArrowLeft}{ArrowLeft}{/Shift}",
  );

  const archive = new File(["x"], "Fight Night Round 3 (USA).7z", {
    type: "application/x-7z-compressed",
  });
  Object.defineProperty(archive, "size", { value: 51 * 1024 * 1024 });
  const dispatchFilePaste = (files: File[]) => {
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        types: ["Files", "text/plain"],
        files,
        items: files.map((file) => ({
          kind: "file",
          type: file.type,
          getAsFile: () => file,
          webkitGetAsEntry: () => ({ isDirectory: false }),
        })),
        getData: (format: string) =>
          format === "text/plain" ? files.map((file) => file.name).join("\n") : "",
      },
    });
    editor.element().dispatchEvent(event);
  };

  {
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [],
      getPathForFile: (file: File) => `/tmp/${file.name}`,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([archive]);
    });
  }

  await expect
    .element(page.getByRole("button", { name: "Preview /tmp/Fight Night Round 3 (USA).7z" }))
    .toBeVisible();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "message.dispatch",
        text: "extract this [Fight Night Round 3 (USA).7z](/tmp/Fight%20Night%20Round%203%20%28USA%29.7z) please",
      }),
    ),
  );

  // Mixed ordinary-file + oversized local paste mid-prompt keeps both chips together at the caret.
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  await userEvent.click(editor);
  await insertText("check this please");
  await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}");
  const note = new File(["hello"], "note.txt", { type: "text/plain" });
  {
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [],
      getPathForFile: (file: File) => `/tmp/${file.name}`,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([note, archive]);
    });
  }
  await vi.waitFor(() =>
    expect(readComposerDraftPrompt(threadRef)).toMatch(
      /^check this \[note\.txt\]\(t3-context:\/\/v1\/file\/[^)]+\) \[Fight Night Round 3 \(USA\)\.7z\]\(\/tmp\/Fight%20Night%20Round%203%20%28USA%29\.7z\) please$/,
    ),
  );
  await act(() => {
    useComposerDraftStore.getState().clearComposerContent(threadRef);
  });

  // On a WSL local backend, Windows paths convert before insertion.
  {
    const toLocalBackendPath = vi.fn(async (_backendId: string, windowsPath: string) =>
      windowsPath.replace(/^C:\\Users\\test\\/, "/mnt/c/Users/test/").replaceAll("\\", "/"),
    );
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [{ id: "primary", runningDistro: "Ubuntu" }],
      getPathForFile: (file: File) => `C:\\Users\\test\\${file.name}`,
      toLocalBackendPath,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([archive]);
    });
    expect(toLocalBackendPath).toHaveBeenCalledWith(
      "primary",
      "C:\\Users\\test\\Fight Night Round 3 (USA).7z",
    );
    await expect
      .element(
        page.getByRole("button", {
          name: "Preview /mnt/c/Users/test/Fight Night Round 3 (USA).7z",
        }),
      )
      .toBeVisible();
  }

  // Outside full access, the same local file still hits the attachment size limit error.
  await act(() => {
    useComposerDraftStore.getState().clearComposerContent(threadRef);
  });
  // The execution host now owns this setting, including changes from another window.
  await act(async () => {
    await publishRuntimeMode(thread.id, "approval-required");
  });
  {
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [],
      getPathForFile: (file: File) => `/tmp/${file.name}`,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([archive]);
    });
  }
  await expect.element(page.getByText(/exceeds the .* attachment limit\./)).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Preview /tmp/Fight Night Round 3 (USA).7z" }))
    .not.toBeInTheDocument();
});

it("opening the right panel keeps the chat on screen", async () => {
  const thread = threadWithHistory("thread-panel", 1);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();

  act(() => useRightPanelStore.getState().open(scopeThreadRef(ENVIRONMENT_ID, thread.id), "diff"));

  // The chat once rendered forever here, and the app's error screen replaced both.
  await vi.waitFor(() =>
    expect(document.querySelector("[data-active-tab='true']")).toHaveTextContent("Diff"),
  );
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
});

it("leaves a deleted thread's link when the environment has no other threads", async () => {
  const deleted = { ...threadWithHistory("thread-deleted", 1), deleted: true as const };
  using _environment = installFakeEnvironment([deleted]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const deletedPath = `/${ENVIRONMENT_ID}/${deleted.id}`;
  const router = getRouter(createMemoryHistory({ initialEntries: [deletedPath] }));
  await router.load();
  const leftDeletedThread = new Promise<string>((resolve) => {
    const unsubscribe = router.history.subscribe(() => {
      if (router.history.location.pathname === deletedPath) return;
      unsubscribe();
      resolve(router.history.location.pathname);
    });
  });
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });

  expect(await leftDeletedThread).toBe("/");
});

it("a delegated thread names its source by the environment's current name in both places", async () => {
  // The source was renamed after it delegated, and this client is connected to it.
  const delegated = {
    ...threadWithHistory("thread-delegated", 1),
    linkOrigin: { sessionId: "session-source", label: "T3 Code · old-name", access: "full-access" },
    delegatedFrom: {
      environmentId: ENVIRONMENT_ID,
      threadId: ThreadId.make("parent"),
      title: "Parent",
    },
  } as const;
  using _environment = installFakeEnvironment([delegated]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${delegated.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });

  await expect.element(page.getByText("Subagent of")).toBeVisible();
  await expect
    .element(page.getByText(/^From /), { timeout: 5_000 })
    .toHaveTextContent("From Render scenarios");
});

it("a sent message keeps its prompt in the saved draft until its file finishes uploading", async () => {
  const thread = threadWithHistory("thread-56383", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  using _mint = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
    Effect.succeed({ attachmentId: "upload-1", relativeUrl: "/upload", expiresAt: 0 }),
  );
  // The upload never finishes, as on a slow link when the page reloads.
  using _send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(() => {});
  const editor = page.getByTestId("composer-editor");
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await userEvent.click(editor);
  const input = document.querySelector<HTMLInputElement>(
    'form[data-chat-composer-form] input[type="file"]',
  );
  const files = new DataTransfer();
  files.items.add(new File(["step 1 took 9s\n"], "build.log", { type: "text/plain" }));
  input!.files = files.files;
  input!.dispatchEvent(new Event("change", { bubbles: true }));
  await expect.element(page.getByText("build.log").first()).toBeVisible();

  await userEvent.click(editor);
  await insertText("Summarise the slowest steps");
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("Sending…").first()).toBeVisible();

  expect(dispatchedCommands().map((sent) => sent.type)).not.toContain("message.dispatch");
  // The composer is empty again; a reload must still bring back the unsent prompt.
  expect(readComposerDraftPrompt(threadRef)).toBe("");
  window.dispatchEvent(new Event("beforeunload"));
  await useComposerDraftStore.persist.rehydrate();
  expect(readComposerDraftPrompt(threadRef)).toContain("Summarise the slowest steps");
});

it("recovers a saved voice recording from IndexedDB when reloaded mid-upload", async () => {
  const thread = threadWithHistory("thread-voice-reload", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const recording = new File([new Uint8Array(32_044)], "recording-1700000000000.wav", {
    type: "audio/wav",
  });
  saveVoiceRecording(recording);
  using _cleanup = { [Symbol.dispose]: () => forgetVoiceRecording(recording.name) };
  await vi.waitFor(async () =>
    expect(
      await readVoiceRecording({ name: recording.name, sizeBytes: recording.size }),
    ).not.toBeNull(),
  );

  useComposerDraftStore.getState().addFiles(threadRef, [
    {
      type: "file",
      id: "voice-reload-1",
      name: recording.name,
      mimeType: "audio/wav",
      sizeBytes: recording.size,
      file: recording,
    },
  ]);
  window.dispatchEvent(new Event("beforeunload"));
  await useComposerDraftStore.persist.rehydrate();
  const hydrated = useComposerDraftStore.getState().getComposerDraft(threadRef)?.files[0];
  expect(hydrated && composerFileNeedsReattach(hydrated)).toBe(true);

  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  using _uploads = acceptAttachmentUploads();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  await vi.waitFor(() => {
    const recovered = useComposerDraftStore.getState().getComposerDraft(threadRef)?.files[0];
    expect(recovered?.file).toBeInstanceOf(File);
    expect(recovered?.uploadedAttachmentId).toBe("upload-1");
  });
  await expect.element(page.getByText("Attach again")).not.toBeInTheDocument();
});

// regression: #57058 clicking the open thread's sidebar row again left focus on the row
it("clicking the open thread's sidebar row again keeps the composer ready to type", async () => {
  await page.viewport(1400, 900);
  const alpha = threadWithHistory("refocus-alpha", 1);
  const beta = threadWithHistory("refocus-beta", 1);
  using _environment = installFakeEnvironment([alpha, beta]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${alpha.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const betaKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, beta.id));
  const betaRow = page.elementLocator(
    await vi.waitFor(() => {
      const row = document.querySelector<HTMLElement>(
        `[role="button"][data-sidebar-row="${betaKey}"]`,
      );
      expect(row).not.toBeNull();
      return row!;
    }),
  );
  await expect.element(betaRow).toBeVisible();

  await userEvent.click(betaRow);
  await vi.waitFor(() => expect(router.state.location.pathname).toContain(beta.id));
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveFocus();

  await userEvent.click(betaRow);
  await expect.element(editor).toHaveFocus();
});

it("F2 right after clicking the open thread's sidebar row still starts its rename", async () => {
  await page.viewport(1400, 900);
  const alpha = threadWithHistory("rename-alpha", 1);
  const beta = threadWithHistory("rename-beta", 1);
  using _environment = installFakeEnvironment([alpha, beta]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${beta.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const betaKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, beta.id));
  const betaRow = page.elementLocator(
    await vi.waitFor(() => {
      const row = document.querySelector<HTMLElement>(
        `[role="button"][data-sidebar-row="${betaKey}"]`,
      );
      expect(row).not.toBeNull();
      return row!;
    }),
  );
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveFocus();

  await userEvent.click(betaRow);
  await expect.element(editor).toHaveFocus();
  const focusedKeys: string[] = [];
  const recordKey = (event: Event) => {
    if (event instanceof KeyboardEvent) focusedKeys.push(event.key);
  };
  editor.element().addEventListener("keydown", recordKey);
  await userEvent.keyboard("{F2}");
  editor.element().removeEventListener("keydown", recordKey);
  await vi.waitFor(() =>
    expect(document.querySelector(`[data-sidebar-row="${betaKey}"] input`)).toHaveFocus(),
  );
  // The focused surface (a terminal, when one has focus) must not also receive the F2.
  expect(focusedKeys).toEqual([]);
});

it("/fork in an embedded side chat forks from its last completed response", async () => {
  await page.viewport(1400, 900);
  const parent = threadWithHistory("parent-fork", 1);
  const sideChat = { ...threadWithHistory("side-fork", 1), sideChatOf: parent.id };
  const parentRef = scopeThreadRef(ENVIRONMENT_ID, parent.id);
  const sideChatRef = scopeThreadRef(ENVIRONMENT_ID, sideChat.id);
  using _environment = installFakeEnvironment([parent, sideChat], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${parent.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${parent.id}.`)).toBeVisible();
  act(() => useRightPanelStore.getState().openThread(parentRef, sideChat.id));
  await expect.element(page.getByText(`Answer 0 for ${sideChat.id}.`)).toBeVisible();

  const sideEditor = page.getByTestId("side-thread-pane").getByTestId("composer-editor");
  await userEvent.click(sideEditor);
  await insertText("/fork");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => {
    expect(
      dispatchedCommands().find((command) => command.type === "thread.fork"),
      "side chat /fork dispatches thread.fork",
    ).toEqual(
      expect.objectContaining({
        sourceThreadId: sideChat.id,
        sourcePoint: { type: "run", runId: sideChat.runs[0]!.id },
      }),
    );
  });
  await expect
    .element(page.getByRole("textbox", { name: `Message ${sideChat.title} fork`, exact: true }))
    .toBeVisible();
  expect(readComposerDraftPrompt(sideChatRef)).toBe("");
});

it("dashboard input follows the active editor across dock changes", async () => {
  // The virtualized thread list needs the dashboard's actual layout to measure its viewport.
  const { default: styles } = await import("~/index.css?inline");
  const coordinator = {
    ...threadWithHistory("project-coordinator:atlas", 1),
    runtimeMode: "approval-required" as const,
  };
  const topic = threadWithHistory("Archive", 1);
  using _environment = installFakeEnvironment([coordinator, topic], {
    projectDashboard: true,
    acceptCommands: true,
    holdCommand: (cmd) => cmd.type === "thread.runtime-mode.set" && cmd.runtimeMode === "auto",
  });
  using _safety = answerRpc(WS_METHODS.projectSafety, () =>
    Effect.succeed({
      marker: {
        registry: ENVIRONMENT_ID,
        logicalId: "atlas",
        revision: 1,
        activity: 0,
        questions: 0,
      },
    }),
  );
  using _queueSnapshot = answerRpc(WS_METHODS.projectQueue, () =>
    Effect.succeed({
      at: 12345,
      workload: { busy: 1, reserved: 1, unconfirmed: 1, native: 0, remote: 0 },
      oversight: [
        {
          id: topic.id,
          title: "Archive",
          issues: ["Blocked queue"],
          status: "queued",
          run: "held",
          childBlocked: false,
          archived: false,
        },
      ],
      objectives: [{ id: topic.id, accepted: false, ready: false, canAccept: false, blockers: [] }],
      receipts: [
        { id: topic.id, message: "question/simulation", status: "Unconfirmed" },
        {
          id: topic.id,
          message: "question/historical",
          status: "Answered → " + coordinator.id + " · permission r3",
        },
      ],
      rows: [
        {
          id: topic.id,
          count: 3,
          held: 1,
          human: 1,
          oldestMs: 420000,
          heldMs: 60000,
          starved: 1,
          legacy: 0,
        },
      ],
    }),
  );
  let familyRevision = 1;
  using _familyPermissions = answerRpc(WS_METHODS.projectPermissions, () =>
    Effect.succeed(
      [coordinator, topic].map((item) => ({
        id: item.id,
        title: item.title,
        mode: "full-access",
        revision: familyRevision,
        archived: false,
        provider: false,
        parent: item === topic ? coordinator.id : null,
        supervisor: null,
        held: false,
        queueRevision: 0,
        restricted: false,
        managed: false,
      })),
    ),
  );
  using _exchanges = answerRpc(WS_METHODS.projectExchanges, () =>
    Effect.succeed([
      {
        id: "agent-message",
        sender: topic.id,
        recipient: coordinator.id,
        at: "2026-12-21T00:00:00Z",
        run: "r",
        status: "interrupted",
        attempts: 2,
        providerTurnRecorded: true,
        permissionRevision: 1,
      },
    ]),
  );
  const journalIds: string[] = [];
  using _journal = answerRpc(
    WS_METHODS.projectJournal,
    ({ operation }: { operation: { id: string; type: string; text: string } }) => {
      if (operation.type === "inbox")
        return Effect.succeed([
          {
            sequence: 9,
            id: "human",
            messageId: "q",
            kind: "escalate",
            version: 1,
            origin: "operator",
            sender: topic.id,
            recipient: null,
            path: [topic.id, coordinator.id],
            text: "What should we prioritize?",
            reason: "Review scope",
            actor: "operator",
            at: "2026-12-21T00:00:00Z",
            priority: 1,
            permissionRevision: 0,
            recipientRevision: 0,
            revision: 1,
            device: "test",
            route: null,
          },
        ]);
      journalIds.push(operation.id);
      if (journalIds.length === 1)
        return Effect.fail(new ProjectOwnershipError({ message: "Connection dropped" }));
      return Effect.succeed([
        {
          sequence: 1,
          id: operation.id,
          messageId: operation.id,
          kind: "post",
          version: 1,
          origin: "operator",
          sender: topic.id,
          recipient: coordinator.id,
          text: operation.text,
          actor: "operator",
          at: "2026-12-21T00:00:00Z",
          priority: 1,
          permissionRevision: 0,
          recipientRevision: 0,
          revision: 1,
          device: "test",
          route: null,
        },
      ]);
    },
  );
  const edits: unknown[] = [];
  using _write = answerRpc(WS_METHODS.projectOwnershipChange, (input: { edit: unknown }) => {
    edits.push(input.edit);
    return Effect.succeed({});
  });
  using _ownership = answerRpc(WS_METHODS.subscribeProjectOwnership, () =>
    Stream.make({
      owner: PROJECT_ID,
      registry: ENVIRONMENT_ID,
      members: [PROJECT_ID],
      outline: {
        version: 1,
        coordinator: coordinator.id,
        title: "Build the valley",
        sections: [
          { title: "Generate terrain", objective: "Build the first mountain layer" },
          { title: "Export", objective: "Save the image", after: [1] },
        ],
      },
      decisionLog: [
        {
          id: "d",
          at: "2026-12-21T00:00:00Z",
          actor: "operator",
          device: "test",
          source: topic.id,
          statement: "Separate worktrees",
          rationale: "Protect main checkout",
          question: null,
          supersedes: null,
        },
      ],
      logicalId: "atlas",
      revision: 1,
      coordinator: { ready: true, threadId: coordinator.id },
    }),
  );
  await page.viewport(1440, 900);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    projectDashboardEnabled: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/dashboard/${ENVIRONMENT_ID}/${PROJECT_ID}`] }),
  );
  await router.load();
  await using _app = await render(
    <>
      <style>{styles}</style>
      <AppRoot router={router} />
    </>,
    { router: false },
  );
  const direct = page.getByTestId("composer-editor").first();
  await expect.element(direct).toBeVisible();
  const openControls = async (name: RegExp) => {
    await page.getByRole("button", { name: "More project views" }).click();
    await page.getByRole("menuitem", { name }).click();
  };
  const backToThreads = () => page.getByRole("button", { name: "Back to threads" }).click();
  await expect.element(page.getByRole("button", { name: "New topic" })).toHaveLength(0);
  await expect.element(page.getByText(/Queued messages are held/).first()).toBeVisible();
  const question = page.getByText("1 question for you");
  await expect.element(question).toBeVisible();
  expect(question.element().closest(".project-dashboard-chat")).not.toBeNull();
  await page.getByRole("button", { name: "Plans", exact: true }).click();
  await expect.element(page.getByText("No approved plans yet")).toBeVisible();
  const review = page.getByRole("region", { name: "Proposed project plan" });
  expect(review.element().closest(".project-dashboard-chat")).not.toBeNull();
  await review.getByText(/Build the valley/).click();
  await expect.element(page.getByText("Build the first mountain layer")).toBeVisible();
  await expect.element(page.getByRole("button", { name: /^Inbox/ })).toHaveLength(0);
  await expect.element(page.getByRole("button", { name: /Propose topic/ })).toHaveLength(0);
  await expect.element(page.getByRole("button", { name: "Approve plan" })).toHaveLength(0);
  await expect.element(review.getByText("Save the image")).toBeVisible();
  const approvals: unknown[] = [];
  using _approval = answerRpc(WS_METHODS.projectPlan, (input) => {
    approvals.push(input);
    return Effect.succeed({});
  });
  await page.getByRole("button", { name: "Approve project plan" }).click();
  await expect
    .poll(() => approvals)
    .toEqual([
      expect.objectContaining({
        revision: 1,
        operation: { type: "approveOutline", version: 1 },
      }),
    ]);
  await backToThreads();
  await openControls(/^Goals & blockers/);
  await expect.element(page.getByText("To-do list", { exact: true })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: /Accept this run|Reopen goal|Review outcomes/ }))
    .toHaveLength(0);
  await expect.element(page.getByText(/Queued messages are held/).last()).toBeVisible();
  await backToThreads();
  await openControls(/^Delegation/);
  await expect.element(page.getByText(/2 of 4 slots free/).first()).toBeVisible();
  await expect
    .element(page.getByRole("radio", { name: "Autonomous orchestration", exact: true }))
    .toBeVisible();
  await backToThreads();
  await openControls(/^Project decisions/);
  const decisionSearch = page.getByRole("searchbox", { name: "Search decisions" });
  await decisionSearch.fill("unrelated");
  await expect.element(page.getByText("Protect main checkout")).toHaveLength(0);
  await openControls(/^Project settings/);
  await expect.element(direct).toBeVisible();
  await expect.element(page.getByRole("combobox", { name: "Default mode" })).toHaveLength(0);
  await openControls(/^Project decisions/);
  await expect.element(decisionSearch).toHaveValue("unrelated");
  await decisionSearch.fill("worktrees");
  await expect.element(page.getByText("Protect main checkout")).toBeVisible();
  await backToThreads();
  await page
    .getByRole("navigation", { name: "Project views" })
    .getByRole("button", { name: "Queue", exact: true })
    .click();
  await expect.element(page.getByText("Unconfirmed", { exact: true })).toBeVisible();
  await expect.element(page.getByText(/Oldest waiting/)).toBeVisible();
  await expect.element(page.getByText("3 messages waiting")).toBeVisible();
  await expect.element(page.getByText(/1 delayed/)).toBeVisible();
  await expect.element(page.getByText("Answered", { exact: true })).not.toBeVisible();
  await page.getByText("Recent deliveries").click();
  await expect.element(page.getByText("Answered", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Question · Orchestrator", { exact: true })).toBeVisible();
  await expect.element(page.getByText(/permission r3|question\/historical/)).toHaveLength(0);
  await page.getByRole("button", { name: "Queue settings" }).click();
  await expect.element(page.getByRole("combobox", { name: /Raise agent message/ })).toBeVisible();
  await backToThreads();
  await openControls(/^Project settings/);
  await userEvent.click(
    Array.from(
      document.querySelectorAll<HTMLElement>(".project-control-pane:not([hidden]) summary"),
    ).find((element) => element.textContent?.trim() === "Advanced")!,
  );
  await page.getByRole("button", { name: "Choose agents" }).click();
  await page.getByRole("button", { name: "Select all", exact: true }).click();
  await page.getByRole("button", { name: "Review restrictions (2)" }).click();
  await page
    .getByRole("group", { name: "Confirm restrictions" })
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await page.getByRole("button", { name: "Review restrictions (2)" }).click();
  familyRevision++;
  await page.getByRole("button", { name: "Apply restrictions (2)" }).click();
  await expect.element(page.getByText(/The family changed or the owner is offline/)).toBeVisible();
  await backToThreads();
  await expect.element(page.getByRole("button", { name: "Inbox", exact: true })).toHaveLength(0);
  await page.getByRole("button", { name: "Answer", exact: true }).click();
  await page.getByRole("button", { name: "Load agent exchanges" }).click();
  await expect
    .element(page.getByText(/Current run · interrupted · 2 known starts · Provider turn recorded/))
    .toBeVisible();
  await expect.element(page.getByRole("button", { name: "For you", exact: true })).toBeVisible();
  await page.getByText("New supervisor note", { exact: true }).click();
  await page.getByRole("combobox", { name: "Source thread" }).selectOptions(topic.id);
  await page.getByRole("textbox", { name: "Supervisor note" }).fill("Review checkpoint");
  await page.getByRole("button", { name: "Record note" }).click();
  await expect.element(page.getByRole("button", { name: "Retry same request" })).toBeVisible();
  await backToThreads();
  await page.getByText("Orchestrator activity", { exact: true }).click();
  await page.getByRole("button", { name: "Questions & history" }).click();
  await page.getByText("Orchestrator activity", { exact: true }).click();
  await page.getByRole("button", { name: "Retry same request" }).click();
  await expect.element(page.getByRole("button", { name: "Acknowledge manually" })).toBeVisible();
  expect(journalIds).toHaveLength(2);
  expect(journalIds[0]).toBe(journalIds[1]);
  await page.getByRole("button", { name: "For you", exact: true }).click();
  await expect.element(page.getByText("Questions for you", { exact: true })).toBeVisible();
  await expect.element(page.getByText("What should we prioritize?", { exact: true })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Record answer" })).toBeDisabled();
  await page
    .getByRole("textbox", { name: "Response or recommendation" })
    .fill("Keep current scope");
  await expect.element(page.getByRole("button", { name: "Record answer" })).toBeEnabled();
  await expect.element(page.getByRole("button", { name: "Escalate to human" })).toHaveLength(0);
  await expect.element(direct).not.toHaveTextContent("What should we prioritize?");
  await backToThreads();
  await expect.element(page.getByRole("textbox", { name: "Topic name" })).toHaveLength(0);
  await page.getByRole("button", { name: "Edit Thread Archive" }).click();
  await page.getByRole("button", { name: "Move", exact: true }).click();
  await expect
    .element(page.getByRole("button", { name: "Keep current supervisor" }))
    .toBeDisabled();
  await page.getByRole("combobox", { name: "Move to" }).selectOptions("");
  await expect.element(page.getByRole("button", { name: "Keep current supervisor" })).toBeEnabled();
  await expect
    .element(page.getByRole("button", { name: "Transfer to destination supervisor" }))
    .toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(edits).toHaveLength(0);
  for (const choice of ["keep", "transfer"]) {
    await page.getByRole("button", { name: "Edit Thread Archive" }).click();
    await page.getByRole("button", { name: "Move", exact: true }).click();
    await page.getByRole("combobox", { name: "Move to" }).selectOptions("");
    await page
      .getByRole("button", {
        name: choice === "keep" ? "Keep current supervisor" : "Transfer to destination supervisor",
      })
      .click();
    await expect
      .poll(() => edits.at(-1))
      .toMatchObject({ type: "move", ids: [topic.id], parent: null, choice });
  }
  const views = page.getByRole("navigation", { name: "Project views" });
  const activityHeader = page.getByText("Orchestrator activity", { exact: true });
  await activityHeader.click();
  for (const name of [/^Plans/, /^Queue/, /^Threads/]) {
    const tab = views.getByRole("button", { name });
    await tab.click();
    await expect.element(tab).toHaveAttribute("aria-pressed", "true");
    await expect
      .element(page.getByRole("button", { name: "Open full conversation" }))
      .toBeVisible();
    await expect.element(direct).toBeVisible();
  }
  await activityHeader.click();
  const pause = page.getByRole("button", { name: "Pause queue" });
  expect(pause.element().closest(".dashboard-chat-title")).not.toBeNull();
  await pause.click();
  await expect.element(page.getByTestId("composer-editor")).toHaveLength(1);
  await expect
    .poll(() =>
      dispatchedCommands().some(
        (cmd) =>
          cmd.type === "thread.metadata.update" &&
          cmd.threadId === coordinator.id &&
          cmd.queueControl?.paused &&
          cmd.queueControl.expectedRevision === 0,
      ),
    )
    .toBe(true);
  await userEvent.click(direct);
  await userEvent.keyboard("Direct draft");
  const pin = page.getByText("Orchestrator activity", { exact: true });
  await pin.click();
  await page.getByRole("button", { name: "Open full conversation" }).click();
  const detail = page.getByTestId("composer-editor").nth(1);
  await expect.element(detail).toBeVisible();
  expect(document.activeElement).toBe(direct.element());
  await userEvent.keyboard("{F6}");
  expect(document.activeElement === detail.element()).toBe(true);
  await userEvent.keyboard("Activity draft");
  await expect.element(detail).toHaveTextContent("Activity draft");
  await expect.element(direct).toHaveTextContent("Direct draft");

  await userEvent.keyboard("{Shift>}{F6}{/Shift}");
  expect(document.activeElement === direct.element()).toBe(true);
  await userEvent.keyboard("{Control>}f{/Control}");
  const find = page.getByRole("search", { name: "Find in thread" });
  await expect.element(find).toHaveLength(1);
  expect(
    find.element().closest("[data-dashboard-composer]")?.getAttribute("data-dashboard-composer"),
  ).toBe("direct");
  await page.getByRole("button", { name: "Close find" }).click();
  const openMode = async (which: number, mode: string) => {
    const triggers = document.querySelectorAll<HTMLButtonElement>(
      "[data-chat-provider-model-picker]",
    );
    await userEvent.click(triggers[which]!);
    const trigger = page.getByRole("button", { name: `Permissions: ${mode}`, exact: true });
    await expect.element(trigger).toHaveAttribute("data-composer-permissions-trigger");
    await trigger.click();
  };
  await expect.element(page.getByRole("button", { name: /^Permissions:/ })).toHaveLength(0);
  await openMode(1, "Supervised");
  await page.getByRole("menuitemradio", { name: "Auto-accept edits" }).click();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByText(/Explicit override|Elevated/)).toHaveLength(0);
  expect(dispatchedCommands().filter((cmd) => cmd.type === "thread.runtime-mode.set")).toHaveLength(
    1,
  );
  expect(dispatchedCommands().find((cmd) => cmd.type === "thread.runtime-mode.set")).toMatchObject({
    expectedPermissionRevision: 0,
    expectedRuntimeMode: "approval-required",
  });
  await openMode(0, "Auto-accept edits");
  await page.getByRole("menuitemradio", { name: "Supervised" }).click();
  await userEvent.keyboard("{Escape}");
  await openMode(0, "Supervised");
  await page.getByRole("menuitemradio", { name: "Auto", exact: true }).click();
  await expect.element(page.getByText(/Saving permissions/)).toHaveLength(2);
  await vi.waitFor(() =>
    expect(
      dispatchedCommands().filter((cmd) => cmd.type === "thread.runtime-mode.set"),
    ).toHaveLength(3),
  );
  await rejectPendingCommand("Host refused the change");
  await expect.element(page.getByText(/Saving permissions/)).toHaveLength(0);
  await userEvent.keyboard("{Escape}");
  await openMode(1, "Supervised");
  await userEvent.keyboard("{Escape}");
  await userEvent.keyboard("{Escape}");
  const sort = page.getByRole("button", { name: "Filter and sort" });
  await sort.click();
  await page.getByRole("menuitemradio", { name: "Title", exact: true }).click();
  await userEvent.keyboard("{Escape}");
  await page.getByRole("button", { name: /^Thread Archive/ }).click();
  await expect.element(detail).not.toHaveTextContent("Activity draft");
  await page.getByRole("button", { name: "Previous thread" }).click();
  await expect.element(detail).toHaveTextContent("Activity draft");
  await expect.element(direct).toHaveTextContent("Direct draft");
  await router.navigate({ to: `/${ENVIRONMENT_ID}/${topic.id}` });
  await expect.element(page.getByTestId("composer-editor")).toHaveLength(1);
  await router.navigate({
    to: "/dashboard/$environmentId/$projectId",
    params: { environmentId: ENVIRONMENT_ID, projectId: PROJECT_ID },
  });
  await expect.element(detail).toHaveTextContent("Activity draft");
  await expect.element(direct).toHaveTextContent("Direct draft");
  await sort.click();
  await expect
    .element(page.getByRole("menuitemradio", { name: "Title", exact: true }))
    .toHaveAttribute("aria-checked", "true");
  await userEvent.keyboard("{Escape}");
  await openControls(/^Delegation/);
  await page.getByRole("button", { name: "Limit agent access" }).click();
  await page.getByRole("button", { name: "Choose agents" }).click();
  await page.getByRole("button", { name: "Select all", exact: true }).click();
  await page.getByRole("checkbox", { name: "Also pause selected queues" }).click();
  await page.getByRole("button", { name: "Review restrictions (2)" }).click();
  const beforeBatch = dispatchedCommands().length;
  await page.getByRole("button", { name: "Apply restrictions (2)" }).click();
  await expect
    .element(page.getByText(/Queue paused, Restriction requested, Queue pause unconfirmed/))
    .toHaveLength(2);
  await expect.element(page.getByText("Still above limit", { exact: true })).toHaveLength(2);
  const batch = dispatchedCommands().slice(beforeBatch);
  for (const threadId of [coordinator.id, topic.id]) {
    expect(batch).toContainEqual(
      expect.objectContaining({ threadId, queueControl: { paused: true, expectedRevision: 0 } }),
    );
    expect(batch).toContainEqual(
      expect.objectContaining({
        threadId,
        runtimeMode: "approval-required",
        expectedPermissionRevision: familyRevision,
        expectedRuntimeMode: "full-access",
      }),
    );
  }
  await backToThreads();
  await page.getByRole("button", { name: "Close thread panel" }).click();
  await expect.element(page.getByTestId("composer-editor")).toHaveLength(1);
  expect(dispatchedCommands().some((cmd) => cmd.type === "thread.create")).toBe(false);
});

it("dashboard mirrors a topic approval without blocking the direct composer", async () => {
  // The virtualized thread list needs the dashboard's actual layout to measure its viewport.
  const { default: styles } = await import("~/index.css?inline");
  const coordinator = {
    ...threadWithHistory("project-coordinator:decisions", 1),
    permissionHistory: [
      {
        id: CommandId.make("previous-choice"),
        at: "2026-01-01T00:00:00.000Z",
        mode: "approval-required",
        previous: "auto",
        source: "explicit",
        actor: "Test user",
        device: "Test desktop",
      },
    ] as const,
    runtimeMode: "approval-required" as const,
  };
  const topic = {
    ...threadWithHistory("Landscape", 1),
    title: "Landscape renderer",
    runtimeRequests: [
      {
        id: RuntimeRequestId.make("pending-command"),
        nodeId: NodeId.make("node"),
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "command",
        status: "pending",
        responseCapability: { type: "live", providerSessionId: ProviderSessionId.make("session") },
        createdAt: DateTime.makeUnsafe(0),
        resolvedAt: null,
      },
    ] as const,
  };

  using _environment = installFakeEnvironment([coordinator, topic], {
    projectDashboard: true,
    acceptCommands: true,
    holdCommand: (cmd) => cmd.type === "runtime-request.respond",
  });
  using _ownership = answerRpc(WS_METHODS.subscribeProjectOwnership, () =>
    Stream.make({
      owner: PROJECT_ID,
      registry: ENVIRONMENT_ID,
      members: [PROJECT_ID],
      logicalId: "atlas",
      revision: 1,
      topics: {
        version: 1,
        journal: [],
        undo: null,
        rows: [
          {
            id: topic.id,
            kind: "persistent",
            priority: 2,
            parent: null,
            supervisor: coordinator.id,
            references: [],
            dependsOn: [],
          },
        ],
      },
      coordinator: { ready: true, threadId: coordinator.id },
    }),
  );
  await page.viewport(1440, 900);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    projectDashboardEnabled: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/dashboard/${ENVIRONMENT_ID}/${PROJECT_ID}`] }),
  );
  await router.load();
  await using _app = await render(
    <>
      <style>{styles}</style>
      <AppRoot router={router} />
    </>,
    { router: false },
  );

  const card = page.getByRole("region", { name: /Approval from Landscape renderer · / });
  await expect.element(card).toBeVisible();
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  await card.getByRole("button", { name: "Approve", exact: true }).click();
  await vi.waitFor(() =>
    expect(dispatchedCommands().filter((cmd) => cmd.type === "runtime-request.respond")).toEqual([
      expect.objectContaining({ threadId: topic.id }),
    ]),
  );
  await rejectPendingCommand("Host rejected");
  await expect.element(card.getByRole("button", { name: "Decline", exact: true })).toBeEnabled();
});
it("dashboard approvals share pending decisions and recover after host rejection", async () => {
  // The virtualized thread list needs the dashboard's actual layout to measure its viewport.
  const { default: styles } = await import("~/index.css?inline");
  const coordinator = {
    ...threadWithHistory("project-coordinator:decisions", 1),
    permissionHistory: [
      {
        id: CommandId.make("previous-choice"),
        at: "2026-01-01T00:00:00.000Z",
        mode: "approval-required",
        previous: "auto",
        source: "explicit",
        actor: "Test user",
        device: "Test desktop",
      },
    ] as const,
    runtimeMode: "approval-required" as const,
    runtimeRequests: [
      {
        id: RuntimeRequestId.make("pending-command"),
        nodeId: NodeId.make("node"),
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "command",
        status: "pending",
        responseCapability: { type: "live", providerSessionId: ProviderSessionId.make("session") },
        createdAt: DateTime.makeUnsafe(0),
        resolvedAt: null,
      },
    ] as const,
  };
  const topic = threadWithHistory("Archive", 1);
  using _environment = installFakeEnvironment([coordinator, topic], {
    projectDashboard: true,
    acceptCommands: true,
    holdCommand: (cmd) => cmd.type === "runtime-request.respond",
  });
  using _exchanges = answerRpc(WS_METHODS.projectExchanges, () =>
    Effect.succeed([
      {
        id: "agent-message",
        sender: topic.id,
        recipient: coordinator.id,
        at: "2026-12-21T00:00:00Z",
        run: "r",
        status: "interrupted",
        attempts: 2,
        providerTurnRecorded: true,
        permissionRevision: 1,
      },
    ]),
  );
  const journalIds: string[] = [];
  using _journal = answerRpc(
    WS_METHODS.projectJournal,
    ({ operation }: { operation: { id: string; type: string; text: string } }) => {
      journalIds.push(operation.id);
      if (journalIds.length === 1)
        return Effect.fail(new ProjectOwnershipError({ message: "Connection dropped" }));
      return Effect.succeed([
        {
          sequence: 1,
          id: operation.id,
          messageId: operation.id,
          kind: "post",
          version: 1,
          origin: "operator",
          sender: topic.id,
          recipient: coordinator.id,
          text: operation.text,
          actor: "operator",
          at: "2026-12-21T00:00:00Z",
          priority: 1,
          permissionRevision: 0,
          recipientRevision: 0,
          revision: 1,
          device: "test",
          route: null,
        },
      ]);
    },
  );
  const edits: unknown[] = [];
  using _write = answerRpc(WS_METHODS.projectOwnershipChange, (input: { edit: unknown }) => {
    edits.push(input.edit);
    if (edits.length === 3)
      return Effect.fail(new ProjectOwnershipError({ message: "Topic temporarily unavailable" }));
    return Effect.succeed({});
  });
  using _ownership = answerRpc(WS_METHODS.subscribeProjectOwnership, () =>
    Stream.make({
      owner: PROJECT_ID,
      registry: ENVIRONMENT_ID,
      members: [PROJECT_ID],
      logicalId: "atlas",
      revision: 1,
      coordinator: { ready: true, threadId: coordinator.id },
    }),
  );
  await page.viewport(1440, 900);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    projectDashboardEnabled: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/dashboard/${ENVIRONMENT_ID}/${PROJECT_ID}`] }),
  );
  await router.load();
  await using _app = await render(
    <>
      <style>{styles}</style>
      <AppRoot router={router} />
    </>,
    { router: false },
  );

  await page.getByText("Orchestrator activity", { exact: true }).click();
  await page.getByRole("button", { name: "Open full conversation" }).click();
  const approve = page.getByRole("button", { name: "Approve", exact: true });
  const decline = page.getByRole("button", { name: "Decline", exact: true });
  await expect.element(approve).toHaveLength(2);
  const history = page.getByText("Recent permission changes", { exact: true });
  await expect.element(history).toHaveLength(2);
  await history.first().click();
  await expect.element(page.getByText(/Test user/).first()).toBeVisible();
  await history.first().click();
  await approve.last().click();
  await expect.element(decline.first()).toBeDisabled();
  await vi.waitFor(() =>
    expect(
      dispatchedCommands().filter((cmd) => cmd.type === "runtime-request.respond"),
    ).toHaveLength(1),
  );
  await rejectPendingCommand("Host denied approval");
  await expect.element(decline.first()).toBeEnabled();
  await decline.first().click();
  await expect.element(approve.last()).toBeDisabled();
  await vi.waitFor(() =>
    expect(
      dispatchedCommands().filter((cmd) => cmd.type === "runtime-request.respond"),
    ).toHaveLength(2),
  );
  await rejectPendingCommand("Already resolved by another device");
});

it("dashboard groups related threads and preserves sibling priority when folded", async () => {
  const { default: styles } = await import("~/index.css?inline");
  const coordinator = {
    ...threadWithHistory("project-coordinator:landscape", 1),
    runtimeMode: "approval-required" as const,
  };
  const groups = [
    ["Landscape generation", "Layer distant ridgelines", "Seeded terrain", "Lake reflections"],
    ["Forest and wildlife", "Pine silhouettes", "Animal picker", "Ground the wolf on the ridge"],
    ["Editor controls", "Drag the sun", "Palette presets", "Export a wallpaper"],
  ];
  const threads = groups.flatMap((titles, g) =>
    titles.map((title, i) => ({
      ...threadWithHistory("group-" + g + "-" + i, 1),
      title,
      runtimeMode: "approval-required" as const,
    })),
  );
  using _environment = installFakeEnvironment([coordinator, ...threads], {
    projectDashboard: true,
    acceptCommands: true,
  });
  using _queueSnapshot = answerRpc(WS_METHODS.projectQueue, () =>
    Effect.succeed({
      at: 12345,
      workload: { busy: 0, reserved: 0, unconfirmed: 0, native: 0, remote: 0 },
      oversight: [
        {
          id: threads[2]!.id,
          title: threads[2]!.title,
          issues: ["Decision pending"],
          status: "waiting",
          run: "held",
          childBlocked: false,
          archived: false,
        },
      ],
      objectives: [],
      receipts: [],
      rows: [],
    }),
  );
  using _journal = answerRpc(WS_METHODS.projectJournal, () => Effect.succeed([]));
  using _ownership = answerRpc(WS_METHODS.subscribeProjectOwnership, () =>
    Stream.make({
      owner: PROJECT_ID,
      registry: ENVIRONMENT_ID,
      members: [PROJECT_ID],
      logicalId: "atlas",
      revision: 1,
      topics: {
        version: 1,
        journal: [],
        undo: null,
        rows: threads.map((thread, i) => {
          const parent = i % 4 ? threads[i - (i % 4)]!.id : null;
          return {
            id: thread.id,
            kind: parent ? "task" : "persistent",
            priority: i % 4 === 2 ? 2 : 3,
            parent,
            supervisor: parent ?? coordinator.id,
            references: [],
            dependsOn: [],
          };
        }),
      },
      coordinator: { ready: true, threadId: coordinator.id },
    }),
  );
  await page.viewport(1440, 900);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    projectDashboardEnabled: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/dashboard/${ENVIRONMENT_ID}/${PROJECT_ID}`] }),
  );
  await router.load();
  await using _app = await render(
    <>
      <style>{styles}</style>
      <AppRoot router={router} />
    </>,
    { router: false },
  );

  const toggle = (label: string) => page.getByRole("button", { name: label, exact: true });
  await expect.element(toggle("Collapse Landscape generation")).toBeVisible();
  await toggle("Collapse Forest and wildlife").click();
  await expect
    .element(toggle("Expand Forest and wildlife"))
    .toHaveAttribute("aria-expanded", "false");
  await expect.element(page.getByText("Pine silhouettes", { exact: true })).toHaveLength(0);
  await expect.element(page.getByText("Drag the sun", { exact: true })).toBeVisible();
  const titles = () =>
    Array.from(
      document.querySelectorAll(".dashboard-thread-list [data-dashboard-navigate]"),
      (el) => el.textContent,
    );
  expect(titles().findIndex((title) => title?.includes("Seeded terrain"))).toBeLessThan(
    titles().findIndex((title) => title?.includes("Layer distant ridgelines")),
  );
  await expect.element(page.getByText("Seeded terrain", { exact: true })).toBeVisible();

  await toggle("Expand Forest and wildlife").click();
  await expect.element(page.getByText("Pine silhouettes", { exact: true })).toBeVisible();
  await toggle("Collapse Landscape generation").click();
  await expect.element(page.getByText("Seeded terrain", { exact: true })).toHaveLength(0);
  expect(titles().find((text) => text?.includes("Landscape generation"))).toContain(
    "Needs attention",
  );
  await toggle("Expand Landscape generation").click();
  await page.getByText("Seeded terrain", { exact: true }).click();
  await expect.element(toggle("Close thread panel")).toBeVisible();
  await expect.element(page.getByTestId("composer-editor")).toHaveLength(2);
});

it("dashboard scopes saved topic approvals to this project", async () => {
  const { default: styles } = await import("~/index.css?inline");
  const coordinator = {
    ...threadWithHistory("project-coordinator:autonomy", 0),
    runtimeMode: "approval-required" as const,
  };
  using _environment = installFakeEnvironment([coordinator], {
    projectDashboard: true,
    acceptCommands: true,
    settings: {
      codexMcpToolApprovals: [
        {
          projectId: PROJECT_ID,
          instanceId: "codex",
          server: "t3-code-direct",
          tool: "t3_project_topic",
        },
        {
          projectId: "other-project",
          instanceId: "codex",
          server: "t3-code-direct",
          tool: "t3_project_topic",
        },
        {
          projectId: PROJECT_ID,
          instanceId: "codex",
          server: "t3-code-direct",
          tool: "delegate_task",
        },
      ],
    },
  });
  using _queueSnapshot = answerRpc(WS_METHODS.projectQueue, () =>
    Effect.succeed({
      at: 12345,
      workload: { busy: 0, reserved: 0, unconfirmed: 0, native: 0, remote: 0 },
      oversight: [],
      objectives: [],
      receipts: [],
      rows: [],
    }),
  );
  using _journal = answerRpc(WS_METHODS.projectJournal, () => Effect.succeed([]));
  using _ownership = answerRpc(WS_METHODS.subscribeProjectOwnership, () =>
    Stream.make({
      owner: PROJECT_ID,
      registry: ENVIRONMENT_ID,
      members: [PROJECT_ID],
      logicalId: "atlas",
      revision: 1,
      coordinator: { ready: true, threadId: coordinator.id },
    }),
  );
  await page.viewport(1440, 900);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    projectDashboardEnabled: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const updates: unknown[] = [];
  using _save = answerRpc(WS_METHODS.serverUpdateSettings, (input) => {
    updates.push(input);
    return Effect.succeed({});
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/dashboard/${ENVIRONMENT_ID}/${PROJECT_ID}`] }),
  );
  await router.load();
  await using _app = await render(
    <>
      <style>{styles}</style>
      <AppRoot router={router} />
    </>,
    { router: false },
  );

  const editor = page.getByTestId("composer-editor").first();
  await expect.element(editor).toBeVisible();
  await page.getByRole("button", { name: "More project views" }).click();
  await page.getByRole("menuitem", { name: "Project settings" }).click();
  await page.getByRole("button", { name: "Revoke topic approvals" }).click();
  await vi.waitFor(() =>
    expect(updates).toEqual([
      expect.objectContaining({
        patch: {
          revokeCodexMcpToolApprovals: [
            {
              projectId: PROJECT_ID,
              instanceId: "codex",
              server: "t3-code-direct",
              tool: "t3_project_topic",
            },
          ],
        },
      }),
    ]),
  );
  await expect
    .element(page.getByRole("button", { name: "Permissions: Supervised" }))
    .toHaveLength(0);
});

it("Labs changes only the selected project’s delegation mode", async () => {
  const { default: styles } = await import("~/index.css?inline");
  const coordinator = {
    ...threadWithHistory("project-coordinator:labs", 0),
    runtimeMode: "approval-required" as const,
  };
  using _environment = installFakeEnvironment([coordinator], {
    projectDashboard: true,
    acceptCommands: true,
  });
  using _queueSnapshot = answerRpc(WS_METHODS.projectQueue, () =>
    Effect.succeed({
      at: 12345,
      workload: { busy: 0, reserved: 0, unconfirmed: 0, native: 0, remote: 0 },
      oversight: [],
      objectives: [],
      receipts: [],
      rows: [],
    }),
  );
  using _journal = answerRpc(WS_METHODS.projectJournal, () => Effect.succeed([]));
  using _ownership = answerRpc(WS_METHODS.subscribeProjectOwnership, () =>
    Stream.make({
      owner: PROJECT_ID,
      registry: ENVIRONMENT_ID,
      members: [PROJECT_ID],
      logicalId: "atlas",
      capacity: {
        limit: 1,
        agents: "off",
        revision: 1,
        actor: "Pilot",
        device: "Local",
        at: "now",
      },
      revision: 1,
      coordinator: { ready: true, threadId: coordinator.id },
    }),
  );
  await page.viewport(1440, 900);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    projectDashboardEnabled: true,
    labsWarningAccepted: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const updates: unknown[] = [];
  using _save = answerRpc(WS_METHODS.projectPlan, (input) => {
    updates.push(input);
    return Effect.succeed({});
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/settings/labs"] }));
  await router.load();
  await using _app = await render(
    <>
      <style>{styles}</style>
      <AppRoot router={router} />
    </>,
    { router: false },
  );

  const picker = page.getByRole("combobox", { name: "Project for orchestration settings" });
  await expect.element(picker).toBeVisible();
  const mode = page.getByRole("radio", { name: "Supervised orchestration", exact: true });
  await expect.element(mode).toHaveLength(0);
  await picker.selectOptions(JSON.stringify([ENVIRONMENT_ID, PROJECT_ID]));
  await expect.element(mode).toBeEnabled();
  const topicPicker = page.getByRole("button", { name: "Topic agents", exact: true });
  expect(topicPicker.element().textContent).toContain("Inherit from parent");
  await topicPicker.click();
  await expect.element(page.getByText("Reasoning", { exact: true }).last()).toBeVisible();
  await page.getByPlaceholder("Search models...").fill("GPT-5.5");
  await page.getByRole("option", { name: /GPT-5.5/ }).click();
  await vi.waitFor(() => expect(topicPicker.element().textContent).toContain("5.5"));
  await page.getByRole("button", { name: "Auto", exact: true }).last().click();
  await vi.waitFor(() => expect(topicPicker.element().textContent).toContain("Auto"));
  await page.getByRole("button", { name: "Inherit from parent", exact: true }).last().click();
  await userEvent.keyboard("{Escape}");
  await page.getByRole("button", { name: "Quality", exact: true }).click();
  await page.getByRole("button", { name: "Save agent settings" }).click();
  await vi.waitFor(() =>
    expect(updates).toMatchObject([
      {
        projectId: PROJECT_ID,
        operation: {
          type: "agentSettings",
          settings: {
            profile: "quality",
            topic: { model: null, effort: "high" },
            qa: { effort: "high" },
          },
        },
      },
    ]),
  );
  updates.length = 0;
  const maximum = page.getByRole("combobox", { name: "Delegation limit" });
  const initial = page.getByRole("combobox", { name: "Default mode" });
  await expect.element(initial).toHaveValue("approval-required");
  await maximum.selectOptions("auto");
  await initial.selectOptions("auto");
  await maximum.selectOptions("auto-accept-edits");
  await expect.element(initial).toHaveValue("auto-accept-edits");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect.element(initial).toHaveValue("approval-required");
  expect(updates).toHaveLength(0);
  await maximum.selectOptions("auto");
  await initial.selectOptions("inherit");
  await page.getByRole("button", { name: "Save permissions" }).click();
  await vi.waitFor(() =>
    expect(updates).toEqual([
      {
        registry: ENVIRONMENT_ID,
        projectId: PROJECT_ID,
        logicalId: "atlas",
        revision: 1,
        operation: { type: "permissionDefaults", initial: "inherit", maximum: "auto" },
      },
    ]),
  );
  updates.length = 0;
  await mode.click();
  await vi.waitFor(() =>
    expect(updates).toEqual([
      expect.objectContaining({
        projectId: PROJECT_ID,
        registry: ENVIRONMENT_ID,
        logicalId: "atlas",
        revision: 1,
        operation: { type: "capacity", agents: "coordinator", manual: false, limit: 1 },
      }),
    ]),
  );
});

it("dashboard keeps an idle single-device project focused on its orchestrator", async () => {
  const { default: styles } = await import("~/index.css?inline");
  const coordinator = {
    ...threadWithHistory("project-coordinator:quiet", 0),
    runtimeMode: "approval-required" as const,
  };
  using _environment = installFakeEnvironment([coordinator], {
    projectDashboard: true,
    acceptCommands: true,
  });
  using _queueSnapshot = answerRpc(WS_METHODS.projectQueue, () =>
    Effect.succeed({
      at: 12345,
      workload: { busy: 0, reserved: 0, unconfirmed: 0, native: 0, remote: 0 },
      oversight: [],
      objectives: [],
      receipts: [],
      rows: [],
    }),
  );
  using _journal = answerRpc(WS_METHODS.projectJournal, () => Effect.succeed([]));
  using _ownership = answerRpc(WS_METHODS.subscribeProjectOwnership, () =>
    Stream.make({
      owner: PROJECT_ID,
      registry: ENVIRONMENT_ID,
      members: [PROJECT_ID],
      logicalId: "atlas",
      revision: 1,
      coordinator: { ready: true, threadId: coordinator.id },
    }),
  );
  await page.viewport(1440, 900);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    projectDashboardEnabled: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/dashboard/${ENVIRONMENT_ID}/${PROJECT_ID}`] }),
  );
  await router.load();
  await using _app = await render(
    <>
      <style>{styles}</style>
      <AppRoot router={router} />
    </>,
    { router: false },
  );

  const editor = page.getByTestId("composer-editor").first();
  await expect.element(editor).toBeVisible();
  const pin = page.getByText("Orchestrator activity", { exact: true });
  await expect.element(pin).toBeVisible();
  await expect.element(page.getByRole("button", { name: "New topic" })).toHaveLength(0);
  await expect.element(page.getByRole("combobox", { name: "Device filter" })).toHaveLength(0);
  await expect.element(page.getByRole("button", { name: "Filter and sort" })).toHaveLength(0);
  await expect.element(page.getByRole("searchbox", { name: "Find a thread" })).toHaveLength(0);
  await expect.element(page.getByText(/^Settled \(0\)$/)).toHaveLength(0);
  await expect.element(page.getByText(/^Needs attention · 0$/)).toHaveLength(0);
  await page.getByRole("button", { name: "Queue", exact: true }).click();
  await expect.element(page.getByText("No messages waiting")).toBeVisible();
  await expect.element(page.getByText("Recent deliveries")).toHaveLength(0);
  await expect
    .element(page.getByRole("button", { name: "Queue settings" }))
    .toHaveAttribute("aria-expanded", "false");
  await page.getByRole("button", { name: "Back to threads" }).click();
  await pin.click();
  await page.getByRole("button", { name: "Open full conversation" }).click();
  await expect.element(page.getByRole("button", { name: "Close thread panel" })).toBeVisible();
  await expect.element(page.getByTestId("composer-editor")).toHaveLength(2);
});

it("dashboard displays host restrictions on reopen and keeps drafts unsent", async () => {
  // The virtualized thread list needs the dashboard's actual layout to measure its viewport.
  const { default: styles } = await import("~/index.css?inline");
  const coordinator = {
    ...threadWithHistory("project-coordinator:blocked", 1),
    runtimeMode: "full-access" as const,
    pendingRestriction: {
      id: CommandId.make("pending-change"),
      at: "2026-01-01T00:00:00.000Z",
      mode: "approval-required",
      previous: "full-access",
      source: "explicit",
      actor: "Test user",
      device: "Test desktop",
    } as const,
  };
  const topic = threadWithHistory("Archive", 1);
  using _environment = installFakeEnvironment([coordinator, topic], {
    projectDashboard: true,
    acceptCommands: true,
    holdCommand: (cmd) => cmd.type === "thread.runtime-mode.set" && cmd.runtimeMode === "auto",
  });
  using _exchanges = answerRpc(WS_METHODS.projectExchanges, () =>
    Effect.succeed([
      {
        id: "agent-message",
        sender: topic.id,
        recipient: coordinator.id,
        at: "2026-12-21T00:00:00Z",
        run: "r",
        status: "interrupted",
        attempts: 2,
        providerTurnRecorded: true,
        permissionRevision: 1,
      },
    ]),
  );
  const journalIds: string[] = [];
  using _journal = answerRpc(
    WS_METHODS.projectJournal,
    ({ operation }: { operation: { id: string; type: string; text: string } }) => {
      journalIds.push(operation.id);
      if (journalIds.length === 1)
        return Effect.fail(new ProjectOwnershipError({ message: "Connection dropped" }));
      return Effect.succeed([
        {
          sequence: 1,
          id: operation.id,
          messageId: operation.id,
          kind: "post",
          version: 1,
          origin: "operator",
          sender: topic.id,
          recipient: coordinator.id,
          text: operation.text,
          actor: "operator",
          at: "2026-12-21T00:00:00Z",
          priority: 1,
          permissionRevision: 0,
          recipientRevision: 0,
          revision: 1,
          device: "test",
          route: null,
        },
      ]);
    },
  );
  const edits: unknown[] = [];
  using _write = answerRpc(WS_METHODS.projectOwnershipChange, (input: { edit: unknown }) => {
    edits.push(input.edit);
    if (edits.length === 3)
      return Effect.fail(new ProjectOwnershipError({ message: "Topic temporarily unavailable" }));
    return Effect.succeed({});
  });
  using _ownership = answerRpc(WS_METHODS.subscribeProjectOwnership, () =>
    Stream.make({
      owner: PROJECT_ID,
      registry: ENVIRONMENT_ID,
      members: [PROJECT_ID],
      logicalId: "atlas",
      revision: 1,
      coordinator: { ready: true, threadId: coordinator.id },
    }),
  );
  await page.viewport(1440, 900);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    projectDashboardEnabled: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/dashboard/${ENVIRONMENT_ID}/${PROJECT_ID}`] }),
  );
  await router.load();
  await using _app = await render(
    <>
      <style>{styles}</style>
      <AppRoot router={router} />
    </>,
    { router: false },
  );

  const editor = page.getByTestId("composer-editor").first();
  await expect.element(editor).toBeVisible();
  await page.getByText("Orchestrator activity", { exact: true }).click();
  await page.getByRole("button", { name: "Open full conversation" }).click();
  await expect.element(page.getByText(/Restricting permissions to Supervised/)).toHaveLength(2);
  await expect
    .element(page.getByRole("button", { name: "Permissions: Full access" }))
    .toHaveLength(0);
  await editor.click();
  await userEvent.keyboard("Keep draft{Enter}");
  await expect.element(editor).toHaveTextContent("Keep draft");
  expect(dispatchedCommands().some((cmd) => cmd.type === "message.dispatch")).toBe(false);
  await page.getByRole("button", { name: "Check again" }).first().click();
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "thread.runtime-mode.set",
        runtimeMode: "approval-required",
        expectedRuntimeMode: "full-access",
      }),
    ),
  );
});

it("dashboard groups pinned coordinator workers and drops resolved dependencies", async () => {
  // The virtualized thread list needs the dashboard's actual layout to measure its viewport.
  const { default: styles } = await import("~/index.css?inline");
  const coordinator = {
    ...threadWithHistory("project-coordinator:atlas", 1),
    runtimeMode: "approval-required" as const,
  };
  const topics = ["Engine", "Wildlife", "QA"].map((name) => threadWithHistory(name, 1));
  const worker = { ...threadWithHistory("Review", 1), providerSubagentOf: coordinator.id };
  using _environment = installFakeEnvironment([coordinator, ...topics, worker], {
    projectDashboard: true,
    acceptCommands: true,
  });
  using _queueSnapshot = answerRpc(WS_METHODS.projectQueue, () =>
    Effect.succeed({
      at: 12345,
      rows: [],
      remoteWorkers: [
        {
          parent: coordinator.id,
          topic: topics[1]!.id,
          environmentId: EnvironmentId.make("mac-remote"),
          threadId: ThreadId.make("test-remote"),
          title: "Verify on Mac",
          label: "Studio Mac",
          updatedAt: "2026-12-24T00:00:00Z",
          status: "running",
        },
      ],
      objectives: topics.map((t, i) => ({
        id: t.id,
        accepted: i === 0,
        ready: i === 1,
        canAccept: false,
        blockers: i === 2 ? [topics[1]!.id] : [],
      })),
    }),
  );
  using _ownership = answerRpc(WS_METHODS.subscribeProjectOwnership, () =>
    Stream.make({
      owner: PROJECT_ID,
      registry: ENVIRONMENT_ID,
      members: [PROJECT_ID],
      logicalId: "atlas",
      revision: 1,
      topics: {
        version: 1,
        journal: [],
        undo: null,
        rows: topics.map((t) => ({
          id: t.id,
          kind: "task",
          priority: t.id === topics[0]?.id ? 2 : 3,
          parent: null,
          supervisor: coordinator.id,
          references: [],
          dependsOn: t === topics[2] ? [topics[0]!.id, topics[1]!.id] : [],
        })),
      },
      coordinator: { ready: true, threadId: coordinator.id },
    }),
  );
  await page.viewport(1440, 900);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    projectDashboardEnabled: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/dashboard/${ENVIRONMENT_ID}/${PROJECT_ID}`] }),
  );
  await router.load();
  await using _app = await render(
    <>
      <style>{styles}</style>
      <AppRoot router={router} />
    </>,
    { router: false },
  );
  await expect.element(page.getByText("Verify on Mac", { exact: true })).toBeVisible();
  await page.viewport(390, 844);
  const nav = page.getByRole("navigation", { name: "Dashboard views" });
  await expect.element(nav).toBeVisible();
  await expect.element(page.getByText("Verify on Mac", { exact: true })).not.toBeVisible();
  await nav.getByRole("button", { name: "Work" }).click();
  await expect.element(page.getByText("Verify on Mac", { exact: true })).toBeVisible();
  await nav.getByRole("button", { name: "Chat" }).click();
  await page.viewport(1440, 900);
  const toggle = page.getByRole("button", { name: "Collapse Orchestrator workers" });
  await expect.element(toggle).toBeVisible();
  await expect.element(page.getByText("Thread Review", { exact: true }).first()).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Depends on Thread Wildlife" }))
    .toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Depends on Thread Engine" }))
    .toHaveLength(0);
  await toggle.click();
  await expect.element(page.getByText("Thread Review", { exact: true })).toHaveLength(0);
  await page.getByRole("button", { name: "Expand Orchestrator workers" }).click();
  await expect.element(page.getByText("Thread Review", { exact: true }).first()).toBeVisible();
});

it("dashboard loads only the missing family among 500 organized threads", async () => {
  // The virtualized thread list needs the dashboard's actual layout to measure its viewport.
  const { default: styles } = await import("~/index.css?inline");
  const coordinator = {
    ...threadWithHistory("project-coordinator:atlas", 1),
    runtimeMode: "approval-required" as const,
  };
  const topics = Array.from({ length: 500 }, (_, i) => ({
    ...threadWithHistory("Scale-" + i, 1),
    ...(i === 0 ? { olderSettled: true as const } : {}),
  }));
  performance.mark("dashboard-scale-start");
  using _environment = installFakeEnvironment([coordinator, ...topics], {
    projectDashboard: true,
    acceptCommands: true,
    holdCommand: (cmd) => cmd.type === "thread.runtime-mode.set" && cmd.runtimeMode === "auto",
  });
  using _queueSnapshot = answerRpc(WS_METHODS.projectQueue, () =>
    Effect.succeed({
      at: 12345,
      rows: [],
      oversight: topics.slice(0, 2).map((topic, index) => ({
        id: topic.id,
        title: topic.title,
        issues: [],
        status: index ? "running" : "completed",
        run: "scale-" + index,
        childBlocked: Boolean(index),
        archived: false,
        importance: index ? 2 : null,
      })),
    }),
  );
  const reads: ThreadId[] = [];
  using _families = answerRpc(
    ORCHESTRATION_V2_WS_METHODS.getThreadFamily,
    (input: { threadId: ThreadId }) => {
      reads.push(input.threadId);
      return Effect.succeed({ threads: [shellOf(topics[0]!)], snapshotSequence: 1 });
    },
  );
  using _ownership = answerRpc(WS_METHODS.subscribeProjectOwnership, () =>
    Stream.make({
      owner: PROJECT_ID,
      registry: ENVIRONMENT_ID,
      members: [PROJECT_ID],
      logicalId: "atlas",
      revision: 1,
      topics: {
        version: 1,
        journal: [],
        undo: null,
        rows: topics.map((t) => ({
          id: t.id,
          kind: "task",
          priority: t.id === topics[0]?.id ? 2 : 3,
          parent: null,
          supervisor: coordinator.id,
          references: [],
          dependsOn: [],
        })),
      },
      coordinator: { ready: true, threadId: coordinator.id },
    }),
  );
  await page.viewport(1440, 900);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    projectDashboardEnabled: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/dashboard/${ENVIRONMENT_ID}/${PROJECT_ID}`] }),
  );
  await router.load();
  await using _app = await render(
    <>
      <style>{styles}</style>
      <AppRoot router={router} />
    </>,
    { router: false },
  );
  const direct = page.getByTestId("composer-editor").first();
  await expect.element(direct).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Edit Thread Scale-1", exact: true }))
    .toBeVisible();
  const list = document.querySelector(".dashboard-thread-list")!;
  expect(list.scrollWidth).toBeLessThanOrEqual(list.clientWidth + 1);
  await expect.element(page.getByRole("img", { name: "Importance: High" }).first()).toBeVisible();
  await expect.element(page.getByRole("img", { name: "Importance: Critical" })).toBeVisible();
  const bottom = list.getBoundingClientRect().bottom;
  const visibleRows = Array.from(list.querySelectorAll("[data-dashboard-navigate]")).filter(
    (row) =>
      row.textContent?.includes("Thread Scale-") && row.getBoundingClientRect().bottom <= bottom,
  );
  expect(visibleRows.length).toBeGreaterThanOrEqual(5);
  await expect.poll(() => reads.includes(topics[0]!.id)).toBe(true);
  await page.getByRole("button", { name: "Settled (1)", exact: true }).click();
  await expect
    .element(page.getByRole("button", { name: "Edit Thread Scale-0", exact: true }))
    .toBeVisible();
  await expect.element(page.getByText("Complete", { exact: true }).first()).toBeVisible();
  await expect.element(page.getByRole("img", { name: "Importance: Critical" })).toHaveLength(0);
  expect(new Set(reads)).toEqual(new Set([topics[0]!.id]));
  console.info(
    "Dashboard scale sample in ms",
    Math.round(performance.measure("dashboard-scale", "dashboard-scale-start").duration),
    "family requests",
    reads.length,
  );
});

it("fresh Pilot project seeds an Auto Opus 5.6 High draft without starting work", async () => {
  const model = {
    slug: "claude-opus-5-6",
    name: "Claude Opus 5.6",
    isCustom: true,
    capabilities: createModelCapabilities({
      optionDescriptors: [
        {
          id: "effort",
          label: "Reasoning",
          type: "select",
          role: "reasoning",
          currentValue: "medium",
          options: [
            { id: "medium", label: "Medium" },
            { id: "high", label: "High" },
          ],
        },
      ],
    }),
  };
  using _environment = installFakeEnvironment([], {
    projectDashboard: true,
    pilotProjectDefaults: true,
    settings: {
      providerInstances: {
        claudeAgent: {
          driver: "claudeAgent",
          enabled: true,
          config: { customModels: [{ slug: model.slug, name: model.name }] },
        },
      },
    },
    providers: [CODEX_PROVIDER, { ...CLAUDE_PROVIDER, models: [...CLAUDE_PROVIDER.models, model] }],
  });
  using _ownership = answerRpc(WS_METHODS.subscribeProjectOwnership, () => Stream.make(null));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    projectDashboardEnabled: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/dashboard/${ENVIRONMENT_ID}/${PROJECT_ID}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByTestId("composer-editor").first()).toBeVisible();
  await page.viewport(1440, 900);
  await expect.element(page.getByRole("button", { name: /opus.*5[.-]6.*high/i })).toBeVisible();
  const id = DraftId.make(
    PROJECT_COORDINATOR_PREFIX + "draft:" + JSON.stringify([ENVIRONMENT_ID, PROJECT_ID]),
  );
  const store = useComposerDraftStore.getState();
  expect(store.getDraftSession(id)?.runtimeMode).toBe("auto");
  await page.getByRole("button", { name: /opus.*5[.-]6.*high/i }).click();
  await expect
    .element(page.getByRole("button", { name: "Permissions: Auto", exact: true }))
    .toBeVisible();
  await userEvent.keyboard("{Escape}");
  expect(
    store.getComposerDraft(id)?.modelSelectionByProvider[ProviderInstanceId.make("claudeAgent")]
      ?.options,
  ).toEqual([
    { id: "effort", value: "high" },
    { id: "fastMode", value: false },
    { id: "ultracode", value: false },
  ]);
  expect(dispatchedCommands()).toHaveLength(0);
});

it("projects home opens after import without a draft and keeps explicit project navigation", async () => {
  using _environment = installFakeEnvironment([threadWithHistory("import-copy", 1)], {
    projectDashboard: true,
    acceptCommands: true,
  });
  using _ownership = answerRpc(WS_METHODS.subscribeProjectOwnership, () => Stream.make(null));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    projectDashboardEnabled: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect
    .element(page.getByRole("searchbox", { name: "Search projects and quick threads" }))
    .toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Quick thread", exact: true }))
    .toBeVisible();
  const recycleProject = vi.fn(async () => false);
  using _pilot = stubGlobal("desktopBridge", {
    recycleProject,
    getLocalEnvironmentBootstraps: () => [],
  });
  const searchProjects = page.getByRole("searchbox", { name: "Search projects and quick threads" });
  await searchProjects.fill("missing-project");
  await expect.element(page.getByRole("link", { name: /Connected/ })).toHaveLength(0);
  await searchProjects.fill("");
  await page.getByRole("button", { name: /Delete project and files for/ }).click();
  expect(recycleProject).toHaveBeenCalledWith(
    expect.objectContaining({
      id: PROJECT_ID,
      environmentId: ENVIRONMENT_ID,
      root: expect.any(String),
    }),
  );
  const selector = 'a[href="/dashboard/' + ENVIRONMENT_ID + "/" + PROJECT_ID + '"]';
  await expect.poll(() => document.querySelector(selector) !== null).toBe(true);
  expect(router.state.location.pathname).toBe("/");
  document.querySelector<HTMLAnchorElement>(selector)!.click();
  await expect
    .poll(() => router.state.location.pathname)
    .toBe("/dashboard/" + ENVIRONMENT_ID + "/" + PROJECT_ID);
});

it("dashboard separates settled history and finds it without losing the dashboard", async () => {
  const { default: styles } = await import("~/index.css?inline");
  using _environment = installFakeEnvironment(
    [{ ...threadWithHistory("Past-work", 1), settled: true }, threadWithHistory("New-work", 0)],
    { projectDashboard: true, acceptCommands: true },
  );
  using _ownership = answerRpc(WS_METHODS.subscribeProjectOwnership, () => Stream.make(null));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    projectDashboardEnabled: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/dashboard/${ENVIRONMENT_ID}/${PROJECT_ID}`] }),
  );
  await router.load();
  await using _app = await render(
    <>
      <style>{styles}</style>
      <AppRoot router={router} />
    </>,
    { router: false },
  );
  const history = page.getByRole("button", { name: "Settled (1)", exact: true });
  await expect.element(history).toBeVisible();
  await history.click();
  await expect.element(page.getByRole("button", { name: "Reopen", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Back to active threads" }).click();
  await page.getByRole("searchbox", { name: "Find a thread" }).fill("Past-work");
  await expect.element(page.getByRole("button", { name: "Reopen", exact: true })).toBeVisible();
});

it("projects home launches a quick thread supervised on its scratch workspace", async () => {
  const projectId = ProjectId.make("project-scratch");
  using _environment = installFakeEnvironment([], {
    projectDashboard: true,
    scratchWorkspaceRoot: "/workspace/scratch",
    extraProjects: [{ id: projectId, title: "scratch" }],
  });
  using _scratch = answerRpc(WS_METHODS.projectsEnsureScratch, () => Effect.succeed({ projectId }));
  using _ownership = answerRpc(WS_METHODS.subscribeProjectOwnership, () => Stream.make(null));
  using _layout = answerRpc(WS_METHODS.workspaceLayoutCommands, () =>
    Effect.succeed({ commands: [] }),
  );
  using launch = holdRpc<OrchestrationV2ThreadLaunchInput>(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    Effect.fail(new LaunchRefused()),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    projectDashboardEnabled: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await page.getByRole("button", { name: "Quick thread", exact: true }).click();
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await userEvent.click(editor);
  await insertText("Quick task");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launch.calls).toHaveLength(1));
  expect(launch.calls[0]?.runtimeMode).toBe("approval-required");
  expect(launch.calls[0]?.projectId).toBe(projectId);
});
