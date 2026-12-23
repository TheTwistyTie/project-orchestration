import { useEnvironmentsWithScope } from "../../state/session";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { type EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { presentThreadShell } from "@t3tools/client-runtime/state/shell";
import { threadSearchMatchKey } from "@t3tools/client-runtime/state/thread-search";
import {
  AuthOrchestrationReadScope,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { type KeyboardEvent, type Ref, useState, useRef, useImperativeHandle } from "react";
import { useArchivedThreadSnapshots } from "../../lib/archivedThreadsState";
import { dashboardActivity, workspaceKey } from "../../projectDashboard";
import type { SidebarProjectSnapshot as Group } from "../../sidebarProjectGrouping";
import { useThreadSearch } from "../../state/queries";
import { findForMessageMatch, openThreadFindOnQuery } from "../chat/threadFindStore";

export type SearchControls = { handle: (event: KeyboardEvent<HTMLInputElement>) => boolean };
type Hit = {
  key: string;
  title: string;
  detail: string;
  snippet?: string | undefined;
  open: () => void;
};
export function UnifiedSearch({
  controls,
  query,
  groups,
  threads,
  labels,
  ids,
  openProject,
  openThread,
}: {
  controls: Ref<SearchControls>;
  query: string;
  groups: readonly Group[];
  threads: readonly EnvironmentThreadShell[];
  labels: ReadonlyMap<EnvironmentId, string>;
  ids: readonly EnvironmentId[];
  openProject: (g: Group) => void;
  openThread: (r: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const [device, setDevice] = useState("");
  const [project, setProject] = useState("");
  const [status, setStatus] = useState("");
  const [since, setSince] = useState("");
  const [highlight, setHighlight] = useState(-1);
  const list = useRef<LegendListRef>(null);
  const signature = JSON.stringify([query, project, device, status, since]);
  const [previous, setPrevious] = useState(signature);
  if (previous !== signature) {
    setPrevious(signature);
    setHighlight(-1);
  }
  const readable = useEnvironmentsWithScope(
    ids.map((environmentId) => ({ environmentId })),
    AuthOrchestrationReadScope,
  );
  const allowed = ids.filter((id) => readable.has(id) && (!device || id === device));
  const eligible = groups.filter((g) => !project || g.projectKey === project);
  const projects = new Map(
    eligible.flatMap((g) =>
      g.memberProjects.map((m) => [workspaceKey(m.environmentId, m.id), g] as const),
    ),
  );
  const scope = project
    ? {
        projectIdsByEnvironment: Object.fromEntries(
          allowed.map((id) => [
            id,
            eligible.flatMap((g) =>
              g.memberProjects.filter((m) => m.environmentId === id).map((m) => m.id),
            ),
          ]),
        ),
      }
    : {};
  const archives = useArchivedThreadSnapshots(allowed);
  const includeArchived =
    (!status || status === "archived") &&
    archives.snapshots.some((s) => s.snapshot.threads.length > 0);
  const remote = useThreadSearch(allowed, query, { ...scope, includeArchived });
  const matches = new Map(
    (remote.query === query.trim() ? remote.matches : []).map((m) => [threadSearchMatchKey(m), m]),
  );
  const q = query.trim().toLowerCase();
  const contains = (...parts: (string | null | undefined)[]) =>
    parts.join(" ").toLowerCase().includes(q);
  const hits: Hit[] = [];
  if (!status && !since)
    for (const g of eligible) {
      const members = g.memberProjects.filter((m) => allowed.includes(m.environmentId));
      if (
        members.length &&
        !g.archived &&
        !g.isScratch &&
        contains(
          g.displayName,
          ...members.flatMap((m) => [m.title, m.workspaceRoot, m.environmentLabel]),
        )
      ) {
        hits.push({
          key: "p:" + g.projectKey,
          title: g.displayName,
          detail: [
            gt`Project`,
            ...new Set(members.map((m) => m.environmentLabel ?? m.environmentId)),
          ].join(" · "),
          open: () => openProject(g),
        });
      }
    }
  const archived = archives.snapshots.flatMap(({ environmentId, snapshot }) =>
    snapshot.threads.map((t) => presentThreadShell(environmentId, t)),
  );
  const seen = new Set<string>();
  for (const t of [...threads, ...archived]) {
    const id = workspaceKey(t.environmentId, t.id);
    if (seen.has(id) || !allowed.includes(t.environmentId)) continue;
    seen.add(id);
    const group = projects.get(workspaceKey(t.environmentId, t.projectId));
    if (project && !group) continue;
    const state = t.archivedAt ? "archived" : dashboardActivity(t);
    if (status && state !== status) continue;
    const match = matches.get(id);
    const date = (match?.messageCreatedAt ?? t.updatedAt).slice(0, 10);
    if (since && date < since) continue;
    const host = labels.get(t.environmentId) ?? t.environmentId;
    if (
      !match &&
      !contains(
        t.title,
        group?.displayName,
        t.group?.name,
        t.branch,
        t.modelSelection.model,
        t.providerInstanceId,
        host,
        state,
        date,
      )
    )
      continue;
    const ref = scopeThreadRef(t.environmentId, t.id);
    hits.push({
      key: id,
      title: t.title,
      detail: [
        group?.displayName,
        t.group?.name,
        host,
        date,
        t.id.slice(-6),
        t.archivedAt ? gt`Archived` : null,
      ]
        .filter(Boolean)
        .join(" · "),
      snippet: match?.snippet,
      open: () => {
        if (t.archivedAt) {
          void navigate({ to: "/settings/archived", search: { archiveKey: scopedThreadKey(ref) } });
          return;
        }
        openThread(ref);
        if (match)
          openThreadFindOnQuery(scopedThreadKey(ref), findForMessageMatch(match, remote.query));
      },
    });
  }
  useImperativeHandle(controls, () => ({
    handle(e) {
      if (e.nativeEvent.isComposing || !["ArrowDown", "ArrowUp", "Enter"].includes(e.key))
        return false;
      e.preventDefault();
      if (!hits.length) return true;
      if (e.key === "Enter") {
        (hits[highlight] ?? hits[0])?.open();
        return true;
      }
      const index =
        e.key === "ArrowDown"
          ? (highlight + 1) % hits.length
          : highlight <= 0
            ? hits.length - 1
            : highlight - 1;
      setHighlight(index);
      void list.current?.scrollToIndex({ index, animated: false });
      return true;
    },
  }));
  return (
    <section className="min-w-0 space-y-2 px-1 text-xs">
      <div className="grid grid-cols-2 gap-1.5">
        <select
          className="min-w-0 rounded border bg-background p-1"
          aria-label={gt`Filter by project`}
          value={project}
          onChange={(e) => setProject(e.target.value)}
        >
          <option value="">{gt`All projects`}</option>
          {groups.map((g) => (
            <option key={g.projectKey} value={g.projectKey}>
              {g.displayName}
            </option>
          ))}
        </select>
        <select
          className="min-w-0 rounded border bg-background p-1"
          aria-label={gt`Filter by device`}
          value={device}
          onChange={(e) => setDevice(e.target.value)}
        >
          <option value="">{gt`All devices`}</option>
          {ids.map((id) => (
            <option key={id} value={id}>
              {labels.get(id) ?? id}
            </option>
          ))}
        </select>
        <select
          className="min-w-0 rounded border bg-background p-1"
          aria-label={gt`Filter by status`}
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          {Object.entries({
            "": gt`All states`,
            working: gt`Working`,
            idle: gt`Idle`,
            waiting: gt`Waiting`,
            queued: gt`Queued`,
            approval: gt`Approval`,
            failed: gt`Failed`,
            completed: gt`Completed`,
            moved: gt`Moved`,
            archived: gt`Archived`,
          }).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <input
          className="min-w-0 rounded border px-1"
          type="date"
          aria-label={gt`Updated since`}
          value={since}
          onChange={(e) => setSince(e.target.value)}
        />
      </div>
      <p role="status" className="text-muted-foreground">
        {hits.length} <T>results</T>
        {includeArchived && (
          <span className="mt-1 block">
            <T>
              Archived message search is limited to recent history. Older titles remain searchable.
            </T>
          </span>
        )}
        {remote.isPending || archives.isLoading
          ? gt` · Searching…`
          : remote.failed || archives.error || labels.size > ids.length
            ? gt` · Partial results`
            : ""}
      </p>
      <div
        className="h-[calc(100dvh-16rem)] min-h-48"
        role="listbox"
        aria-label={gt`Search results`}
        id="sidebar-thread-search-results"
      >
        <LegendList
          className="h-full min-h-0 overflow-x-hidden overscroll-y-contain"
          key={signature}
          ref={list}
          data={hits}
          estimatedItemSize={76}
          keyExtractor={(h) => h.key}
          extraData={highlight}
          renderItem={({ item, index }) => (
            <button
              type="button"
              role="option"
              aria-selected={highlight === index}
              onClick={item.open}
              className="w-full rounded-md p-2 text-left hover:bg-muted aria-selected:bg-muted"
            >
              <span className="block truncate text-sm font-medium">{item.title}</span>
              <span className="block text-xs text-muted-foreground">{item.detail}</span>
              {item.snippet && <span className="mt-1 line-clamp-2 text-xs">{item.snippet}</span>}
            </button>
          )}
        />
      </div>
    </section>
  );
}
