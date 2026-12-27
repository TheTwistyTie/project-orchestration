import { ProjectPlanPanel } from "./ProjectPlan";
import { type PromoteAnswer, ProjectDecisions } from "./ProjectDecisions";
import { LegendList } from "@legendapp/list/react";
import {
  type EnvironmentId,
  type ProjectOwnership,
  type TopicEdit,
  type TopicRow,
  ThreadId,
} from "@t3tools/contracts";
import type { EnvironmentThreadShell as Thread } from "@t3tools/client-runtime/state/models";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { T, part, plural, useGT } from "gt-react";
import { ChevronRightIcon, PencilIcon } from "lucide-react";
import { useState, useRef, type ReactNode } from "react";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { familyActivityRank, topicExecution, workspaceKey } from "../projectDashboard";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";

import { useAtomMount } from "@effect/atom-react";
import { threadFamilies } from "../state/threads";
function BoardFamily({
  host,
  id,
  missing,
}: {
  host: EnvironmentId;
  id: ThreadId;
  missing: boolean;
}) {
  // Keep an acquired family mounted once it supplies a previously missing shell.
  const [needed, retain] = useState(missing);
  if (missing && !needed) retain(true);
  return needed ? <MountedFamily host={host} id={id} /> : null;
}
function MountedFamily({ host, id }: { host: EnvironmentId; id: ThreadId }) {
  useAtomMount(threadFamilies.mountAtom(host, id, "project-topics"));
  return null;
}
import { ProjectQueue } from "./ProjectQueue";
import { ControlPane, type ControlSection } from "./ProjectControls";
import type { ThreadRowSlots } from "./ProjectThreadRow";
import { Button } from "./ui/button";
import { ExchangeHistory, ProjectJournal } from "./ProjectJournal";
type Props = {
  sections: ReadonlySet<ControlSection>;
  section: ControlSection | null;
  onSection: (section: ControlSection) => void;
  organizing: boolean;
  onOrganized: () => void;
  exchangesEnabled: boolean;
  questions: boolean;
  journalEnabled: boolean;
  unverified: boolean;
  state: ProjectOwnership;
  host: EnvironmentId;
  label: string;
  writable: boolean;
  all: readonly Thread[];
  visible: readonly Thread[];
  remoteParents?: ReadonlyMap<string, string>;
  blockers: ReadonlyMap<ThreadId, readonly ThreadId[]>;
  importance: (id: ThreadId) => TopicRow["priority"] | null | undefined;
  firstStart: (id: ThreadId) => string | null | undefined;
  band: (t: Thread) => number;
  filtered: boolean;
  attention: (t: Thread) => boolean;
  render: (t: Thread, slots: ThreadRowSlots) => ReactNode;
  empty: ReactNode;
  open: (id: ThreadId) => void;
};
const collapsedSchema = Schema.Array(Schema.String);
const priorityOptions = [2, 3, 4, 5] as const;
type Editor = {
  picked: boolean;
  basis: string;
  ids: ThreadId[];
  mode: "edit" | "move" | "links";
  kind: TopicRow["kind"];
  priority: TopicRow["priority"];
  parent: ThreadId | null;
  references: readonly ThreadId[];
  dependsOn: readonly ThreadId[];
};
export function ProjectTopics({
  sections,
  section,
  onSection,
  organizing,
  onOrganized,
  exchangesEnabled,
  questions,
  journalEnabled,
  unverified,
  state,
  host,
  label,
  writable,
  all,
  visible,
  remoteParents,
  importance,
  blockers,
  firstStart,
  band,
  filtered,
  attention,
  render,
  empty,
  open,
}: Props) {
  const gt = useGT();
  const priorityNames = { 2: gt`Critical`, 3: gt`High`, 4: gt`Normal`, 5: gt`Low` };
  const [collapsed, collapse] = useLocalStorage(
    "dashboard-topics:" + workspaceKey(host, state.logicalId),
    [] as string[],
    collapsedSchema,
  );
  const [editor, edit] = useState<Editor | null>(null);
  const [picked, select] = useState<ThreadId[]>([]);
  const selected = organizing ? picked : null;
  const [error, fail] = useState("");
  const [busy, setBusy] = useState(false);
  const promotion = useRef<PromoteAnswer>(null);
  const lock = useRef(false);
  const change = useAtomCommand(serverEnvironment.projectOwnershipChange, { reportFailure: false });
  const local = (t: Thread) => t.environmentId === host && state.members.includes(t.projectId);
  const registry = new Map(all.filter(local).map((t) => [t.id, t]));
  const coordinator = state.coordinator?.threadId;
  const rows = new Map(state.topics?.rows.map((r) => [r.id, r]));
  const { steps, starts } = topicExecution(
    [...rows.values()]
      .filter((r) => r.kind)
      .map((r) => ({ ...r, firstStartedAt: firstStart(r.id) })),
  );
  const step = (t: Thread) => (local(t) ? (steps.get(t.id) ?? Infinity) : Infinity);
  const topics = [...rows.values()].filter((r) => r.kind && registry.has(r.id));
  const name = (id: ThreadId | null) =>
    !id ? gt`Unassigned` : (registry.get(id)?.title ?? gt`Unavailable thread`);
  function parent(t: Thread) {
    const row = local(t) ? rows.get(t.id) : undefined;
    return row
      ? row.parent
      : t.lineage?.relationshipToParent === "subagent"
        ? t.lineage.parentThreadId
        : null;
  }
  const supervisor = (t: Thread) => {
    const r = rows.get(t.id);
    return (
      r?.supervisor ??
      (t.lineage?.relationshipToParent === "subagent" ? t.lineage.parentThreadId : null) ??
      coordinator ??
      null
    );
  };
  const families = new Set(
    [...rows.values()].flatMap((r) => [
      r.id,
      r.parent,
      r.supervisor,
      ...r.references,
      ...r.dependsOn,
    ]),
  );
  if (coordinator) families.add(coordinator);
  const basis = JSON.stringify([
    state.members,
    state.owner,
    state.coordinator,
    state.topics?.journal.at(-1)?.requestId,
  ]);
  function begin(mode: Editor["mode"], ids: ThreadId[] = []) {
    if (lock.current) return;
    if (mode === "move" && selected) {
      const chosen = new Set(ids);
      ids = ids.filter((i) => {
        let thread = registry.get(i);
        const seen = new Set<ThreadId>();
        while (thread && !seen.has(thread.id)) {
          seen.add(thread.id);
          const up = parent(thread);
          if (!up) break;
          if (chosen.has(up)) return false;
          thread = registry.get(up);
        }
        return true;
      });
      select(ids);
      const first = ids[0] && registry.get(ids[0]);
      if (!first) return;
      const owner = supervisor(first);
      ids = ids.filter((i) => {
        const thread = registry.get(i);
        return thread && supervisor(thread) === owner;
      });
    }
    const r = ids[0] ? rows.get(ids[0]) : undefined;
    fail("");
    edit({
      picked: false,
      basis,
      mode,
      ids,
      kind: r?.kind ?? null,
      priority: r?.priority ?? 3,
      parent: null,
      references: r?.references ?? [],
      dependsOn: r?.dependsOn ?? [],
    });
  }
  function finish() {
    select([]);
    if (organizing) onOrganized();
  }
  async function commit(action: TopicEdit) {
    if (lock.current || !writable || (editor && editor.basis !== basis)) return;
    lock.current = true;
    setBusy(true);
    fail("");
    try {
      const res = await change({
        environmentId: host,
        input: {
          action: "topics",
          edit: action,
          registry: host,
          requestId: SecureRandom.uuidV4Unsafe(),
          projectId: state.owner,
          revision: state.revision,
          destination: null,
          directoryRevision: 0,
          logicalId: state.logicalId,
        },
      });
      if (res._tag === "Failure") throw squashAtomCommandFailure(res);
      if (action.type === "move" && action.parent)
        collapse(collapsed.filter((id) => id !== workspaceKey(host, action.parent!)));
      edit(null);
      if (action.type === "move" && selected) {
        const remaining = selected.filter(
          (i) => !action.ids.includes(i) && !editor?.ids.includes(i),
        );
        if (remaining.length) select(remaining);
        else finish();
      } else finish();
    } catch (e) {
      fail(e instanceof Error ? e.message : gt`Refresh the project before trying again.`);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const [filteredFolds, setFilteredFolds] = useState<string[]>([]);
  const folds = filtered ? filteredFolds : collapsed;
  const children = new Map<string, Thread[]>();
  const keys = new Set(visible.map((t) => workspaceKey(t.environmentId, t.id)));
  // A pinned or filtered parent is absent from the list, but its children still form a family.
  const byKey = new Map(all.map((t) => [workspaceKey(t.environmentId, t.id), t]));
  const headers = new Set<string>();
  const roots: Thread[] = [];
  for (const t of visible) {
    const pid = parent(t);
    const key =
      remoteParents?.get(workspaceKey(t.environmentId, t.id)) ??
      (pid ? workspaceKey(t.environmentId, pid) : "");
    const context = byKey.get(key);
    if (!keys.has(key) && !context) {
      roots.push(t);
      continue;
    }
    if (context && !keys.has(key) && !headers.has(key)) {
      headers.add(key);
      roots.push(context);
    }
    children.set(key, [...(children.get(key) ?? []), t]);
  }
  const flat: { t: Thread; depth: number; key: string; folded: boolean; count: number }[] = [];
  const priority = (t: Thread) => {
    if (!local(t)) return undefined;
    const current = importance(t.id);
    return current === undefined ? rows.get(t.id)?.priority : current;
  };
  const visited = new Set<string>();
  function visit(t: Thread, depth: number) {
    const key = workspaceKey(t.environmentId, t.id);
    if (visited.has(key)) return;
    visited.add(key);
    const nested = children.get(key) ?? [];
    const folded = nested.length > 0 && folds.includes(key);
    flat.push({ t, key, depth, count: nested.length, folded });
    if (!folded) for (const child of nested.sort(compare)) visit(child, depth + 1);
  }
  // A tree floats up when anything inside it needs a person, so folding never hides that.
  const urgent = new Map<string, boolean>();
  function needsPerson(t: Thread): boolean {
    const key = workspaceKey(t.environmentId, t.id);
    const known = urgent.get(key);
    if (known !== undefined) return known;
    urgent.set(key, false);
    const result =
      (!headers.has(key) && attention(t)) || (children.get(key) ?? []).some(needsPerson);
    urgent.set(key, result);
    return result;
  }
  const familyBand = familyActivityRank<Thread>(
    (t) => children.get(workspaceKey(t.environmentId, t.id)) ?? [],
    (t) => (headers.has(workspaceKey(t.environmentId, t.id)) ? Infinity : band(t)),
  );
  const compare = (a: Thread, b: Thread) =>
    familyBand(a) - familyBand(b) ||
    Number(needsPerson(b)) - Number(needsPerson(a)) ||
    step(a) - step(b) ||
    (priority(a) ?? Infinity) - (priority(b) ?? Infinity);
  for (const t of roots.sort(compare)) visit(t, 0);
  const target = editor?.parent ?? coordinator;
  const destination = target ? registry.get(target) : undefined;
  const stale = editor && editor.basis !== basis;
  const id = editor?.ids[0];
  return (
    <div className="flex h-full min-h-0 flex-col">
      {[...families].map((i) =>
        i ? <BoardFamily key={i} id={i} host={host} missing={!registry.has(i)} /> : null,
      )}
      {sections.has("plans") && (
        <ControlPane active={section === "plans"}>
          {!writable ? (
            <div className="space-y-2 p-3 text-sm">
              {state.plans?.some((plan) => plan.approval) ? (
                state.plans
                  .filter((plan) => plan.approval)
                  .map((plan) => (
                    <details key={plan.id} className="rounded-lg border p-3">
                      <summary className="cursor-pointer font-medium">{plan.title}</summary>
                      <p className="mt-2 whitespace-pre-line text-muted-foreground">
                        {plan.objective}
                      </p>
                    </details>
                  ))
              ) : (
                <T>No approved plans yet</T>
              )}
            </div>
          ) : (
            <ProjectPlanPanel
              importance={importance}
              titles={registry}
              key={"plans:" + workspaceKey(host, state.logicalId)}
              state={state}
              label={label}
              unverified={unverified}
              open={open}
            />
          )}
        </ControlPane>
      )}
      {sections.has("decisions") && (
        // Preloaded because an answered question can be promoted here from the journal.
        <ControlPane preload active={section === "decisions"}>
          <ProjectDecisions
            promotion={promotion}
            key={"decisions:" + workspaceKey(host, state.logicalId)}
            state={state}
            writable={writable}
            sources={[...registry.values()]}
            name={name}
            open={open}
          />
        </ControlPane>
      )}
      {sections.has("messages") && (
        <ControlPane active={section === "messages"}>
          <ProjectQueue
            key={"queue:" + state.logicalId}
            state={state}
            active={section === "messages"}
            writable={writable}
            open={open}
            name={name}
          />
        </ControlPane>
      )}
      {error && (
        <p role="alert" className="p-2 text-xs text-destructive">
          {error}
        </p>
      )}
      {section === "activity" && (
        <div className="project-control-pane">
          <section aria-label={gt`Questions and activity`} className="topic-editor">
            {exchangesEnabled && (
              <ExchangeHistory
                key={JSON.stringify([host, state.logicalId, state.members])}
                state={state}
                name={name}
                open={open}
              />
            )}
            <fieldset disabled={busy || !writable} className="grid gap-2">
              {journalEnabled && writable && (
                <ProjectJournal
                  promote={
                    sections.has("decisions")
                      ? (id, q, answer) => {
                          promotion.current?.(id, q, answer);
                          onSection("decisions");
                        }
                      : null
                  }
                  questions={questions}
                  key={workspaceKey(host, state.logicalId)}
                  state={state}
                  name={name}
                  open={open}
                  sources={[...registry.values()]
                    .filter(
                      (t) =>
                        t.id !== coordinator &&
                        !t.id.startsWith("independent:") &&
                        !t.id.startsWith("project-coordinator:"),
                    )
                    .map((t) => ({ id: t.id, title: t.title, target: supervisor(t) }))}
                />
              )}
              {writable && state.topics?.undo && (
                <button onClick={() => void commit({ type: "undo" })}>
                  <T>Undo last organization change</T>
                </button>
              )}
              {[...rows.keys()]
                .filter((i) => !registry.has(i))
                .map((i) => (
                  <button key={i} onClick={() => void commit({ type: "clear", id: i })}>
                    <T>Clear unavailable assignment</T> · {i}
                  </button>
                ))}
              {state.topics?.journal
                .toReversed()
                .map(({ at, requestId, edit: e, actor, device, handoffs }) => (
                  <p key={requestId}>
                    {new Date(at).toLocaleString()} · {e.type}{" "}
                    {e.type === "move"
                      ? e.ids.map(name).join(", ") + " → " + name(e.parent) + " · " + e.choice
                      : e.type === "undo"
                        ? ""
                        : name(e.id)}
                    {actor && (
                      <span className="block text-muted-foreground">
                        <T>Credential</T> {actor} · <T>Session reference</T> {device}
                      </span>
                    )}
                    {handoffs?.map((h) => (
                      <span className="block" key={h.threadId}>
                        <T>Owner acknowledged</T> · {name(h.threadId)} · {name(h.previous)} →{" "}
                        {name(h.next)} · <T>Execution origin</T> {name(h.origin)}
                      </span>
                    ))}
                  </p>
                ))}
            </fieldset>
          </section>
        </div>
      )}
      {!section && selected && (
        <div className="topic-actions px-3 pb-2">
          <span className="mr-auto text-muted-foreground">
            <T>Select threads to move</T>
          </span>
          <button disabled={!selected.length} onClick={() => begin("move", selected)}>
            <T>Move</T>
            {selected.length > 0 && ` (${selected.length})`}
          </button>
          <button
            disabled={busy}
            onClick={() => {
              edit(null);
              finish();
            }}
          >
            <T>Cancel selection</T>
          </button>
        </div>
      )}
      {!section && editor && (
        <section aria-label={gt`Organize threads`} className="topic-editor mx-3 mb-2 shrink-0">
          <div className="flex items-center justify-between gap-2">
            <strong className="truncate">
              {editor.ids.length > 1 ? gt`Move selected threads` : name(id ?? null)}
            </strong>
            <button
              disabled={busy}
              onClick={() => {
                edit(null);
                fail("");
              }}
            >
              {gt`Cancel`}
            </button>
          </div>
          {stale && (
            <p role="alert">
              <T>The project changed. Cancel and reopen to review the latest assignments.</T>
            </p>
          )}
          <fieldset disabled={busy || Boolean(stale) || !writable} className="grid gap-2">
            {editor.mode === "move" ? (
              <>
                <p>
                  <T>
                    The owner records this supervision assignment. Running work, native reports and
                    pending approvals stay with the original parent.
                  </T>
                </p>
                {selected && selected.length > editor.ids.length && (
                  <p>
                    <T>Review one supervisor at a time. Nested selections follow their parent.</T>
                  </p>
                )}
                {editor.ids.map((i) => {
                  const t = registry.get(i);
                  return (
                    <p key={i}>
                      {name(i)} · <T>Supervisor</T> {name(t ? supervisor(t) : null)} · {label}
                    </p>
                  );
                })}
                <label>
                  <T>Move to</T>
                  <select
                    value={editor.picked ? (editor.parent ?? "") : "-"}
                    onChange={(e) =>
                      edit({
                        ...editor,
                        picked: true,
                        parent: e.target.value ? ThreadId.make(e.target.value) : null,
                      })
                    }
                  >
                    <option disabled value="-">{gt`Choose destination`}</option>
                    <option value="">
                      <T>Project root</T>
                    </option>
                    {topics
                      .filter((t) => !editor.ids.includes(t.id))
                      .map((t) => (
                        <option key={t.id} value={t.id}>
                          {name(t.id)}
                        </option>
                      ))}
                  </select>
                </label>
                <p>
                  {!editor.picked
                    ? null
                    : destination
                      ? gt`Proposed supervisor` + " · " + destination.title + " · " + label
                      : gt`No available supervisor. Keep the current assignment or cancel.`}
                </p>
                <div className="topic-actions">
                  {(["keep", "transfer"] as const).map((choice) => (
                    <button
                      key={choice}
                      disabled={!editor.picked || (choice === "transfer" && !destination)}
                      onClick={() =>
                        void commit({
                          type: "move",
                          ids: editor.ids,
                          parent: editor.parent,
                          choice,
                        })
                      }
                    >
                      {choice === "keep"
                        ? gt`Keep current supervisor`
                        : gt`Transfer to destination supervisor`}
                    </button>
                  ))}
                </div>
              </>
            ) : editor.mode === "links" && id ? (
              <>
                {[...new Set([...editor.references, ...editor.dependsOn])]
                  .filter((i) => !topics.some((x) => x.id === i))
                  .map((i) => (
                    <button
                      key={i}
                      onClick={() =>
                        edit({
                          ...editor,
                          references: editor.references.filter((j) => i !== j),
                          dependsOn: editor.dependsOn.filter((j) => i !== j),
                        })
                      }
                    >
                      <T>Remove unavailable link</T> · {i}
                    </button>
                  ))}
                {topics
                  .filter((t) => t.id !== id)
                  .map((t) => (
                    <div className="flex flex-wrap gap-2" key={t.id}>
                      {name(t.id)}
                      {(["references", "dependsOn"] as const).map((k) => (
                        <label key={k}>
                          <input
                            type="checkbox"
                            checked={editor[k].includes(t.id)}
                            onChange={(e) =>
                              edit({
                                ...editor,
                                [k]: e.target.checked
                                  ? [...editor[k], t.id]
                                  : editor[k].filter((x) => x !== t.id),
                              })
                            }
                          />
                          {k === "references" ? gt`Reference` : gt`Depends on`}
                        </label>
                      ))}
                    </div>
                  ))}
                <button
                  onClick={() =>
                    void commit({
                      type: "links",
                      id,
                      references: editor.references,
                      dependsOn: editor.dependsOn,
                    })
                  }
                >
                  <T>Save links</T>
                </button>
              </>
            ) : (
              <>
                <div className="flex gap-2">
                  <select
                    aria-label={gt`Topic type`}
                    value={editor.kind ?? ""}
                    onChange={(e) =>
                      edit({
                        ...editor,
                        kind:
                          e.target.value === "persistent"
                            ? "persistent"
                            : e.target.value === "task"
                              ? "task"
                              : null,
                      })
                    }
                  >
                    {id && (
                      <option value="">
                        <T>Thread</T>
                      </option>
                    )}
                    <option value="task">
                      <T>Task topic</T>
                    </option>
                    <option value="persistent">
                      <T>Persistent topic</T>
                    </option>
                  </select>
                  <select
                    aria-label={gt`Importance`}
                    value={editor.priority}
                    onChange={(e) =>
                      edit({
                        ...editor,
                        priority: priorityOptions.find((x) => String(x) === e.target.value) ?? 3,
                      })
                    }
                  >
                    {priorityOptions.map((n) => (
                      <option key={n} value={n}>
                        {priorityNames[n]}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="topic-actions">
                  <button
                    onClick={() =>
                      id &&
                      void commit({
                        type: "define",
                        id,
                        kind: editor.kind,
                        priority: editor.priority,
                      })
                    }
                  >
                    <T>Save</T>
                  </button>
                  {id && (
                    <>
                      {rows.has(id) && (
                        <button onClick={() => void commit({ type: "clear", id })}>
                          <T>Clear assignment</T>
                        </button>
                      )}
                      <button onClick={() => begin("move", [id])}>
                        <T>Move</T>
                      </button>
                      <button onClick={() => begin("links", [id])}>
                        <T>Links</T>
                      </button>
                    </>
                  )}
                </div>
              </>
            )}
          </fieldset>
        </section>
      )}
      {!section && !flat.length && empty}
      {!section && (
        <LegendList
          className="min-h-0 flex-1 overflow-x-hidden px-1"
          estimatedItemSize={52}
          data={flat}
          extraData={{ selected, editor, rows, render }}
          keyExtractor={(r) => r.key}
          renderItem={({ item: { t, key, count, folded, depth } }) => {
            if (headers.has(key)) {
              const title = local(t) && t.id === coordinator ? gt`Orchestrator workers` : t.title;
              return (
                <button
                  type="button"
                  aria-expanded={!folded}
                  aria-label={(folded ? gt`Expand` : gt`Collapse`) + " " + title}
                  className="flex w-full items-center gap-2 rounded px-2 py-2 text-xs font-medium hover:bg-muted"
                  onClick={() =>
                    (filtered ? setFilteredFolds : collapse)(
                      folded ? folds.filter((i) => i !== key) : [...folds, key],
                    )
                  }
                >
                  <ChevronRightIcon className={folded ? "size-3.5" : "size-3.5 rotate-90"} />
                  <span className="truncate">{title}</span>
                  <span className="text-muted-foreground">{count}</span>
                  {needsPerson(t) ? (
                    <span className="ml-auto text-warning-foreground">
                      <T>Needs attention</T>
                    </span>
                  ) : familyBand(t) === 0 ? (
                    <span className="ml-auto text-muted-foreground">
                      <T>Working</T>
                    </span>
                  ) : null}
                </button>
              );
            }
            const r = local(t) ? rows.get(t.id) : undefined;
            const level = priority(t);
            const assigned = supervisor(t);
            const canEdit =
              writable &&
              local(t) &&
              !t.id.startsWith("independent:") &&
              !t.id.startsWith("project-coordinator:");
            const origin =
              local(t) &&
              t.lineage?.relationshipToParent === "subagent" &&
              t.lineage.parentThreadId !== assigned
                ? t.lineage.parentThreadId
                : null;
            const linked = r
              ? [...new Set([...r.references, ...r.dependsOn])].filter(
                  (i) =>
                    registry.has(i) &&
                    (!r.dependsOn.includes(i) || (blockers.get(t.id) ?? r.dependsOn).includes(i)),
                )
              : [];
            // The tree already shows the usual supervisor. Name one only when it differs.
            const other =
              r && assigned && assigned !== coordinator && assigned !== parent(t) ? assigned : null;
            const orphaned = r && (!assigned || !registry.has(assigned));
            return (
              <div
                style={{ marginInlineStart: Math.min(depth, 4) * 20 }}
                className={depth ? "project-topic-child" : ""}
              >
                {render(t, {
                  group:
                    count || r?.kind
                      ? {
                          count,
                          label: gt`${plural({ count }, { one: part`${{ count }} subthread`, other: part`${{ count }} subthreads` })}`,
                        }
                      : undefined,
                  leading: selected ? (
                    canEdit && (
                      <input
                        type="checkbox"
                        aria-label={gt`Select` + " " + t.title}
                        checked={selected.includes(t.id)}
                        onChange={(e) =>
                          select(
                            e.target.checked
                              ? [...selected, t.id]
                              : selected.filter((i) => i !== t.id),
                          )
                        }
                      />
                    )
                  ) : count > 0 ? (
                    <button
                      type="button"

                      className="flex size-6 items-center justify-center rounded text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      aria-label={(folded ? gt`Expand` : gt`Collapse`) + " " + t.title}
                      aria-expanded={!folded}
                      onClick={() =>
                        (filtered ? setFilteredFolds : collapse)(
                          folded ? folds.filter((i) => i !== key) : [...folds, key],
                        )
                      }
                    >
                      <ChevronRightIcon className={folded ? "size-3.5" : "size-3.5 rotate-90"} />
                    </button>
                  ) : null,
                  priority:
                    level != null && (r?.kind || t.lineage?.relationshipToParent === "subagent")
                      ? {
                          level,
                          name: priorityNames[level],
                          label: gt`Importance: ${{ name: priorityNames[level] }}`,
                        }
                      : undefined,
                  meta: [
                    remoteParents?.has(key)
                      ? gt`Remote worker`
                      : r?.kind === "persistent"
                        ? gt`Persistent topic`
                        : r?.kind
                          ? gt`Task topic`
                          : depth
                            ? gt`Subthread`
                            : t.lineage?.relationshipToParent === "subagent"
                              ? t.lineage.parentThreadId === coordinator
                                ? gt`Orchestrator worker`
                                : gt`Subagent of ${{ parentName: name(t.lineage.parentThreadId) }}`
                              : gt`Thread`,
                    r?.kind && starts.has(t.id)
                      ? gt`Started #${{ position: starts.get(t.id)! }}`
                      : r?.kind && steps.has(t.id) && !t.latestRun
                        ? gt`Planned wave ${{ wave: steps.get(t.id)! }}`
                        : "",
                    folded && (children.get(key) ?? []).some((c) => familyBand(c) === 0)
                      ? gt`Subthread working`
                      : "",
                    folded && !attention(t) && needsPerson(t) ? gt`Needs attention` : "",
                  ],
                  actions: canEdit && (
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label={gt`Edit` + " " + t.title}
                      onClick={() => begin("edit", [t.id])}
                    >
                      <PencilIcon />
                    </Button>
                  ),
                  links: (orphaned || origin || other || linked.length > 0) && (
                    <div className="topic-actions pb-1 pl-4">
                      {orphaned && (
                        <span className="px-2 text-warning-foreground">
                          <T>Supervisor unavailable. Reassign it with Move.</T>
                        </span>
                      )}
                      {r && origin && (
                        <button onClick={() => open(origin)}>
                          <T>Started by</T> {name(origin)}
                        </button>
                      )}
                      {other && registry.has(other) && (
                        <button onClick={() => open(other)}>
                          <T>Supervised by</T> {name(other)}
                        </button>
                      )}
                      {linked.map((i) => (
                        <button key={i} onClick={() => open(i)}>
                          {r?.dependsOn.includes(i) ? gt`Depends on` : gt`Related to`} {name(i)}
                        </button>
                      ))}
                    </div>
                  ),
                })}
              </div>
            );
          }}
        />
      )}
    </div>
  );
}
