import type { TopicRow } from "@t3tools/contracts";
type Level = TopicRow["priority"];
type Work = { id: string; status: string | null; childBlocked: boolean; issues: readonly string[] };
type Worker = { id: string; child: string | null; status: string; importance: Level | null };

// Ratings belong to unfinished work. A running family takes precedence over queued work
// and the planned rating. The underlying plan and dispatch order never change.
export function workImportance(
  topics: readonly TopicRow[],
  work: readonly Work[],
  workers: readonly Worker[],
) {
  const assigned = new Map<string, Level>(topics.map((t) => [t.id, t.priority]));
  const children = new Map<string, Set<string>>();
  const active = new Map<string, boolean>();
  const records = new Map(work.map((w) => [w.id, w]));
  function link(parent: string, child: string) {
    const set = children.get(parent) ?? new Set<string>();
    set.add(child);
    children.set(parent, set);
  }
  for (const t of topics) if (t.parent) link(t.parent, t.id);
  for (const [index, w] of workers.entries()) {
    if (!["running", "pending", "waiting"].includes(w.status)) continue;
    const id = w.child ?? "\u0000worker" + index;
    link(w.id, id);
    active.set(id, w.status === "running");
    if (w.importance) assigned.set(id, w.importance);
  }
  const levels = new Map<string, Level | null>();
  const path = new Set<string>();
  function visit(id: string, inherited: Level): { running: boolean; level: Level | null } {
    const own = assigned.get(id) ?? inherited;
    if (path.has(id)) return { running: false, level: null };
    path.add(id);
    const row = records.get(id);
    let running: Level | null = null,
      remaining: Level | null = null;
    for (const child of children.get(id) ?? []) {
      const c = visit(child, own);
      if (c.level === null) continue;
      if (c.running && (running === null || c.level < running)) running = c.level;
      if (remaining === null || c.level < remaining) remaining = c.level;
    }
    path.delete(id);
    const busy =
      active.get(id) === true ||
      row?.status === "running" ||
      row?.issues.includes("In progress") === true;
    const finished =
      !active.has(id) && row?.status === "completed" && !row.childBlocked && !row.issues.length;
    const level = running ?? (busy ? own : (remaining ?? (finished ? null : own)));
    levels.set(id, level);
    return { running: busy || running !== null, level };
  }
  for (const t of topics) if (!t.parent) visit(t.id, t.priority);
  for (const t of topics) if (!levels.has(t.id)) visit(t.id, t.priority);
  // Completed delegations remain visible in history but contribute no rating.
  for (const w of workers) {
    if (!w.child || w.status !== "completed" || levels.has(w.child)) continue;
    const row = records.get(w.child);
    if (row?.status === "completed" && !row.childBlocked && !row.issues.length)
      levels.set(w.child, null);
  }
  return levels;
}
