import { scopeThreadRef, scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandOutcomeUnknown,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import * as Schema from "effect/Schema";
import { useClientSettings } from "../hooks/useSettings";
import {
  getLocalStorageItem,
  setLocalStorageItem,
  removeLocalStorageItem,
} from "../hooks/useLocalStorage";
import { DraftId, useComposerDraftStore, composerDraftHasUserContent } from "../composerDraftStore";
import { readThreadShell } from "../state/entities";
import { threadEnvironment, startComposerTurn } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { EmbeddedThreadPane } from "./EmbeddedThreadPane";
import type { CoordinatorFirstSend } from "./chat/useComposerSend";
import { coordinatorReceipt } from "../projectCoordinatorDelivery";
import { useAtomValue } from "@effect/atom-react";
import {
  CommandId,
  MessageId,
  ThreadId,
  PROJECT_COORDINATOR_PREFIX,
  type DashboardDirectory,
} from "@t3tools/contracts";
import {
  coordinatorReasoning,
  pilotCoordinatorModel,
  eligibleCoordinatorProviders,
} from "@t3tools/shared/projectCoordinator";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { T, useGT } from "gt-react";
import { useEffect, useState } from "react";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import type { WorkspaceOption } from "./DashboardMembers";

export function ProjectCoordinatorChat({
  workspace,
  options,
  writable,
  directory,
  parent,
}: {
  workspace: WorkspaceOption;
  options: readonly WorkspaceOption[];
  writable: boolean;
  directory: DashboardDirectory | undefined;
  parent: WorkspaceOption | undefined;
}) {
  const gt = useGT();
  const { environmentId, id: projectId } = workspace.member;
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const catalog = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const providers = catalog ?? [];
  const pilot = config?.environment.capabilities.pilotProjectDefaults === true;
  const live = useAtomValue(
    serverEnvironment.ownershipLive({ environmentId, input: { projectId } }),
  );
  const register = useAtomCommand(serverEnvironment.projectOwnershipChange, {
    reportFailure: false,
  });
  const setup = useAtomCommand(serverEnvironment.projectCoordinatorSetup, { reportFailure: false });

  const automatic = useClientSettings((s) => s.projectSummaryAutoRefresh ?? true);
  const confirm = useAtomCommand(threadEnvironment.confirmSideChatTurn, { reportFailure: false });
  const startTurn = useOrchestrationCommand(startComposerTurn, { reportFailure: false });
  const state = live._tag === "Success" ? live.value : undefined;
  const binding = state?.coordinator;
  const [setupError, setSetupError] = useState("");
  const draftId = DraftId.make(
    PROJECT_COORDINATOR_PREFIX + "draft:" + JSON.stringify([environmentId, projectId]),
  );
  const draft = useComposerDraftStore((store) => store.getDraftSession(draftId));
  const hasContent = useComposerDraftStore((store) =>
    composerDraftHasUserContent(store.getComposerDraft(draftId)),
  );
  const needsDraft =
    !!config &&
    state !== undefined &&
    !binding?.ready &&
    writable &&
    !state?.pending &&
    (state ? state.owner === projectId : !parent);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- register the dashboard draft in T3’s persistent composer store until its first send is acknowledged.
  useEffect(() => {
    const store = useComposerDraftStore.getState();
    if (needsDraft && !store.getDraftSession(draftId)) {
      store.setLogicalProjectDraftThreadId(
        draftId,
        scopeProjectRef(environmentId, projectId),
        draftId,
        {
          threadId: ThreadId.make(draftId),
          runtimeMode: binding?.runtimeMode ?? (pilot ? "auto" : "approval-required"),
          envMode: "local",
          environmentSelection: "manual",
          workspaceExplicit: true,
        },
      );
    } else if (binding?.ready && draft && !hasContent) {
      store.clearDraftThread(draftId);
    }
    if (pilot && needsDraft && !binding && !hasContent && catalog) {
      const saved = store.getComposerDraft(draftId);
      if (!saved?.modelSelectionExplicit) {
        const model = pilotCoordinatorModel(catalog, config?.settings.defaultModelSelection);
        if (model)
          store.setModelSelection(draftId, model, { explicit: true, replaceOptions: true });
      }
    }
  }, [
    needsDraft,
    draftId,
    environmentId,
    projectId,
    binding,
    draft,
    hasContent,
    pilot,
    catalog,
    config?.settings.defaultModelSelection,
  ]);
  if (state === undefined)
    return (
      <p role="status">
        {live._tag === "Failure" ? gt`Registration unavailable` : gt`Checking project…`}
      </p>
    );
  if (binding?.ready && (!draft || !hasContent || !writable))
    return (
      <EmbeddedThreadPane
        key={binding.threadId}
        threadRef={scopeThreadRef(environmentId, binding.threadId)}
      />
    );
  if (!writable)
    return <T>Read only · Starting a conversation requires project and settings permissions.</T>;
  if (state?.pending) return <T>Complete or cancel the pending transfer before chatting.</T>;
  if ((state && state.owner !== projectId) || (!state && parent)) {
    const owner = options.find(
      (o) => o.member.environmentId === environmentId && o.member.id === state?.owner,
    );
    return <p>{gt`Open ${owner?.name ?? parent?.name} to chat with the orchestrator.`}</p>;
  }
  if (binding && !binding.ready && state) {
    const provider = providers.find((p) => p.instanceId === binding.modelSelection.instanceId);
    const model = provider?.models.find((m) => m.slug === binding.modelSelection.model);
    const control = provider && model ? coordinatorReasoning(provider, model) : undefined;
    const saved = binding.modelSelection.options?.find((o) => o.id === control?.id)?.value;
    return (
      <div className="space-y-2 p-3 text-sm">
        <p>
          <T>
            Setup was interrupted. Finish creating the reserved orchestrator without sending a
            prompt.
          </T>
        </p>
        <p>
          {binding.modelSelection.instanceId} · {binding.modelSelection.model} ·{" "}
          {binding.runtimeMode}
        </p>
        <button
          className="rounded border px-3 py-1"
          onClick={async () => {
            setSetupError("");
            const result = await setup({
              environmentId,
              input: {
                registry: environmentId,
                projectId,
                logicalId: state.logicalId,
                revision: state.revision,
                instanceId: binding.modelSelection.instanceId,
                model: binding.modelSelection.model,
                effort: typeof saved === "string" ? saved : null,
                runtimeMode: binding.runtimeMode,
                automaticSummary: binding.automaticSummary,
              },
            });
            if (result._tag === "Failure")
              setSetupError(gt`Check that the saved provider and model are available, then retry.`);
          }}
        >
          <T>Finish setup</T>
        </button>
        {setupError && <p role="alert">{setupError}</p>}
      </div>
    );
  }
  if (!draft) return <T>Loading conversation…</T>;
  const entry = directory?.projects.find((p) => p.homeProjectId === projectId);
  const send: CoordinatorFirstSend = async (turn, draftFingerprint) => {
    const start = () => sendOnce(turn, draftFingerprint);
    if (navigator.locks)
      return navigator.locks.request(draftId + ":first-send", { ifAvailable: true }, (lock) => {
        if (!lock) throw new Error(gt`A first send is already in progress in another window.`);
        return start();
      });
    return start();
  };
  const sendOnce: CoordinatorFirstSend = async (turn, draftFingerprint) => {
    const selection = turn.modelSelection;
    const provider = eligibleCoordinatorProviders(providers, turn.runtimeMode).find(
      (p) => p.instanceId === selection?.instanceId,
    );
    const model = provider?.models.find((m) => m.slug === selection?.model);
    if (!selection || !provider || !model)
      throw new Error(gt`Select an authenticated provider and a supported permission level.`);
    const control = coordinatorReasoning(provider, model);
    const effort = selection.options?.find((o) => o.id === control?.id)?.value;
    const level =
      typeof effort === "string"
        ? effort
        : (control?.options.find((o) => o.id === "medium")?.id ??
          control?.options.find((o) => o.isDefault)?.id ??
          control?.options[0]?.id);
    let current = state;
    if (!current) {
      const created = await register({
        environmentId,
        input: {
          registry: environmentId,
          projectId,
          requestId: SecureRandom.uuidV4Unsafe(),
          action:
            entry && entry.members.every((m) => m.environmentId === environmentId)
              ? "register"
              : "initialize",
          logicalId: null,
          revision: 0,
          destination: null,
          directoryRevision: directory?.revision ?? 0,
        },
      });
      if (created._tag === "Failure") throw squashAtomCommandFailure(created);
      current = created.value;
    }
    if (!current.coordinator?.ready) {
      const result = await setup({
        environmentId,
        input: {
          registry: environmentId,
          projectId,
          logicalId: current.logicalId,
          revision: current.revision,
          instanceId: selection.instanceId,
          model: model.slug,
          effort: level ?? null,
          runtimeMode: turn.runtimeMode,
          automaticSummary: current.coordinator?.automaticSummary ?? automatic,
        },
      });
      if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      current = result.value;
    }
    const thread = current.coordinator;
    if (!thread?.ready) throw new Error(gt`The orchestrator is not ready. Try again.`);
    // A second client may have created the primary while this user was typing.
    // Never send a held draft under different permissions after a race or a restart.
    const liveThread = readThreadShell(scopeThreadRef(environmentId, thread.threadId));
    if ((liveThread?.runtimeMode ?? thread.runtimeMode) !== turn.runtimeMode) {
      throw new Error(
        gt`The orchestrator’s permissions changed. Match the current mode or clear this draft to open the conversation.`,
      );
    }
    if (
      provider.driver === "claudeAgent" &&
      (thread.modelSelection.instanceId !== selection.instanceId ||
        thread.modelSelection.model !== selection.model ||
        thread.modelSelection.options?.find((o) => o.id === control?.id)?.value !== level)
    ) {
      throw new Error(gt`Another model was saved. Review the conversation before retrying.`);
    }
    const key = draftId + ":pending";
    const prior = getLocalStorageItem(key, Receipt);
    const receipt = coordinatorReceipt(thread.threadId, turn.message, prior, draftFingerprint);
    if (prior) {
      if (prior.threadId && prior.threadId !== thread.threadId)
        throw new Error(gt`Destination changed. Review the earlier thread before sending.`);
      const found = await confirm({
        environmentId,
        input: {
          threadId: thread.threadId,
          messageId: MessageId.make(prior.id),
          allowMissingDraft: false,
        },
      });
      if (found._tag !== "Success" || getLocalStorageItem(key, Receipt)?.id !== prior.id)
        throw new Error(gt`Delivery unverified. Reconnect and check again.`);
      if (found.value || prior.fingerprint !== receipt.fingerprint) {
        removeLocalStorageItem(key);
        if (found.value && prior.fingerprint === receipt.fingerprint) return;
        throw new Error(
          found.value
            ? gt`The host already received the previous message. Review this draft before sending another copy.`
            : gt`No earlier delivery was found. Review the changed draft before sending again.`,
        );
      }
    }
    setLocalStorageItem(key, { ...receipt, threadId: thread.threadId }, Receipt);
    const sent = await startTurn({
      environmentId,
      input: {
        ...turn,
        threadId: thread.threadId,
        commandId: CommandId.make(receipt.id),
        message: { ...turn.message, messageId: MessageId.make(receipt.id) },
        modelSelection: provider.driver === "claudeAgent" ? thread.modelSelection : selection,
      },
    });
    if (!isAtomCommandOutcomeUnknown(sent)) {
      try {
        if (getLocalStorageItem(key, Receipt)?.id === receipt.id) removeLocalStorageItem(key);
      } catch {
        // A stale receipt is safer than reporting a confirmed send as failed.
      }
    }
    if (sent._tag === "Failure") throw squashAtomCommandFailure(sent);
  };
  return (
    <EmbeddedThreadPane
      key={draftId}
      threadRef={scopeThreadRef(environmentId, draft.threadId)}
      draft={{ id: draftId, send }}
    />
  );
}
const Receipt = Schema.Struct({
  threadId: Schema.optionalKey(ThreadId),
  id: Schema.String,
  fingerprint: Schema.String,
});
