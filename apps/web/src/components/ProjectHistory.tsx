import type { EnvironmentThreadShell as Thread } from "@t3tools/client-runtime/state/models";
import type { ProjectId, EnvironmentId } from "@t3tools/contracts";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { importEvidence, type ConversationState } from "../projectLifecycle";
import { useState } from "react";
import { useGT, T } from "gt-react";
import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "../state/olderSettledShelf";
import { useEnvironmentScope } from "../state/session";
import { useThreadSearch } from "../state/queries";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useThreadActions } from "../hooks/useThreadActions";

export function OlderHistory({
  projects,
  threads,
  query,
  expanded,
}: {
  projects: readonly { environmentId: EnvironmentId; id: ProjectId }[];
  threads: readonly Thread[];
  query: string;
  expanded: boolean;
}) {
  const [pages, setPages] = useState(0);
  const grouped = new Map<EnvironmentId, ProjectId[]>();
  for (const p of projects) {
    const ids = grouped.get(p.environmentId) ?? [];
    ids.push(p.id);
    grouped.set(p.environmentId, ids);
  }
  const search = useThreadSearch([...grouped.keys()], query, {
    projectIdsByEnvironment: Object.fromEntries(grouped),
    titlesOnly: true,
  });
  const listed = threads.filter((t) => t.settledOverride === "settled");
  const shelf = useOlderSettledShelf({
    scopes: [...grouped].map(([environmentId, projectIds]) => ({ environmentId, projectIds })),
    expanded,
    visibleCount: pages,
  });
  useOlderSettledShelfGrowth(shelf, listed.filter(shelf.isListed));
  const count = shelf.unloadedCount(threads);
  if (search.isPending)
    return (
      <span role="status">
        <T>Searching older titles…</T>
      </span>
    );
  if (search.failed)
    return (
      <span role="status">
        <T>Older title search unavailable</T>
      </span>
    );
  if (shelf.failed)
    return (
      <button onClick={shelf.retry}>
        <T>Retry loading history</T>
      </button>
    );
  return count > 0 && expanded ? (
    <button
      disabled={shelf.loading}
      onClick={() => setPages(listed.length + 50)}
      className="px-3 py-1 text-xs text-primary"
    >
      <T>Load older settled threads</T> ({count})
    </button>
  ) : null;
}

export function SettlementButton({ thread, settled }: { thread: Thread; settled: boolean }) {
  const allowed = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  const { settleThread, unsettleThread } = useThreadActions();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const gt = useGT();
  if (!allowed) return null;
  return (
    <button
      type="button"
      className="shrink-0 px-2 py-1 text-xs text-muted-foreground hover:text-foreground"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          const result = await (settled ? unsettleThread : settleThread)(
            scopeThreadRef(thread.environmentId, thread.id),
          );
          if (result._tag === "Failure") {
            const reason = squashAtomCommandFailure(result);
            setFailed(
              reason instanceof Error ? reason.message : gt`Change refused. Check thread status.`,
            );
          } else setFailed("");
        } catch {
          setFailed(gt`Could not confirm the change. Check the connection.`);
        } finally {
          setBusy(false);
        }
      }}
    >
      {failed ? gt`Retry` : settled ? gt`Reopen` : gt`Settle`}
      {failed && (
        <span role="alert" className="block max-w-40 whitespace-normal">
          {failed}
        </span>
      )}
    </button>
  );
}

export function ImportReview({
  environmentId,
  label,
  verified,
  open,
  threads,
  states,
}: {
  environmentId: EnvironmentId;
  label: string;
  verified: boolean;
  open: (t: Thread) => void;
  threads: readonly Thread[];
  states: ReadonlyMap<Thread, ConversationState>;
}) {
  const allowed = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const { settleThread, unsettleThread } = useThreadActions();
  const gt = useGT();
  const [selected, pick] = useState<string[]>([]);
  const [busy, wait] = useState(false);
  const [report, show] = useState("");
  const labels = {
    history: gt`Settled copies`,
    unknown: gt`Outcome unverified`,
    inferred: gt`Inferred settled`,
    failure: gt`Failed or interrupted`,
    running: gt`Active or waiting`,
    question: gt`Last message from user`,
    blocked: gt`Outstanding work`,
    offline: gt`Device unavailable`,
    review: gt`Open or uncertain`,
  };
  const groups = Object.entries(labels)
    .map(([key, title]) => ({
      key,
      title,
      rows: threads.filter((t) => importEvidence(t, states.get(t), verified) === key),
    }))
    .filter((g) => g.rows.length);
  if (!groups.length) return null;
  const eligible = (key: string) => ["history", "question", "review", "inferred"].includes(key);
  const chosen = (history: boolean) =>
    groups
      .filter((g) => eligible(g.key) && (g.key === "history") === history)
      .flatMap((g) => g.rows.filter((t) => selected.includes(t.id)));
  async function correct(history: boolean) {
    const batch = chosen(history);
    wait(true);
    let done = 0;
    try {
      for (const t of batch) {
        const outcome = await (history ? unsettleThread : settleThread)(
          scopeThreadRef(environmentId, t.id),
        );
        if (outcome._tag === "Failure") throw squashAtomCommandFailure(outcome);
        done++;
        pick((ids) => ids.filter((id) => id !== t.id));
      }
      show(gt`Updated ${done} conversations.`);
    } catch (e) {
      show(
        gt`Updated ${done} of ${batch.length}. ` +
          (e instanceof Error ? e.message : gt`Check the remaining conversations.`),
      );
    } finally {
      wait(false);
    }
  }
  return (
    <section className="min-w-0 pb-4">
      <h3 className="font-medium">{label}</h3>
      <div>
        <p className="text-muted-foreground">
          <T>Loaded copies only. Reopening leaves task decisions unchanged.</T>
        </p>
        {groups.map(({ key, title, rows }) => (
          <details key={key}>
            <summary>
              {title} ({rows.length})
            </summary>
            {rows.map((t) => (
              <div key={t.id} className="block break-words">
                {eligible(key) && allowed && (
                  <input
                    type="checkbox"
                    aria-label={t.title}
                    disabled={busy}
                    checked={selected.includes(t.id)}
                    onChange={(e) =>
                      pick(
                        e.target.checked
                          ? [...selected, t.id]
                          : selected.filter((id) => id !== t.id),
                      )
                    }
                  />
                )}{" "}
                <button className="underline" onClick={() => open(t)}>
                  {t.title} · {t.id.slice(-8)}
                </button>
              </div>
            ))}
          </details>
        ))}
        {allowed && (
          <button
            className="project-action"
            disabled={busy || !chosen(true).length}
            onClick={() => void correct(true)}
          >
            <T>Reopen selected</T> ({chosen(true).length})
          </button>
        )}
        {allowed && (
          <button
            className="project-action"
            disabled={busy || !chosen(false).length}
            onClick={() => void correct(false)}
          >
            <T>Settle selected</T> ({chosen(false).length})
          </button>
        )}
        <p role="status">{report}</p>
      </div>
    </section>
  );
}
