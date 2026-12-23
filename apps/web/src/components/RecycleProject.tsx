import { useState } from "react";
import { useGT, useMessages } from "gt-react";
import { Trash2Icon } from "lucide-react";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { planProjectRemoval } from "@t3tools/client-runtime/state/projects";
import { shellSnapshotSequence } from "@t3tools/client-runtime/state/shell";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { useComposerDraftStore } from "../composerDraftStore";
import { checkProjectAccess, reportProjectFailure } from "../hooks/useProjectGroupUpdate";
import { releaseProjectDraftUploads } from "../lib/composerDraftUploads";
import { appAtomRegistry } from "../rpc/atomRegistry";
import type { SidebarProjectGroupMember } from "../sidebarProjectGrouping";
import { readThreadShells, waitForProjectRemoval } from "../state/entities";
import { projectEnvironment } from "../state/projects";
import { environmentShell } from "../state/shell";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { Button } from "./ui/button";

export function RecycleProject({
  member,
  compact,
  onDeleted,
}: {
  member: SidebarProjectGroupMember;
  compact?: boolean;
  onDeleted?: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [busy, setBusy] = useState(false);
  const remove = useOrchestrationCommand(projectEnvironment.delete, { reportFailure: false });
  const recycle = window.desktopBridge?.recycleProject;
  if (!recycle || member.isScratch) return null;
  const label = gt`Delete project and files`;
  async function run() {
    if (!recycle || busy || checkProjectAccess([member], label, m)) return;
    setBusy(true);
    try {
      const { environmentId, id, workspaceRoot } = member;
      const { projectThreads, confirmedThreads } = planProjectRemoval(
        {
          members: [member],
          groupMemberCount: 1,
          hasOtherMembers: false,
          displayName: member.title,
          threads: readThreadShells(),
          snapshotSequence: (env) =>
            shellSnapshotSequence(appAtomRegistry.get(environmentShell.stateValueAtom(env))),
        },
        m,
      );
      const result = await settlePromise(() => recycle({ environmentId, id, root: workspaceRoot }));
      if (result._tag === "Failure") {
        reportProjectFailure(gt`Could not recycle project folder`, result, m);
        return;
      }
      if (!result.value) return;
      const removed = await remove({
        environmentId,
        input: { projectId: id, force: true, ...confirmedThreads(member) },
      });
      if (removed._tag === "Failure") {
        reportProjectFailure(
          gt`The project entry remains. Retry deletion to finish removing it. If the folder was recycled, its files remain in the Recycle Bin.`,
          removed,
          m,
        );
        return;
      }
      const ref = scopeProjectRef(environmentId, id);
      await waitForProjectRemoval(ref);
      releaseProjectDraftUploads(
        ref,
        projectThreads.map((t) => scopeThreadRef(environmentId, t.id)),
      );
      useComposerDraftStore.getState().clearProjectDraftThreadId(ref);
      onDeleted?.();
    } finally {
      setBusy(false);
    }
  }
  return (
    <Button
      variant={compact ? "ghost-destructive" : "destructive-outline"}
      size={compact ? "icon-xs" : "sm"}
      disabled={busy}
      aria-label={gt`Delete project and files for ${{ title: member.title }}`}
      title={label}
      onClick={() => void run()}
    >
      <Trash2Icon />
      {!compact && label}
    </Button>
  );
}
