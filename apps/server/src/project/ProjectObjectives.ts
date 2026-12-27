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
// Only an explicitly approved milestone edge survives later polish. Reopening
// the objective revokes that release. Ordinary edges still require current proof.
export function releasedEdges(state: ProjectOwnership, id: string) {
  const plan = state.plans?.find((p) => p.id === id);
  return new Set(
    (plan?.approval ? plan.milestones : undefined)?.filter(
      (dep) => state.objectives?.findLast((o) => o.id === dep)?.accepted,
    ),
  );
}
// Resolve prerequisites first. Cycles and missing vertices never become ready.
export function evaluateObjectives(state: ProjectOwnership, signals: readonly Evidence[]) {
  const topics = (state.topics?.rows.filter((t) => t.kind) ?? []).map((t) => {
    const released = releasedEdges(state, t.id);
    return { ...t, required: t.dependsOn.filter((id) => !released.has(id)) };
  });
  const exceptions = new Map(state.failureReviews?.map((r) => [r.id, r.revision]));
  const latest = new Map(state.objectives?.map((a) => [a.id, a]));
  const rows = new Map(signals.map((s) => [s.id, s]));
  const accepted = new Set<string>();
  const ready = new Set<string>();
  const candidates = new Set<string>();
  const waiting = new Map<string, number>();
  const downstream = new Map<string, string[]>();
  for (const t of topics) {
    waiting.set(t.id, t.required.length);
    for (const dep of t.required) downstream.set(dep, [...(downstream.get(dep) ?? []), t.id]);
  }
  const byId = new Map<string, (typeof topics)[number]>(topics.map((t) => [t.id, t]));
  const queue = topics.filter((t) => !t.required.length);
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
      topic.dependsOn.some((d) => !a.dependencies.includes(d)) ||
      topic.required.some(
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
    blockers: t.required.filter((d) => !accepted.has(d)),
  }));
}
