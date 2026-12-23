import { isRuntimeModeAbove, type RuntimeMode } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react-native";
import { Alert } from "react-native";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { updateComposerDraftSettings } from "../../state/use-composer-drafts";
import { useQuietThreadStructure } from "../../state/use-thread-detail";
import { useThreadSelection } from "../../state/use-thread-selection";

export function useExistingThreadPermissions(threadKey: string) {
  const gt = useGT();
  const {
    selectedThread,
    selectedThreadDetailRef,
    selectedEnvironmentRuntime: host,
  } = useThreadSelection();
  const thread = useQuietThreadStructure(selectedThreadDetailRef)?.projection?.thread;
  const change = useAtomCommand(threadEnvironment.setRuntimeMode, "change thread permissions");
  return async (runtimeMode: RuntimeMode) => {
    if (
      !thread ||
      !selectedThread ||
      thread.id !== selectedThread.id ||
      thread.runtimeMode !== selectedThread.runtimeMode ||
      scopedThreadKey(selectedThread.environmentId, thread.id) !== threadKey ||
      host?.connectionState !== "connected" ||
      (isRuntimeModeAbove(runtimeMode, thread.runtimeMode) &&
        !host.serverConfig?.environment.capabilities.permissionRevisions)
    ) {
      Alert.alert(gt`Reconnect and check the latest permissions on an updated host.`);
      return;
    }
    const result = await change({
      environmentId: selectedThread.environmentId,
      input: {
        threadId: thread.id,
        expectedRuntimeMode: thread.runtimeMode,
        expectedPermissionRevision: thread.permissionRevision ?? 0,
        runtimeMode,
        createdAt: new Date().toISOString(),
      },
    });
    if (!AsyncResult.isSuccess(result))
      Alert.alert(gt`Permission change was not confirmed. Review the latest settings.`);
    else updateComposerDraftSettings(threadKey, { runtimeMode: undefined });
  };
}
