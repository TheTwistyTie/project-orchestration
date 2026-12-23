import { faultExercise, faultSizes } from "../projectFaults";
import { historyReviewStore } from "../historyReviewStore";
import * as Schema from "effect/Schema";
import {
  historyBoard,
  remapReview,
  convertHistory,
  groups,
  kinds,
  decisions,
  overridesSchema,
  type Overrides,
  advanceReplay,
  simulate,
  totalTicks,
} from "../historyConversion";
import { createFileRoute, Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { LegendList } from "@legendapp/list/react";
import { useRef, useState, useEffect } from "react";
import { SidebarInset, SidebarTrigger, useSidebarVisibility } from "../components/ui/sidebar";
import { useClientSettings } from "../hooks/useSettings";
import { dashboardEnabledForClient } from "../projectDashboard";
import { type HistoryHit, type HistoryMessages, openHistory, simulatedTopics } from "../projectLab";

export const Route = createFileRoute("/_chat/project-lab")({ component: Lab });
function Lab() {
  const enabled = useClientSettings(dashboardEnabledForClient);
  const sidebarVisible = useSidebarVisibility();
  const [simulation, setSimulation] = useState(true);
  if (!import.meta.env.DEV || !enabled)
    return (
      <SidebarInset>
        <Link to="/">
          <T>Return to threads</T>
        </Link>
      </SidebarInset>
    );
  return (
    <SidebarInset className="h-dvh overflow-hidden">
      <header className="drag-region flex h-12 shrink-0 items-center gap-3 border-b px-4 text-xs text-muted-foreground">
        {!sidebarVisible && <SidebarTrigger />}
        <T>Development only · No agent execution</T>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-4 p-6">
        <h1 className="text-2xl font-semibold tracking-tight">
          <T>History & simulation</T>
        </h1>
        <div className="flex gap-2 text-sm">
          <button
            type="button"
            className="rounded-md border px-3 py-1.5 aria-pressed:bg-muted"
            aria-pressed={simulation}
            onClick={() => setSimulation(true)}
          >
            <T>Simulation</T>
          </button>
          <button
            type="button"
            className="rounded-md border px-3 py-1.5 aria-pressed:bg-muted"
            aria-pressed={!simulation}
            onClick={() => setSimulation(false)}
          >
            <T>Local history</T>
          </button>
        </div>
        <div hidden={!simulation} className="min-h-0 overflow-y-auto">
          {simulation && <Simulation />}
        </div>
        <div hidden={simulation} className="min-h-0 flex-1">
          <History />
        </div>
      </div>
    </SidebarInset>
  );
}
function highlightMatch(text: string, query: string) {
  const at = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1;
  if (at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <mark>{text.slice(at, at + query.length)}</mark>
      {text.slice(at + query.length)}
    </>
  );
}
export const historyProjectSchema = Schema.Struct({
  order: Schema.optionalKey(Schema.Array(Schema.String)),
  current: overridesSchema,
  undo: Schema.NullOr(overridesSchema),
});
type HistoryProject = typeof historyProjectSchema.Type;
const historyKey = (identity: string, copy: string) =>
  "history-organization:v2:" + identity + ":" + copy;
type Archive = Awaited<ReturnType<typeof openHistory>>;
const decodeReview = Schema.decodeUnknownSync(Schema.fromJsonString(historyProjectSchema));
const encodeReview = Schema.encodeSync(Schema.fromJsonString(historyProjectSchema));
export function restoreReview(archive: Pick<Archive, "order">, raw: string | null): HistoryProject {
  if (!raw) return { current: {}, undo: null };
  const saved = decodeReview(raw);
  if (!archive.order) return saved;
  if (!saved.order) throw new Error("Missing review IDs");
  const visible = new Set(archive.order);
  const order = [...archive.order, ...saved.order.filter((id) => !visible.has(id))];
  return {
    order,
    current: remapReview(saved.current, saved.order, order),
    undo: saved.undo ? remapReview(saved.undo, saved.order, order) : null,
  };
}
export function History() {
  const gt = useGT();
  const [source, setSource] = useState<Awaited<ReturnType<typeof openHistory>>>();
  const [selected, setSelected] = useState<number>();
  const [messages, setMessages] = useState<HistoryMessages>([]);
  const [query, setQuery] = useState("");
  const [error, setError] = useState(false);
  const generation = useRef(0);
  const [results, setResults] = useState<{ query: string; hits: HistoryHit[] }>();
  const [position, setPosition] = useState(0);
  const [filter, filterBy] = useState("");
  const [timeline, sortByTime] = useState(false);
  const [covered, progress] = useState(0);
  const [signals, setSignals] = useState<Archive["evidence"]>();
  const [slot, changeSlot] = useState("A");
  const [graphError, explain] = useState("");
  const openedRaw = useRef<string | null>(null);
  const decoded = useRef(false);
  const [storageError, warn] = useState(false);
  const [reset, confirmReset] = useState(false);
  const [project, show] = useState<HistoryProject>({ current: {}, undo: null });
  const reviewGeneration = useRef(0);
  const [saving, setSaving] = useState(false);
  async function loadProject(archive: Archive, copy: string) {
    const token = ++reviewGeneration.current;
    setSaving(true);
    explain("");
    confirmReset(false);
    try {
      decoded.current = false;
      openedRaw.current = null;
      const raw = await historyReviewStore(historyKey(archive.reviewIdentity, copy));
      if (token !== reviewGeneration.current) return;
      openedRaw.current = raw;
      show(restoreReview(archive, raw));
      decoded.current = true;
      warn(false);
    } catch {
      if (token === reviewGeneration.current) {
        show({ current: {}, undo: null });
        warn(true);
      }
    } finally {
      if (token === reviewGeneration.current) setSaving(false);
    }
  }
  async function persist(next: HistoryProject | null) {
    if (!source || saving || (!decoded.current && (next || openedRaw.current === null)))
      return false;
    explain("");
    if (next) {
      const result = historyBoard(
        convertHistory(source.index.threads, next.current),
        convertHistory(source.index.threads, project.current),
      );
      if ("error" in result) {
        explain(
          result.error === "missing"
            ? gt`Restore missing parents or move their members first.`
            : gt`This would create a circular group or supervisor.`,
        );
        return false;
      }
      if (source.order) next = { ...next, order: project.order ?? source.order };
    }
    const token = reviewGeneration.current;
    setSaving(true);
    try {
      const value = await historyReviewStore(historyKey(source.reviewIdentity, slot), {
        expected: openedRaw.current,
        next: next ? encodeReview(next) : null,
      });
      if (token !== reviewGeneration.current) return false;
      decoded.current = true;
      openedRaw.current = value;
      show(next ?? { current: {}, undo: null });
      warn(false);
      confirmReset(false);
      return true;
    } catch {
      if (token === reviewGeneration.current) warn(true);
      return false;
    } finally {
      if (token === reviewGeneration.current) setSaving(false);
    }
  }
  const overrides = project.current;
  const save = (fn: (before: Overrides) => Overrides) =>
    persist({ current: fn(overrides), undo: overrides });
  const rows = convertHistory(source?.index.threads ?? [], overrides, signals);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stop reading the previous archive when replaced or closed.
  useEffect(() => {
    if (!source) return;
    const controller = new AbortController();
    void source
      .build(controller.signal, (n) => {
        if (!controller.signal.aborted) {
          progress(n);
          if (n === source.index.threads.length) setSignals(new Map(source.evidence));
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setSignals(new Map(source.evidence));
          progress(source.evidence.size);
          setError(true);
        }
      });
    return () => controller.abort();
  }, [source]);
  const search = query.trim();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel asynchronous local file reads on a new query, file change or unmount.
  useEffect(() => {
    if (!source || !search) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      void source
        .search(search, controller.signal)
        .then((hits) => {
          if (!controller.signal.aborted) setResults({ query: search, hits });
        })
        .catch(() => {
          if (!controller.signal.aborted) setError(true);
        });
    }, 250);
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [source, search]);
  const matches = search
    ? results?.query === search
      ? results.hits
      : undefined
    : source?.index.threads.map((_, index) => ({ index, position: -1, matches: 0, excerpt: "" }));
  const hits = matches?.filter(({ index }) => {
    const row = rows[index];
    return (
      !filter ||
      row?.group === filter ||
      row?.confidence === filter ||
      (filter === "Needs review" && row?.confidence === "Bulk assigned") ||
      row?.decision === filter ||
      (filter === "Repeated title" && row?.repeated)
    );
  });
  if (timeline)
    hits?.sort((a, b) =>
      (rows[a.index]?.updated ?? "").localeCompare(rows[b.index]?.updated ?? ""),
    );
  const matchPositions = search
    ? messages.flatMap((m, i) => (m.text.toLowerCase().includes(search.toLowerCase()) ? [i] : []))
    : [];
  const pageSize = 50;
  const first = Math.floor(position / pageSize) * pageSize;
  return (
    <div className="flex h-full flex-col gap-3 text-sm">
      <code className="select-text text-xs">
        %LOCALAPPDATA%\T3-Improvements\TestProjects\Phase2e
      </code>
      <p className="text-muted-foreground">
        <T>
          Read-only conversation copies. Choose a .t3history working copy. Searches stay on this
          device.
        </T>
      </p>
      <input
        type="file"
        accept=".t3history"
        aria-label={gt`Open local history`}
        className="max-w-full text-xs file:mr-3 file:rounded-md file:border file:px-3 file:py-2"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          const request = ++generation.current;
          setSource(undefined);
          progress(0);
          setSignals(undefined);
          filterBy("");
          sortByTime(false);
          e.target.value = "";
          setResults(undefined);
          setPosition(0);
          setMessages([]);
          setSelected(undefined);
          setQuery("");
          setError(false);
          try {
            const archive = await openHistory(file);
            if (request === generation.current) {
              await loadProject(archive, slot);
              if (request !== generation.current) return;
              setSource(archive);
            }
          } catch {
            if (request === generation.current) setError(true);
          }
        }}
      />
      {error && (
        <p role="alert">
          <T>Unable to read this history. Check the file format and try again.</T>
        </p>
      )}
      {source && (
        <div
          inert={saving}
          className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] grid-cols-[minmax(10rem,35%)_minmax(0,1fr)] overflow-hidden rounded-lg border"
        >
          <section className="flex min-h-0 flex-col gap-2 border-r p-3">
            <h2 className="break-all font-medium">
              {source.index.project} · {hits?.length ?? gt`Searching…`}
            </h2>
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <progress
                className="min-w-0 flex-1"
                value={covered}
                max={source.index.threads.length || 1}
              />
              {covered} / {source.index.threads.length} <T>indexed</T>
              <span>
                {source.order
                  ? gt`Version 2 · review shared by project ID and slot`
                  : gt`Version 1 · corrections stay with this exact file and slot`}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <select
                className="rounded border p-1"
                aria-label={gt`Filter organization`}
                value={filter}
                onChange={(e) => filterBy(e.target.value)}
              >
                <option value="">{gt`All conversations`}</option>
                {[
                  ...groups,
                  "Needs review",
                  "Repeated title",
                  "Bulk assigned",
                  "Reviewed",
                  ...decisions,
                ].map((g) => (
                  <option key={g}>{g}</option>
                ))}
              </select>
              <label>
                <input
                  type="checkbox"
                  checked={timeline}
                  onChange={(e) => sortByTime(e.target.checked)}
                />{" "}
                <T>Oldest first</T>
              </label>
            </div>
            <div className="flex flex-wrap gap-2 text-xs">
              <select
                disabled={saving}
                value={slot}
                aria-label={gt`Test project`}
                onChange={(e) => {
                  changeSlot(e.target.value);
                  void loadProject(source, e.target.value);
                  filterBy("");
                  setSelected(undefined);
                  setMessages([]);
                  generation.current++;
                }}
              >
                {["A", "B", "C"].map((copy) => (
                  <option key={copy} value={copy}>
                    {gt`Test project`} {copy}
                  </option>
                ))}
              </select>
              <button
                disabled={!project.undo}
                onClick={() => {
                  if (project.undo) void persist({ current: project.undo, undo: null });
                }}
              >
                <T>Undo assignment</T>
              </button>
              {reset ? (
                <>
                  <button onClick={() => void persist(null)}>
                    <T>Confirm reset</T> {slot}
                  </button>
                  <button onClick={() => confirmReset(false)}>
                    <T>Cancel</T>
                  </button>
                </>
              ) : (
                <button onClick={() => confirmReset(true)}>
                  <T>Reset test project</T>
                </button>
              )}
              {graphError && <p role="alert">{graphError}</p>}
              {project.order && project.order.length > source.index.threads.length && (
                <p>
                  <T>Missing thread IDs retained</T> ·{" "}
                  {project.order.length - source.index.threads.length}
                </p>
              )}
              {storageError && (
                <p role="alert">
                  <T>
                    Could not load or save corrections. Reopen the copy to check storage and changes
                    from other windows.
                  </T>
                </p>
              )}
            </div>
            <input
              type="search"
              value={query}
              placeholder={gt`Search titles and messages`}
              aria-label={gt`Search titles and messages`}
              onChange={(e) => {
                setQuery(e.target.value);
                setError(false);
              }}
              className="min-w-0 rounded-md border px-2 py-1.5"
            />
            <div className="min-h-0 flex-1">
              {hits && (
                <LegendList
                  className="h-full min-h-0 overflow-x-hidden overscroll-y-contain"
                  style={{ height: "100%", maxHeight: "55dvh" }}
                  key={`history-${search}`}
                  data={hits}
                  estimatedItemSize={76}
                  extraData={{ selected, filter, overrides, signals }}
                  keyExtractor={(item) => String(item.index)}
                  renderItem={({ item }) => {
                    const t = source.index.threads[item.index];
                    if (!t) return null;
                    return (
                      <button
                        type="button"
                        aria-pressed={selected === item.index}
                        className="block w-full rounded-md p-2 text-left hover:bg-muted aria-pressed:bg-muted"
                        onClick={async () => {
                          const request = ++generation.current;
                          setSelected(item.index);
                          setMessages([]);
                          setError(false);
                          setPosition(Math.max(0, item.position));
                          try {
                            const rows = await source.read(item.index);
                            if (request === generation.current) setMessages(rows);
                          } catch {
                            if (request === generation.current) setError(true);
                          }
                        }}
                      >
                        <span className="block truncate">{t.title}</span>
                        <span className="block text-xs text-muted-foreground">
                          #{item.index + 1} · {t.updated.slice(0, 10)} · {t.count} <T>messages</T>
                          {t.archived ? gt` · Archived` : ""}
                        </span>
                        <span className="block truncate text-xs">
                          {rows[item.index]?.group} · {rows[item.index]?.kind} ·{" "}
                          {rows[item.index]?.confidence} · P{rows[item.index]?.priority}
                          {rows[item.index]?.parent !== undefined && (
                            <> · ↳ #{(rows[item.index]?.parent ?? 0) + 1}</>
                          )}
                        </span>
                        {item.matches > 0 && (
                          <span className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                            {item.matches} <T>matches</T> · {item.excerpt}
                          </span>
                        )}
                      </button>
                    );
                  }}
                />
              )}
            </div>
          </section>
          <section className="flex min-h-0 min-w-0 flex-col gap-2 p-4">
            {selected === undefined ? (
              <T>Select a conversation to read its history.</T>
            ) : (
              <h2 className="truncate font-semibold">{source.index.threads[selected]?.title}</h2>
            )}
            {selected !== undefined && rows[selected] && (
              <ReviewHistory
                key={JSON.stringify([source.identity, slot, selected, overrides[selected]])}
                titles={source.index.threads}
                row={rows[selected]}
                rows={rows}
                ids={hits?.map((h) => h.index) ?? []}
                save={save}
              />
            )}
            {messages.length > 0 && (
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <button
                  type="button"
                  disabled={first === 0}
                  className="disabled:opacity-40"
                  onClick={() => setPosition(first - pageSize)}
                >
                  <T>Earlier</T>
                </button>
                <span>
                  {first + 1}–{Math.min(first + pageSize, messages.length)} / {messages.length}
                </span>
                <button
                  type="button"
                  disabled={first + pageSize >= messages.length}
                  className="disabled:opacity-40"
                  onClick={() => setPosition(first + pageSize)}
                >
                  <T>Later</T>
                </button>
                {matchPositions.length > 0 && (
                  <button
                    type="button"
                    className="rounded border px-2 py-1"
                    onClick={() =>
                      setPosition(
                        matchPositions.find((n) => n > position) ?? matchPositions[0] ?? 0,
                      )
                    }
                  >
                    <T>Next match</T> ({matchPositions.length})
                  </button>
                )}
              </div>
            )}
            <div
              key={`${selected}-${first}-${position}`}
              className="min-h-0 flex-1 space-y-5 overflow-y-auto"
            >
              {messages.slice(first, first + pageSize).map((m, i) => (
                <article
                  key={m.key}
                  ref={(node) => {
                    if (node && i + first === position) node.scrollIntoView({ block: "start" });
                  }}
                  className="space-y-1"
                >
                  <h3 className="text-xs font-medium text-muted-foreground">
                    {m.role === "user" ? gt`User` : gt`Assistant`} · {m.time}
                  </h3>
                  <p className="whitespace-pre-wrap wrap-anywhere">
                    {highlightMatch(m.text, search)}
                  </p>
                </article>
              ))}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
function Simulation() {
  const gt = useGT();
  const [host, setHost] = useState("");
  const [step, setStep] = useState(0);
  const rows = simulatedTopics
    .flatMap((t) => [...t.children])
    .filter((c) => !host || c.host === host);
  const done = (name: string) => step > 0 && name === "Validate building placement";
  return (
    <section className="space-y-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">
          <T>Colony systems · Simulated project</T>
        </h2>
        <select
          className="rounded-md border bg-background p-2"
          aria-label={gt`Simulated device`}
          value={host}
          onChange={(e) => setHost(e.target.value)}
        >
          <option value="">
            <T>All devices</T>
          </option>
          <option value="Studio PC">{simulatedTopics[0].host}</option>
          <option value="Build PC">{simulatedTopics[1].host}</option>
        </select>
      </div>
      <p className="text-muted-foreground">
        {rows.length} <T>subthreads</T> ·{" "}
        {rows.reduce((n, c) => n + (done(c.name) ? 0 : c.queue), 0)} <T>queued messages</T> ·{" "}
        {rows.filter((c) => c.status === "Approval").length} <T>awaiting approval</T>
      </p>
      <Replay />
      <div className="rounded-lg border p-4 font-medium">
        <T>Pinned orchestrator</T> · {simulatedTopics[0].host}
      </div>
      {simulatedTopics.map((t) => (
        <details key={t.name} open className="rounded-lg border p-3">
          <summary className="cursor-pointer font-medium">
            P{t.priority} · {t.name} · {t.kind} · {t.host}
          </summary>
          {t.children
            .filter((c) => !host || c.host === host)
            .map((c) => (
              <div
                key={c.name}
                className="mt-2 ml-2 flex flex-wrap justify-between gap-2 border-l pl-4 text-sm"
              >
                <span>
                  P{c.priority} · {c.name}
                </span>
                <span className="text-xs text-muted-foreground">
                  {c.host} · {done(c.name) ? gt`Completed` : c.status} ·{" "}
                  {done(c.name) ? 0 : c.queue} <T>queued</T>
                </span>
              </div>
            ))}
        </details>
      ))}
      <button
        type="button"
        className="rounded-md bg-muted px-3 py-2"
        onClick={() => setStep(step ? 0 : 1)}
      >
        {step ? gt`Reset simulation` : gt`Complete placement validation`}
      </button>
    </section>
  );
}

type Converted = ReturnType<typeof convertHistory>;
function ReviewHistory({
  titles,
  row,
  rows,
  ids,
  save,
}: {
  titles: readonly { title: string }[];
  row: Converted[number];
  rows: Converted;
  ids: number[];
  save: (fn: (before: Overrides) => Overrides) => Promise<boolean>;
}) {
  const gt = useGT();
  const [parent, assign] = useState(row.parent);
  const [priority, rank] = useState(row.priority);
  const [group, setGroup] = useState(row.group);
  const [kind, setKind] = useState(row.kind);
  const [decision, setDecision] = useState(row.decision);
  const [bulk, setBulk] = useState(false);
  const [includeReviewed, include] = useState(false);
  const protectedCount = ids.filter((id) => rows[id]?.locked).length;
  const reviewed = ids.filter(
    (id) => !rows[id]?.locked && rows[id]?.confidence === "Reviewed",
  ).length;
  const targets = ids.filter(
    (id) => !rows[id]?.locked && (includeReviewed || rows[id]?.confidence !== "Reviewed"),
  );
  const [locked, setLocked] = useState(row.locked ?? false);
  const [preview, setPreview] = useState<number[]>();
  const [stale, invalid] = useState(false);
  const [accept, accepting] = useState(false);
  const suggestions = ids.filter((id) => !rows[id]?.locked && rows[id]?.confidence === "Suggested");
  const expected = accept ? suggestions : bulk ? targets : [row.index];
  async function apply(transfer: boolean) {
    if (!preview) return;
    if (preview.length !== expected.length || preview.some((id, i) => expected[i] !== id)) {
      setPreview(undefined);
      invalid(true);
      return;
    }
    const saved = await save((before) => {
      const next = { ...before };
      for (const id of preview) {
        const current = rows[id];
        if (!current || (bulk && current.locked)) continue;
        if (accept) {
          next[id] = {
            group: current.group,
            priority: current.priority,
            kind: current.kind,
            decision: current.decision,
            supervisor: current.supervisor,
          };
          continue;
        }
        next[id] = {
          group,
          priority: bulk ? current.priority : priority,
          ...(!bulk && parent !== undefined ? { parent } : {}),
          ...(transfer
            ? !bulk && parent !== undefined
              ? { manager: parent }
              : {}
            : current.manager !== undefined
              ? { manager: current.manager }
              : {}),
          bulk,
          locked: !bulk && locked,
          kind: bulk ? current.kind : kind,
          decision: bulk ? current.decision : decision,
          supervisor: transfer
            ? group === "Unassigned" || (!bulk && parent !== undefined)
              ? null
              : group
            : current.supervisor,
        };
      }
      return next;
    });
    if (saved) setPreview(undefined);
  }
  return (
    <details className="max-h-[45%] overflow-auto rounded-md border bg-muted/20 p-2 text-xs">
      <summary className="cursor-pointer">
        {row.group} · {row.kind} · {row.decision} · <T>Review assignment</T>
      </summary>
      <p className="my-2">
        {row.confidence} · {row.candidates.join(", ") || gt`No title match`}{" "}
        {row.hints.length > 0 && (
          <span>
            <T>Prompt matches</T> · {row.hints.join(", ")}{" "}
          </span>
        )}
        {row.repeated ? gt`· Repeated title` : ""} · <T>Original device unknown</T> ·{" "}
        <T>Supervisor</T>{" "}
        {row.manager !== undefined ? titles[row.manager]?.title : (row.supervisor ?? gt`Unknown`)}
      </p>
      <p>
        <T>
          Local test project only. Promote a thread to use it as a parent. Bulk grouping moves
          members to the selected group root.
        </T>
      </p>
      <fieldset disabled={Boolean(preview)} className="my-2 flex flex-wrap gap-2">
        <select
          aria-label={gt`Group`}
          value={group}
          onChange={(e) => setGroup(groups.find((g) => g === e.target.value) ?? row.group)}
        >
          {groups.map((g) => (
            <option key={g}>{g}</option>
          ))}
        </select>
        <select
          disabled={bulk}
          aria-label={gt`Topic type`}
          value={kind}
          onChange={(e) => setKind(kinds.find((g) => g === e.target.value) ?? row.kind)}
        >
          {kinds.map((g) => (
            <option key={g}>{g}</option>
          ))}
        </select>
        <select
          disabled={bulk}
          aria-label={gt`Parent topic`}
          value={parent ?? ""}
          onChange={(e) => assign(e.target.value === "" ? undefined : Number(e.target.value))}
        >
          <option value="">{gt`Group root`}</option>
          {rows
            .filter((r) => r.kind !== "Thread" && r.index !== row.index)
            .map((r) => (
              <option key={r.index} value={r.index}>
                #{r.index + 1} · {titles[r.index]?.title}
              </option>
            ))}
        </select>
        <select
          disabled={bulk}
          aria-label={gt`Task priority`}
          value={priority}
          onChange={(e) =>
            rank(([2, 3, 4, 5] as const).find((n) => String(n) === e.target.value) ?? 3)
          }
        >
          {[2, 3, 4, 5].map((n) => (
            <option key={n} value={n}>
              P{n}
            </option>
          ))}
        </select>
        <select
          disabled={bulk}
          aria-label={gt`Decision`}
          value={decision}
          onChange={(e) => setDecision(decisions.find((g) => g === e.target.value) ?? row.decision)}
        >
          {decisions.map((g) => (
            <option key={g}>{g}</option>
          ))}
        </select>
        <label>
          <input type="checkbox" checked={bulk} onChange={(e) => setBulk(e.target.checked)} />{" "}
          <T>All filtered results</T> ({ids.length})
        </label>
        <label>
          <input
            type="checkbox"
            disabled={bulk}
            checked={locked}
            onChange={(e) => setLocked(e.target.checked)}
          />
          <T>Protect from bulk changes</T>
        </label>
        {bulk && reviewed > 0 && (
          <label>
            <input
              checked={includeReviewed}
              type="checkbox"
              onChange={(e) => include(e.target.checked)}
            />{" "}
            <T>Overwrite individually reviewed rows</T> ({reviewed})
          </label>
        )}
        <button
          className="underline"
          disabled={bulk && !targets.length}
          onClick={() => {
            accepting(false);
            invalid(false);
            setPreview(bulk ? targets : [row.index]);
          }}
        >
          <T>Preview</T>
        </button>
        <button
          disabled={!suggestions.length}
          onClick={() => {
            accepting(true);
            invalid(false);
            setPreview(suggestions);
          }}
        >
          <T>Review filtered suggestions</T> ({suggestions.length})
        </button>
        {stale && (
          <p role="alert">
            <T>Eligible threads changed. Preview again.</T>
          </p>
        )}
        <button
          className="underline"
          disabled={bulk}
          onClick={() =>
            void save((before) => {
              const next = { ...before };
              delete next[row.index];
              return next;
            })
          }
        >
          <T>Reset this thread</T>
        </button>
      </fieldset>
      {preview && (
        <div className="flex flex-wrap gap-3 border-t pt-2">
          <strong>
            {preview.length} →{" "}
            {accept
              ? gt`Suggested groups`
              : !bulk && parent !== undefined
                ? titles[parent]?.title
                : group}{" "}
            {bulk && (
              <>
                · {protectedCount} <T>protected and skipped</T> ·{" "}
                {!accept && includeReviewed ? reviewed : 0} <T>reviewed assignments replaced</T>
              </>
            )}
          </strong>
          <button className="underline" onClick={() => void apply(false)}>
            <T>Keep supervisors</T>
          </button>
          {!accept && (
            <button className="underline" onClick={() => void apply(true)}>
              {!bulk && parent !== undefined
                ? gt`Transfer to topic`
                : group === "Unassigned"
                  ? gt`Clear supervisors`
                  : gt`Transfer to group`}
            </button>
          )}
          <button onClick={() => setPreview(undefined)}>
            <T>Cancel</T>
          </button>
        </div>
      )}
    </details>
  );
}
export function Replay() {
  const [exercise, report] = useState<ReturnType<typeof faultExercise>>();
  const gt = useGT();
  const [frame, update] = useState(() => simulate(0, false)),
    [offline, disconnect] = useState(false),
    [running, play] = useState(false);
  const tick = frame.tick;
  const [prompt, write] = useState(""),
    [dialog, reply] = useState<{ id: number; text: string }[]>([]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the replay clock runs only while playing the local fixture.
  useEffect(() => {
    if (!running || tick >= totalTicks) return;
    const timer = window.setTimeout(
      () =>
        update((previous) =>
          advanceReplay(previous, Math.min(totalTicks, previous.tick + 1), offline),
        ),
      240,
    );
    return () => window.clearTimeout(timer);
  }, [tick, running, offline]);
  return (
    <section className="space-y-3 rounded-lg border p-4">
      <details className="text-xs">
        <summary className="cursor-pointer">
          <T>Fault simulator</T>
        </summary>
        <p>
          <T>
            Local synthetic requests. Each thread sends one request. Only known failures and offline
            requests retry. Ambiguous results stay on hold.
          </T>
        </p>
        <div className="flex gap-2">
          {faultSizes.map((n) => (
            <button
              key={n}
              className="rounded border px-2 py-1"
              onClick={() => report(faultExercise(n))}
            >{gt`Run ${n} threads`}</button>
          ))}
        </div>
        {exercise && (
          <div role="status">
            <p>
              <T>Completed</T> {exercise.completed} / {exercise.size} ·{" "}
              <T>Restored after disconnect</T> {exercise.reconnected} · <T>Provider retries</T>{" "}
              {exercise.recovered} · <T>Duplicates suppressed</T> {exercise.duplicates}
            </p>
            <p>
              <T>Interrupted</T> {exercise.interrupted} · <T>Unknown delivery</T> {exercise.unknown}{" "}
              · <T>Conflicting instructions</T> {exercise.conflicts} · <T>Escalations</T>{" "}
              {exercise.escalations} · {exercise.pages} <T>pages</T>
            </p>
            <p>
              <T>Late receipts</T> {exercise.lateReceipts} · <T>Stale receipts rejected</T>{" "}
              {exercise.staleRejected}
            </p>
            <p>
              <T>Aged request served at step</T> {exercise.agedWait} ·{" "}
              <T>Continuous human input held agent work for all steps</T> {exercise.saturatedWait}
            </p>
            <p>
              <T>Queue exercise</T> ·{" "}
              {exercise.order
                .map(
                  (i) => [gt`Aged request`, gt`New blocker`, gt`First human`, gt`Second human`][i],
                )
                .join(" → ")}
            </p>
          </div>
        )}
      </details>
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <strong>
          <T>20 topics · 20 workers</T> · {tick}/{totalTicks}
        </strong>
        <button
          className="rounded border px-2 py-1"
          disabled={tick === totalTicks}
          onClick={() => play(!running)}
        >
          {running && tick < totalTicks ? <T>Pause</T> : <T>Play</T>}
        </button>
        <button
          disabled={tick === totalTicks}
          onClick={() => {
            play(false);
            update((previous) =>
              advanceReplay(previous, Math.min(totalTicks, previous.tick + 1), offline),
            );
          }}
        >
          <T>Step</T>
        </button>
        <button
          onClick={() => {
            play(false);
            report(undefined);
            update(simulate(0, false));
            disconnect(false);
            write("");
            reply([]);
          }}
        >
          <T>Reset replay</T>
        </button>
        <label>
          <input
            type="checkbox"
            checked={offline}
            onChange={(e) => {
              const value = e.target.checked;
              disconnect(value);
              update((previous) => advanceReplay(previous, previous.tick, value));
            }}
          />{" "}
          <T>Disconnect Mac from step 6 onward</T>
        </label>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <strong>
            <T>Direct conversation · simulated</T>
          </strong>
          <div className="max-h-36 overflow-auto py-2">
            {dialog.map((line) => (
              <p className="break-words" key={line.id}>
                {line.text}
              </p>
            ))}
          </div>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!prompt.trim()) return;
              reply([
                ...dialog,
                { id: dialog.length, text: prompt },
                {
                  id: dialog.length + 1,
                  text: "Coordinator · " + frame.internal.length + " updates received",
                },
              ]);
              write("");
            }}
          >
            <input
              aria-label={gt`Simulated prompt`}
              value={prompt}
              onChange={(e) => write(e.target.value)}
              className="min-w-0 flex-1 rounded border p-1"
            />
            <button>
              <T>Send</T>
            </button>
          </form>
          <p className="mt-2 text-xs">
            <T>Inbox</T> · {frame.inbox.join(", ") || "0"}
          </p>
        </div>
        <div className="text-xs">
          <p>
            {frame.internal.length} <T>received</T> · {frame.waiting} <T>waiting</T> ·{" "}
            {frame.retries} <T>duplicates suppressed</T> · {frame.answered}{" "}
            <T>answered by parents</T>
          </p>
          <div className="mt-2 max-h-40 overflow-auto">
            {frame.topics.map((t) => (
              <p className="border-t py-1" key={t.id}>
                {t.id + 1} · {t.kind} · {t.parent} → {t.child} · {t.host} · {t.provider} · {t.mode}{" "}
                · {t.status}{" "}
                {t.dependency !== null && (
                  <>
                    · <T>Depends on</T> {t.dependency + 1}
                  </>
                )}
              </p>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
