import { PROJECT_COORDINATOR_PREFIX, type ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { ComposerHandleContext } from "../composerHandleContext";
import type { SideChatParentPanel } from "../lib/sideChatPane";
import { useQuietThreadShell } from "../state/entities";
import { useEnvironmentShellHasSnapshot } from "../state/shell";
import { useThreadPopout } from "../threadPopoutStore";
import { buildThreadRouteParams } from "../threadRoutes";
import type { DraftId } from "../composerDraftStore";
import type { CoordinatorFirstSend } from "./chat/useComposerSend";
import ChatView from "./ChatView";
import { PoppedOutThreadState } from "./ThreadPopoutHost";
import { BackgroundThreadContext } from "./chat/backgroundThread";

import { useNavigate } from "@tanstack/react-router";
export function EmbeddedThreadPane({
  threadRef,
  dashboardDetail = false,
  draft,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly dashboardDetail?: boolean;
  readonly draft?: { id: DraftId; send: CoordinatorFirstSend };
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const shell = useQuietThreadShell(threadRef);
  const snapshotLoaded = useEnvironmentShellHasSnapshot(threadRef.environmentId);
  const poppedOut = useThreadPopout(threadRef) !== undefined;
  const openFull = () =>
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(threadRef) });
  // The diff panel and the terminal drawer belong to the full thread view, so both lead there.
  const panel: SideChatParentPanel = {
    dashboardDetail,
    hostRef: threadRef,
    openToolDiff: openFull,
    runShellCommand: openFull,
  };
  if (poppedOut && (dashboardDetail || !threadRef.threadId.startsWith(PROJECT_COORDINATOR_PREFIX)))
    return <PoppedOutThreadState threadRef={threadRef} />;
  return shell === null && !draft ? (
    <p className="p-3 text-xs text-muted-foreground" role="status">
      {snapshotLoaded ? gt`This thread is no longer there.` : gt`Loading the thread…`}
    </p>
  ) : (
    // The attribute is how the embedded chat knows the keyboard is meant for it.
    <div
      data-side-chat-pane
      data-dashboard-composer={dashboardDetail ? "detail" : "direct"}
      tabIndex={-1}
      className="flex min-h-0 flex-1 flex-col"
    >
      <BackgroundThreadContext value>
        <ComposerHandleContext value={null}>
          <ChatView
            environmentId={threadRef.environmentId}
            threadId={threadRef.threadId}
            {...(draft
              ? { routeKind: "draft" as const, draftId: draft.id, coordinatorFirstSend: draft.send }
              : { routeKind: "server" as const })}
            embedded={panel}
          />
        </ComposerHandleContext>
      </BackgroundThreadContext>
    </div>
  );
}
