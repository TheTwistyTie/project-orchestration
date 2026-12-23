import {
  PROJECT_COORDINATOR_PREFIX,
  type ThreadId,
  type TopicEdit,
  type SupervisionHandoff,
  type TopicRow,
  type TopicBoard,
} from "@t3tools/contracts";

export type TopicCandidate = { id: ThreadId; parent: ThreadId | null; eligible: boolean };
type Result = { error: string } | { board: TopicBoard };

// A display parent and a supervisor are independent. Neither changes the
// provider's native lineage, permissions, checkout or historical requests.
export function editTopics(
  current: TopicBoard | undefined,
  edit: TopicEdit,
  candidates: readonly TopicCandidate[],
  coordinator: ThreadId | null,
  entry: { at: string; requestId: string; revision: number; actor?: string; device?: string },
): Result {
  const live = new Map(candidates.map((t) => [t.id, t]));
  const before = current?.rows ?? [];
  const original = new Map(before.map((t) => [t.id, t]));
  const rows = new Map(original);
  const available = (id: ThreadId) =>
    live.has(id) &&
    id !== coordinator &&
    !id.startsWith(PROJECT_COORDINATOR_PREFIX) &&
    !id.startsWith("independent:t3/orchestration-");
  const read = (id: ThreadId): TopicRow =>
    rows.get(id) ?? {
      id,
      parent: live.get(id)?.parent ?? null,
      supervisor: live.get(id)?.parent ?? coordinator,
      priority: 3,
      kind: null,
      references: [],
      dependsOn: [],
    };
  const topic = (id: ThreadId) => available(id) && Boolean(rows.get(id)?.kind);
  const ids = edit.type === "move" ? edit.ids : edit.type === "undo" ? [] : [edit.id];
  if (
    edit.type !== "undo" &&
    edit.type !== "clear" &&
    (!ids.length || new Set(ids).size !== ids.length || !ids.every(available))
  )
    return { error: "Select active threads on this device." };
  if (edit.type === "undo") {
    if (!current?.undo) return { error: "No change to undo." };
    const old = new Map(current.undo.map((r) => [r.id, r]));
    for (const id of new Set([...rows.keys(), ...old.keys()])) {
      const prior = old.get(id);
      if (JSON.stringify(rows.get(id)) === JSON.stringify(prior)) continue;
      if (
        !available(id) ||
        (prior?.parent &&
          prior.parent !== rows.get(id)?.parent &&
          prior.parent !== coordinator &&
          !available(prior.parent)) ||
        (prior?.supervisor &&
          prior.supervisor !== rows.get(id)?.supervisor &&
          !live.get(prior.supervisor)?.eligible)
      )
        return { error: "A previous thread or supervisor is no longer available." };
    }
    rows.clear();
    for (const row of current.undo) rows.set(row.id, row);
  } else if (edit.type === "clear") {
    if (!rows.has(edit.id)) return { error: "Assignment unavailable." };
    if (
      before.some(
        (r) =>
          r.id !== edit.id &&
          available(r.id) &&
          (r.parent === edit.id ||
            r.supervisor === edit.id ||
            r.references.includes(edit.id) ||
            r.dependsOn.includes(edit.id)),
      )
    )
      return { error: "Move or unlink active members before clearing this assignment." };
    rows.delete(edit.id);
  } else if (edit.type === "define") {
    if (
      !edit.kind &&
      before.some(
        (r) =>
          available(r.id) &&
          (r.parent === edit.id || r.references.includes(edit.id) || r.dependsOn.includes(edit.id)),
      )
    )
      return { error: "Move or unlink the topic’s members first." };
    rows.set(edit.id, { ...read(edit.id), kind: edit.kind, priority: edit.priority });
  } else if (edit.type === "move") {
    if (edit.parent && !topic(edit.parent)) return { error: "Destination topic unavailable." };
    const supervisor = edit.parent ?? coordinator;
    if (edit.choice === "transfer" && (!supervisor || !live.get(supervisor)?.eligible))
      return { error: "The destination cannot supervise. Keep the current supervisor or cancel." };
    const selected = new Set(ids);
    const supervisors = new Set(
      ids.map((id) => read(id).supervisor ?? live.get(id)?.parent ?? coordinator),
    );
    if (supervisors.size > 1) return { error: "Review each supervisor separately." };
    for (const id of ids) {
      let ancestor = read(id).parent;
      const seen = new Set<ThreadId>();
      while (ancestor && !seen.has(ancestor)) {
        if (selected.has(ancestor))
          return { error: "Move the parent without selecting descendants." };
        seen.add(ancestor);
        ancestor = read(ancestor).parent;
      }
    }
    for (const id of ids) {
      const row = read(id);
      rows.set(id, {
        ...row,
        parent: edit.parent,
        supervisor: edit.choice === "keep" ? row.supervisor : supervisor,
        references: row.references.filter((r) => r !== edit.parent),
      });
    }
  } else {
    const row = read(edit.id);
    if (
      (["references", "dependsOn"] as const).some((k) => {
        const links = edit[k];
        return (
          links.length > 512 ||
          new Set(links).size !== links.length ||
          links.some((id) => (!topic(id) && !row[k].includes(id)) || id === edit.id)
        );
      }) ||
      (row.parent && edit.references.includes(row.parent))
    )
      return { error: "Choose distinct, available topics." };
    rows.set(edit.id, { ...row, references: edit.references, dependsOn: edit.dependsOn });
  }
  if (hasTopicCycle(rows, read, coordinator))
    return { error: "This would create a circular group, supervisor or dependency." };
  // The owner acknowledges a change to the route for future project messages.
  // Never retarget a native completion, pending approval or previously addressed message.
  const handoffs: SupervisionHandoff[] = [];
  for (const id of new Set([...original.keys(), ...rows.keys()])) {
    const old = original.get(id),
      updated = rows.get(id);
    if (old === updated || !live.has(id)) continue;
    const origin = live.get(id)?.parent ?? null;
    const previous = old?.supervisor ?? origin ?? coordinator;
    const next = updated?.supervisor ?? origin ?? coordinator;
    if (previous === next) continue;
    handoffs.push({
      threadId: id,
      origin,
      previous,
      next,
      previousGroup: old ? old.parent : origin,
      nextGroup: updated ? updated.parent : origin,
    });
  }
  return {
    board: {
      version: 1,
      rows: [...rows.values()],
      undo: edit.type === "undo" ? null : before,
      journal: [...(current?.journal ?? []), { ...entry, edit, handoffs }].slice(-100),
    },
  };
}

export function hasTopicCycle(
  rows: ReadonlyMap<ThreadId, TopicRow>,
  read: (id: ThreadId) => TopicRow | undefined,
  coordinator: ThreadId | null,
) {
  for (const key of ["parent", "supervisor", "dependsOn"] as const) {
    const visited = new Set<ThreadId>(),
      active = new Set<ThreadId>();
    function cycle(id: ThreadId): boolean {
      if (active.has(id)) return true;
      if (visited.has(id) || id === coordinator) return false;
      active.add(id);
      const next = read(id)?.[key];
      if (typeof next === "string" ? cycle(next) : next?.some(cycle)) return true;
      active.delete(id);
      visited.add(id);
      return false;
    }
    if ([...rows.keys()].some(cycle)) return true;
  }
  return false;
}

// An inaccessible explicit supervisor must never fall back to
// another recipient. Callers supply only the authenticated owner's live members.
export function projectRecipient(
  board: TopicBoard | undefined,
  candidates: readonly TopicCandidate[],
  coordinator: ThreadId | null,
  sender: ThreadId,
) {
  const live = new Map(candidates.map((t) => [t.id, t]));
  const source = live.get(sender);
  if (
    !source ||
    sender === coordinator ||
    sender.startsWith(PROJECT_COORDINATOR_PREFIX) ||
    sender.startsWith("independent:t3/orchestration-")
  )
    return null;
  const row = board?.rows.find((r) => r.id === sender);
  const target = row?.supervisor ?? source.parent ?? coordinator;
  if (!target || target === sender || !live.get(target)?.eligible) return null;
  return target;
}
