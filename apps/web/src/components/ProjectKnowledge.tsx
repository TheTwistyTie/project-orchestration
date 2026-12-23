import { activeDecisions } from "@t3tools/contracts";
import {
  type EnvironmentId,
  type ProjectId,
  type ProjectOwnership,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { RefreshCwIcon, ChevronDownIcon } from "lucide-react";
import { useGT, T } from "gt-react";
import { Button } from "./ui/button";
import { Popover, PopoverTrigger, PopoverPopup, PopoverTitle } from "./ui/popover";
import { useEffect, useRef, useState } from "react";
import { useStableCallback } from "../hooks/useStableCallback";
import { useClientSettings } from "../hooks/useSettings";
import { useAtomCommand } from "../state/use-atom-command";
import { serverEnvironment } from "../state/server";
export function ProjectKnowledge({
  environmentId,
  projectId,
  record,
  enabled,
  completedAt,
  working,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  record: ProjectOwnership | null;
  enabled: boolean;
  completedAt: string | undefined;
  working: boolean;
}) {
  const gt = useGT();
  const key = JSON.stringify([environmentId, projectId]);
  const automatic = useClientSettings(
    (s) => s.projectSummaryOverrides?.[key]?.automatic ?? s.projectSummaryAutoRefresh ?? true,
  );
  const provider = useClientSettings(
    (s) =>
      s.projectSummaryOverrides?.[key]?.provider ??
      s.projectSummaryProviders?.[environmentId] ??
      "",
  );
  const selection = useClientSettings((s) =>
    s.projectSummaryOverrides?.[key]?.provider !== undefined
      ? s.projectSummaryOverrides[key]?.selection
      : s.projectSummaryModels?.[environmentId],
  );
  const effort = selection?.options?.find(
    (o) => o.id === "effort" || o.id === "reasoningEffort",
  )?.value;
  const refresh = useAtomCommand(serverEnvironment.projectKnowledgeRefresh, {
    reportFailure: false,
  });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  const revision = record?.knowledge?.at(-1);
  const canRefresh =
    enabled && record?.owner === projectId && record.coordinator?.ready && !record.pending;
  const request = useStableCallback(async (auto: boolean) => {
    if (!canRefresh || !record?.coordinator || pending || (auto && !automatic)) return;
    setPending(true);
    setError("");
    try {
      const response = await refresh({
        environmentId,
        input: {
          projectId,
          threadId: record.coordinator.threadId,
          revision: record.revision,
          automatic: auto,
          ...(selection && selection.instanceId === provider
            ? {
                model: selection.model,
                ...(effort === "low" || effort === "medium" || effort === "high" ? { effort } : {}),
              }
            : {}),
          instanceId: provider ? ProviderInstanceId.make(provider) : null,
        },
      });
      if (!auto && response._tag === "Failure") {
        const cause = squashAtomCommandFailure(response);
        setError(cause instanceof Error ? cause.message : gt`Refresh failed. Try again.`);
      }
    } finally {
      setPending(false);
    }
  });
  return (
    <KnowledgeRefreshControl
      completedAt={
        record?.decisionLog?.length
          ? JSON.stringify([completedAt, record.decisionLog.at(-1)?.id])
          : completedAt
      }
      working={working}
      automatic={automatic}
      enabled={!!canRefresh}
      revision={revision}
      request={request}
    >
      <KnowledgeView
        record={record}
        pending={pending}
        canRefresh={!!canRefresh}
        error={error}
        refresh={() => void request(false)}
      />
    </KnowledgeRefreshControl>
  );
}
export function KnowledgeRefreshControl({
  working,
  completedAt,
  automatic,
  enabled: canRefresh,
  revision,
  request,
  children,
}: {
  working: boolean;
  completedAt: string | undefined;
  automatic: boolean;
  enabled: boolean;
  revision: NonNullable<ProjectOwnership["knowledge"]>[number] | undefined;
  request: (auto: boolean) => void;
  children: React.ReactNode;
}) {
  // Never launch on initial load. Coalesce later completions while the dashboard is open.
  const baseline = useRef(completedAt);
  const observedWork = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- debounce a host refresh on new completed turns, cancelling timers on navigation.
  useEffect(() => {
    if (working && automatic && canRefresh) observedWork.current = true;
    if (!completedAt || !automatic || !canRefresh) {
      if (!automatic) baseline.current = completedAt;
      return;
    }
    if (!baseline.current && !observedWork.current) {
      baseline.current = completedAt;
      return;
    }
    if (baseline.current === completedAt) return;
    const delay = Math.max(
      15000,
      (revision ? Date.parse(revision.generatedAt) : 0) + 301000 - Date.now(),
    );
    const timer = setTimeout(() => {
      baseline.current = completedAt;
      void request(true);
    }, delay);
    return () => clearTimeout(timer);
  }, [completedAt, automatic, canRefresh, revision, request, working]);
  return children;
}
export function KnowledgeView({
  record,
  pending,
  canRefresh,
  error,
  refresh,
}: {
  record: ProjectOwnership | null;
  pending: boolean;
  canRefresh: boolean;
  error: string;
  refresh: () => void;
}) {
  const gt = useGT();
  const revision = record?.knowledge?.at(-1);
  return (
    <div className="mt-1.5 flex flex-wrap items-start justify-between gap-x-5 gap-y-1 text-sm text-muted-foreground">
      <div className="min-w-0 flex-1 basis-72">
        <div className="flex items-start gap-2">
          <p className="max-w-[108ch] text-pretty leading-relaxed">
            {revision?.summary ??
              (canRefresh
                ? gt`Refresh to summarize your conversation with the orchestrator.`
                : gt`Discuss the project with your orchestrator to build a summary.`)}
          </p>
          {canRefresh && (
            <button
              type="button"
              aria-label={gt`Refresh project summary`}
              className="rounded p-1 hover:bg-muted hover:text-foreground"
              disabled={pending}
              onClick={refresh}
            >
              <RefreshCwIcon className={pending ? "size-3.5 animate-spin" : "size-3.5"} />
            </button>
          )}
        </div>
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
      </div>
      {revision || record?.decisionLog?.length ? (
        <Popover modal>
          <PopoverTrigger className="ml-auto" render={<Button variant="ghost" size="xs" />}>
            <T>Project knowledge</T>
            <ChevronDownIcon className="size-3.5" />
          </PopoverTrigger>
          <PopoverPopup align="end" side="bottom" className="w-[min(30rem,calc(100vw-2rem))]">
            <div className="max-h-[min(65dvh,36rem)] space-y-3 overflow-y-auto pr-1 text-sm leading-relaxed text-muted-foreground">
              <PopoverTitle>
                <T>Project knowledge</T>
              </PopoverTitle>
              {revision && (
                <p className="text-xs">
                  <T>Updated</T>{" "}
                  <time dateTime={revision.generatedAt}>
                    {new Date(revision.generatedAt).toLocaleString()}
                  </time>
                </p>
              )}
              {record?.decisionLog?.length &&
              revision &&
              revision.decisionHead !== record.decisionLog.at(-1)?.id ? (
                <p>
                  <T>Decisions changed since this summary.</T>
                </p>
              ) : null}
              {record?.decisionLog && (
                <section>
                  <strong>
                    <T>Current decisions</T>
                  </strong>
                  {activeDecisions(record.decisionLog).map((d) => (
                    <p key={d.id}>
                      {d.statement} · {d.rationale}
                    </p>
                  ))}
                </section>
              )}
              {record?.knowledge?.toReversed().map((r) => (
                <details
                  key={r.version}
                  className="border-t pt-2"
                  open={r.version === revision?.version}
                >
                  <summary className="cursor-pointer text-foreground">
                    v{r.version} · {new Date(r.generatedAt).toLocaleString()} ·{" "}
                    {r.modelSelection.model} · {r.sourceIds.length} <T>messages</T>
                  </summary>
                  {[
                    [gt`Summary`, r.summary],
                    [gt`Direction`, r.direction],
                    [gt`Decisions and constraints`, r.decisions],
                    [gt`Open questions`, r.questions],
                    [gt`Orchestrator plan`, r.plan],
                  ].map(
                    ([title, value]) =>
                      value && (
                        <p className="my-1 whitespace-pre-wrap" key={title}>
                          <strong className="text-foreground">{title}</strong> {value}
                        </p>
                      ),
                  )}
                </details>
              ))}
            </div>
          </PopoverPopup>
        </Popover>
      ) : null}
    </div>
  );
}
