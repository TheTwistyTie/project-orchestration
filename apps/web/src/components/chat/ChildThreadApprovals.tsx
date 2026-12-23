import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  approvalAttempt,
  respondOnce,
  useApprovalResponses,
  usePermissionChanges,
} from "./threadPermissionChanges";
import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import type { ChildThreadApproval } from "@t3tools/client-runtime/state/thread-requests";
import {
  fullAccessOverrideExplanation,
  PUSH_HOOKS_APPROVAL_QUESTION,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { T, useGT, useMessages, Var } from "gt-react";
import { useState } from "react";
import { useEnvironmentScope } from "../../state/session";
import {
  environmentThreadDetails,
  childThreadApprovalsAtom,
  threadEnvironment,
} from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { ApprovalText } from "./ApprovalText";
import { ComposerPendingApprovalActions } from "./ComposerPendingApprovalActions";
import { PushHooksApprovalDetails } from "./PushHooksApprovalDetails";

function ChildApproval({ entry }: { entry: ChildThreadApproval }) {
  const canRespond = useEnvironmentScope(entry.thread.environmentId, AuthOrchestrationOperateScope);
  const respond = useAtomCommand(threadEnvironment.respondToApproval, { reportFailure: false });
  const gt = useGT();
  const messages = useMessages();
  const key = scopedThreadKey(entry.thread);
  const responding = useApprovalResponses(
    (s) => s.get(key)?.includes(entry.approval.requestId) ?? false,
  );
  const [error, setError] = useState<string | null>(null);
  const { approval } = entry;
  return (
    <section
      aria-label={gt`Approval from ${{ title: entry.title }}`}
      className="rounded-lg border border-border bg-background p-3 text-xs"
    >
      <p className="mb-2 font-medium">
        <T>
          Approval needed from <Var>{entry.title}</Var>
        </T>
      </p>
      {approval.pushHooks ? (
        <>
          <p className="mb-1">{messages(PUSH_HOOKS_APPROVAL_QUESTION)}</p>
          <PushHooksApprovalDetails pushHooks={approval.pushHooks} />
        </>
      ) : (
        <ApprovalText text={approval.detail || approval.requestKind} />
      )}
      {approval.appName ? <p className="mt-2 text-muted-foreground">{approval.appName}</p> : null}
      {approval.responseCapability !== "live" ? (
        <p className="mt-2 text-warning">
          <T>Provider process is gone. Interrupt or restart the child thread to respond.</T>
        </p>
      ) : null}
      {approval.reason ? <p className="mt-2 text-muted-foreground">{approval.reason}</p> : null}
      {approval.fullAccessOverride ? (
        <p className="mt-2 text-muted-foreground">
          {fullAccessOverrideExplanation(approval.fullAccessOverride, messages)}
        </p>
      ) : null}
      <div className="mt-2 flex flex-wrap gap-2">
        <ComposerPendingApprovalActions
          environmentId={entry.thread.environmentId}
          requestId={approval.requestId}
          isResponding={responding}
          canRespond={approval.responseCapability === "live"}
          disabled={!canRespond}
          options={approval.options}
          onRespondToApproval={async (requestId, decision) => {
            if (!canRespond || responding) return;
            if (
              decision !== "decline" &&
              decision !== "cancel" &&
              usePermissionChanges.getState().get(key)?.pending
            ) {
              setError(gt`Wait for the host to confirm permissions before approving.`);
              return;
            }
            return respondOnce(key, requestId, async () => {
              setError(null);
              const result = await respond({
                environmentId: entry.thread.environmentId,
                input: {
                  threadId: entry.thread.threadId,
                  requestId,
                  decision,
                  commandId: approvalAttempt(key, requestId, decision),
                },
              });
              if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
                const failure = squashAtomCommandFailure(result);
                setError(
                  failure instanceof Error
                    ? failure.message
                    : gt`Failed to submit approval decision.`,
                );
              }
              return result;
            });
          }}
        />
      </div>
      {error !== null ? (
        <p role="alert" className="mt-2 text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}

type Topic = Pick<ChildThreadApproval, "thread" | "title">;
function TopicApprovals({ topic }: { topic: Topic }) {
  const pending = useAtomValue(environmentThreadDetails.pendingRequestsAtom(topic.thread));
  return (
    pending?.approvals.map((approval) => (
      <ChildApproval key={approval.requestId} entry={{ ...topic, approval }} />
    )) ?? null
  );
}
export function ChildThreadApprovals({
  threadRef,
  topics = [],
}: {
  threadRef: ScopedThreadRef | null;
  topics?: readonly Topic[];
}) {
  const approvals = useAtomValue(childThreadApprovalsAtom(threadRef));
  if (approvals.length === 0 && topics.length === 0) return null;
  return (
    <div className="mb-2 flex max-h-80 flex-col gap-2 overflow-auto">
      {topics.map((topic) => (
        <TopicApprovals key={scopedThreadKey(topic.thread)} topic={topic} />
      ))}
      {approvals
        .filter(
          (entry) =>
            !topics.some((t) => scopedThreadKey(t.thread) === scopedThreadKey(entry.thread)),
        )
        .map((entry) => (
          <ChildApproval
            key={JSON.stringify([
              entry.thread.environmentId,
              entry.thread.threadId,
              entry.approval.requestId,
            ])}
            entry={entry}
          />
        ))}
    </div>
  );
}
