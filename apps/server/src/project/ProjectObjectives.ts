import type { ProjectOwnership } from "@t3tools/contracts";
type Evidence = {
  id: string;
  status: string | null;
  run: string | null;
  issues: readonly string[];
  childBlocked?: boolean;
  reviewRevision?: number;
  archived: boolean;
};
// Resolve prerequisites first. Cycles and missing vertices never become ready.
export function evaluateObjectives(state: ProjectOwnership, signals: readonly Evidence[]) {
  const topics = state.topics?.rows.filter((t) => t.kind) ?? [];
  const exceptions = new Map(state.failureReviews?.map((r) => [r.id, r.revision]));
  const latest = new Map(state.objectives?.map((a) => [a.id, a]));
  const rows = new Map(signals.map((s) => [s.id, s]));
  const accepted = new Set<string>();
  const ready = new Set<string>();
  const candidates = new Set<string>();
  const waiting = new Map<string, number>();
  const downstream = new Map<string, string[]>();
  for (const t of topics) {
    waiting.set(t.id, t.dependsOn.length);
    for (const dep of t.dependsOn) downstream.set(dep, [...(downstream.get(dep) ?? []), t.id]);
  }
  const byId = new Map<string, (typeof topics)[number]>(topics.map((t) => [t.id, t]));
  const queue = topics.filter((t) => !t.dependsOn.length);
  for (const topic of queue) {
    const t = rows.get(topic.id);
    if (!t || t.childBlocked || t.issues.length) continue;
    const a = latest.get(topic.id);
    if (!t.archived && !t.status) ready.add(topic.id);
    if (t.status !== "completed" || !t.run) continue;
    if (!t.archived) candidates.add(topic.id);
    if (
      !a?.accepted ||
      Math.max(t.reviewRevision ?? 0, exceptions.get(topic.id) ?? 0) > a.revision ||
      a.run !== t.run ||
      a.dependencies.length !== topic.dependsOn.length ||
      topic.dependsOn.some(
        (d) => !a.dependencies.includes(d) || (latest.get(d)?.revision ?? Infinity) >= a.revision,
      )
    )
      continue;
    accepted.add(topic.id);
    for (const id of downstream.get(topic.id) ?? []) {
      const left = (waiting.get(id) ?? 0) - 1;
      waiting.set(id, left);
      const next = byId.get(id);
      if (next && left === 0) queue.push(next);
    }
  }
  return topics.map((t) => ({
    id: t.id,
    accepted: accepted.has(t.id),
    ready: ready.has(t.id) && !accepted.has(t.id),
    canAccept: candidates.has(t.id) && !accepted.has(t.id),
    blockers: t.dependsOn.filter((d) => !accepted.has(d)),
  }));
}
