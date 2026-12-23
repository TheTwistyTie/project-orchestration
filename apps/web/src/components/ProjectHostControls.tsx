import { ProjectIntegration } from "./ProjectIntegration";
import { useAtomValue } from "@effect/atom-react";
import {
  AuthSourceControlWriteScope,
  PROJECT_COORDINATOR_PREFIX,
  ProjectIndependent,
  type ProjectOwnership,
  type ThreadId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { eligibleCoordinatorProviders } from "@t3tools/shared/projectCoordinator";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { useState, useRef, useEffect, useEffectEvent } from "react";
import { useLocalStorage, setLocalStorageItem } from "../hooks/useLocalStorage";
import { environmentCatalog } from "../connection/catalog";
import { useEnvironments } from "../state/environments";
import { serverEnvironment } from "../state/server";
import { useEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { canMoveThreadsAtom, openThreadHandoffDialog } from "../state/threadHandoff";
import { cn } from "../lib/utils";
import type { WorkspaceOption } from "./DashboardMembers";
import { PaneError, PaneFacts, PaneGroup, PaneRow, useRecordedTime } from "./ProjectPane";
import { Button } from "./ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";

const pendingSchema = Schema.NullOr(ProjectIndependent);
export function ProjectHostControls({
  workspace,
  online,
  record,
  enabled,
  open,
  selected,
}: {
  workspace: WorkspaceOption;
  online: boolean;
  record: ProjectOwnership | null | undefined;
  enabled: boolean;
  open: (id: ThreadId) => void;
  selected: ScopedThreadRef | null;
}) {
  const gt = useGT();
  const recorded = useRecordedTime();
  const { environmentId, id: projectId } = workspace.member;
  const key = JSON.stringify([environmentId, projectId]);
  const retry = useAtomCommand(environmentCatalog.retryNow);
  const { environments } = useEnvironments();
  const device = environments.find((e) => e.environmentId === environmentId);
  const git = useEnvironmentScope(environmentId, AuthSourceControlWriteScope);
  const canMove = useAtomValue(canMoveThreadsAtom(environmentId));
  const providers = eligibleCoordinatorProviders(
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? [],
  );
  const run = useAtomCommand(serverEnvironment.projectIndependent, { reportFailure: false });
  const [lastSync, saveSync] = useLocalStorage("dashboard-sync:" + key, "", Schema.String);
  const mark = useEffectEvent(() => saveSync(new Date().toISOString()));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- retain the last successful host subscription snapshot across disconnects.
  useEffect(() => {
    if (online && record !== undefined) mark();
  }, [online, record]);
  const [pending, save] = useLocalStorage(
    "dashboard-independent:" + key,
    null as ProjectIndependent | null,
    pendingSchema,
  );
  const [preview, setPreview] = useState<{ baseCommit: string; source: string } | null>(null);
  const [providerId, pick] = useState("");
  const provider =
    providers.find(
      (p) => p.instanceId === (providerId || record?.coordinator?.modelSelection?.instanceId),
    ) ?? providers[0];
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState("");
  const allowed = online && enabled && git && record !== undefined && !record?.pending;
  const send = async (start: boolean) => {
    if (!allowed || lock.current || (!provider && !pending)) return;
    if (pending && (pending.registry !== environmentId || pending.projectId !== projectId)) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const input: ProjectIndependent = pending ?? {
        projectId,
        registry: environmentId,
        requestId: SecureRandom.uuidV4Unsafe(),
        revision: record?.revision ?? 0,
        logicalId: record?.logicalId ?? null,
        start:
          start && preview && provider
            ? {
                ...preview,
                instanceId: provider.instanceId,
                model: provider.models.find((m) => m.isDefault)?.slug ?? provider.models[0]!.slug,
              }
            : null,
      };
      if (input.start) {
        try {
          setLocalStorageItem("dashboard-independent:" + key, input, pendingSchema);
        } catch {
          setError(gt`Could not save the retry ID. No checkout was requested.`);
          return;
        }
      }
      const response = await run({ environmentId, input });
      if (response._tag === "Failure") {
        const cause = squashAtomCommandFailure(response);
        setError(
          cause instanceof Error
            ? cause.message
            : gt`Could not verify the host. Retry when connected.`,
        );
        return;
      }
      if (response.value.threadId) {
        save(null);
        setPreview(null);
        open(response.value.threadId);
      } else setPreview({ source: response.value.source, baseCommit: response.value.baseCommit });
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const info = pending?.start ?? preview;
  const model =
    pending?.start?.model ??
    provider?.models.find((m) => m.isDefault)?.slug ??
    provider?.models[0]?.slug;
  return (
    <PaneGroup label={gt`Execution device`}>
      <PaneRow
        title={
          <span className="flex items-center gap-2">
            <span
              aria-hidden
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                online ? "bg-success" : "bg-muted-foreground/50",
              )}
            />
            {workspace.host}
          </span>
        }
        description={
          (online ? gt`Connected` : gt`Offline`) +
          (lastSync ? ", " + gt`registration last synced ${{ time: recorded(lastSync) }}` : "")
        }
        control={
          !online &&
          device?.entry.enabled && (
            <Button
              size="sm"
              variant="outline"
              disabled={device.connection.phase === "connecting"}
              onClick={() => void retry(environmentId)}
            >
              <T>Reconnect</T>
            </Button>
          )
        }
      />
      {((allowed && provider) || pending) && (
        <PaneRow
          title={gt`Independent orchestrator`}
          description={gt`Starts a separate Supervised orchestrator on this device, in its own worktree.`}
          control={
            <>
              {!pending && provider && (
                <Select
                  value={provider.instanceId}
                  onValueChange={(value) => {
                    if (value) pick(value);
                  }}
                >
                  <SelectTrigger
                    size="compact"
                    className="w-auto max-w-44"
                    aria-label={gt`Independent provider`}
                  >
                    <SelectValue>{provider.displayName ?? provider.instanceId}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    {providers.map((p) => (
                      <SelectItem key={p.instanceId} value={p.instanceId}>
                        {p.displayName ?? p.instanceId}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              )}
              {!info && (
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={gt`Start independent orchestrator…`}
                  disabled={busy || !allowed}
                  onClick={() => void send(false)}
                >
                  {busy ? gt`Checking…` : gt`Start…`}
                </Button>
              )}
            </>
          }
        >
          {info && (
            <div className="mt-3 grid gap-3 rounded-lg border bg-card p-3">
              {pending && !busy && (
                <p className="text-xs leading-normal">
                  <T>This start was not confirmed. Retry sends the same request, not a new one.</T>
                </p>
              )}
              <PaneFacts
                facts={[
                  [gt`Device`, workspace.host],
                  [gt`Provider`, pending?.start?.instanceId ?? provider?.instanceId],
                  [
                    gt`Model`,
                    model &&
                      model +
                        (provider?.driver === "claudeAgent" ? ", " + gt`medium reasoning` : ""),
                  ],
                  [gt`Permissions`, gt`Supervised`],
                  [gt`Checkout`, gt`Separate worktree`],
                  [gt`From`, info.source],
                  [gt`Commit`, <code key="commit">{info.baseCommit}</code>],
                ]}
              />
              <div className="flex flex-wrap gap-1.5">
                <Button size="sm" disabled={busy || !allowed} onClick={() => void send(true)}>
                  {busy
                    ? gt`Starting…`
                    : pending
                      ? gt`Retry independent start`
                      : gt`Create isolated worktree and thread`}
                </Button>
                <Button
                  size="sm"
                  variant="ghost-muted"
                  disabled={busy}
                  onClick={() => {
                    save(null);
                    setPreview(null);
                    setError("");
                  }}
                >
                  {pending ? gt`Forget retry and keep existing work` : gt`Cancel`}
                </Button>
              </div>
            </div>
          )}
        </PaneRow>
      )}
      {error && (
        <div className="py-3">
          <PaneError>{error}</PaneError>
        </div>
      )}
      {allowed &&
        record &&
        record.registry === environmentId &&
        record.reservations?.map((slot) =>
          slot.start && slot.threadId && slot.workspace === projectId ? (
            <ProjectIntegration
              key={slot.branch}
              id={slot.threadId}
              state={record}
              branch={slot.branch}
              projectId={projectId}
            />
          ) : null,
        )}
      {online &&
        selected &&
        selected.environmentId === environmentId &&
        canMove &&
        !selected.threadId.startsWith(PROJECT_COORDINATOR_PREFIX) && (
          <PaneRow
            title={gt`Open thread`}
            description={gt`Continue the thread in the side panel on another device.`}
            control={
              <Button
                size="sm"
                variant="outline"
                aria-label={gt`Hand off selected thread…`}
                onClick={() => openThreadHandoffDialog(selected)}
              >
                <T>Hand off…</T>
              </Button>
            }
          />
        )}
    </PaneGroup>
  );
}
