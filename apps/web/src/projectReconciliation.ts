import { activeDecisions, type JournalRecord } from "@t3tools/contracts";
import type { ProjectOwnership, ProjectId } from "@t3tools/contracts";

// Only include authorized changes after the shared checkpoint. This preview never dispatches work.
export interface ProjectChange {
  readonly origin: string;
  readonly id: string;
  readonly kind: "branch" | "decision" | "task" | "external";
  readonly subject: string;
  readonly value: string;
}
export function branchChanges(state: ProjectOwnership, workspace: ProjectId): ProjectChange[] {
  return (state.reservations ?? [])
    .filter((r) => r.workspace === workspace)
    .map((r) => ({
      origin: JSON.stringify([state.registry, state.logicalId, workspace]),
      id: r.branch,
      kind: "branch",
      subject: r.branch,
      value: r.branch,
    }));
}
export function previewReconciliation(changes: readonly ProjectChange[]) {
  const seen = new Map<string, ProjectChange>();
  const identities = new Set<string>();
  const subjects = new Map<string, ProjectChange>();
  const conflicts = new Set<string>();
  const ordered = changes
    .map((e) => [JSON.stringify([e.origin, e.id, e.kind, e.subject, e.value]), e] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  for (const [key, event] of ordered) {
    const identity = JSON.stringify([event.origin, event.id]);
    const subject = JSON.stringify([event.kind, event.subject]);
    const previous = subjects.get(subject);
    const prior = identities.has(identity);
    if (seen.has(key)) continue;
    if (prior) conflicts.add(identity);
    if (
      event.kind === "external" ||
      (previous && (event.kind !== "decision" || previous.value !== event.value))
    )
      conflicts.add(subject);
    seen.set(key, event);
    identities.add(identity);
    subjects.set(subject, event);
  }
  return { changes: [...seen.values()], conflicts: [...conflicts] };
}

export function compareProjects(local: ProjectOwnership, peer: ProjectOwnership) {
  const here = activeDecisions(local.decisionLog);
  const away = activeDecisions(peer.decisionLog);
  function ancestry(state: ProjectOwnership) {
    const records = new Map(state.decisionLog?.map((d) => [d.id, d]));
    return (id: string | null) => {
      const seen = new Set<string>(),
        values = new Set<string>();
      while (id && !seen.has(id)) {
        seen.add(id);
        const d = records.get(id);
        if (!d) break;
        values.add(d.statement);
        id = d.supersedes;
      }
      return values;
    };
  }
  const localChain = ancestry(local),
    remoteChain = ancestry(peer);
  const oldHere = new Set(here.flatMap((d) => [...localChain(d.supersedes)]));
  const decisions = away.map(
    (d) =>
      ({
        decision: d,
        kind:
          oldHere.has(d.statement) && !here.some((h) => h.statement === d.statement)
            ? "local-old"
            : here.some(
                  (h) => remoteChain(d.supersedes).has(h.statement) && d.statement !== h.statement,
                )
              ? "peer-old"
              : [...remoteChain(d.supersedes)].some((s) => oldHere.has(s)) &&
                  !here.some((h) => h.statement === d.statement)
                ? "replacement"
                : here.some((h) => h.statement === d.statement && h.rationale === d.rationale)
                  ? "duplicate"
                  : here.some((h) => h.statement === d.statement)
                    ? "rationale"
                    : "review",
      }) as const,
  );
  const objective = (s: ProjectOwnership) => s.knowledge?.at(-1)?.direction.trim() || null;
  const left = objective(local),
    right = objective(peer);
  const ownership = local.registry !== peer.registry;
  const bothReady = !!(local.coordinator?.ready && peer.coordinator?.ready);
  return {
    decisions,
    left,
    right,
    ownership,
    bothReady,
    direction: !left || !right ? "unknown" : left === right ? "same" : "review",
  } as const;
}

export function combineActivity(
  pages: readonly { owner: ProjectOwnership; rows: readonly JournalRecord[] }[],
) {
  const records = new Map<string, { origin: string; entry: JournalRecord }>();
  const conflicts = new Set<string>();
  for (const { owner, rows } of pages)
    for (const entry of rows) {
      const origin = JSON.stringify([owner.registry, owner.logicalId]);
      const id = JSON.stringify([origin, entry.path ? "question" : "activity", entry.sequence]);
      const previous = records.get(id);
      if (previous && JSON.stringify(previous.entry) !== JSON.stringify(entry)) conflicts.add(id);
      else records.set(id, { origin, entry });
    }
  return {
    events: [...records.values()].sort(
      (a, b) =>
        b.entry.at.localeCompare(a.entry.at) ||
        a.origin.localeCompare(b.origin) ||
        b.entry.sequence - a.entry.sequence,
    ),
    conflicts: [...conflicts],
  };
}

export function independentBriefs(from: ProjectOwnership, to: ProjectOwnership) {
  if (from.registry === to.registry || from.pending || to.pending || !from.coordinator?.ready)
    return [];
  const destinations = (to.reservations ?? []).filter(
    (r) => r.start && r.threadId === "independent:" + r.branch && to.members.includes(r.workspace),
  );
  if (!destinations.length) return [];
  return (from.plans ?? [])
    .filter(
      (p) => p.status === "approved" && p.approval && p.coordinator === from.coordinator?.threadId,
    )
    .map((p) => ({
      id: p.id,
      title: p.title,
      targets: destinations.map((r) => ({
        branch: r.branch,
        brief: JSON.stringify(
          {
            purpose:
              "Review only. Confirm availability, prerequisites and local approval before acting. No ownership transfer or execution permission.",
            origin: from.registry,
            project: from.logicalId,
            revision: from.revision,
            plan: p.id,
            title: p.title,
            objective: p.objective,
            priority: p.priority,
            prerequisites: (p.dependsOn ?? []).map((id) => {
              const plan = from.plans?.find((r) => r.id === id);
              return { id, title: plan?.title, status: plan?.status ?? "unknown" };
            }),
            destinationRevision: to.revision,
            destinationProject: to.logicalId,
            destination: to.registry,
            workspace: r.workspace,
            thread: r.threadId,
            branch: r.branch,
            base: r.start?.baseCommit,
          },
          null,
          2,
        ),
      })),
    }));
}

// Match only explicit evidence. A reservation is not a Git tip or an execution receipt.
export function assignmentReview(local: ProjectOwnership, peer: ProjectOwnership) {
  const findings: {
    kind: "duplicate" | "conflict" | "branch" | "base" | "started" | "reserved";
    left: string;
    right: string;
  }[] = [];
  const normalized = (value: string) => value.trim().replace(/\s+/gu, " ").toLowerCase();
  const plans = (s: ProjectOwnership) =>
    (s.plans ?? []).map((p) => ({
      p,
      title: normalized(p.title),
      objective: normalized(p.objective),
    }));
  const remote = plans(peer);
  const display = (p: NonNullable<ProjectOwnership["plans"]>[number]) =>
    p.title + " · " + p.status + " · " + p.id;
  for (const a of plans(local))
    for (const b of remote) {
      if (a.title !== b.title && a.objective !== b.objective && a.p.id !== b.p.id) continue;
      const pair = { left: display(a.p), right: display(b.p) };
      const started = [a.p, b.p].some(
        (p) => p.submission || p.status === "submitted" || p.assignment?.attempted,
      );
      if (!started && (a.p.assignment || b.p.assignment))
        findings.push({ kind: "reserved", ...pair });
      if (started) findings.push({ kind: "started", ...pair });
      if (a.objective !== b.objective) findings.push({ kind: "conflict", ...pair });
      else if (!started) findings.push({ kind: "duplicate", ...pair });
    }
  const left = new Set(local.reservations?.map((r) => r.branch));
  for (const r of peer.reservations ?? [])
    if (left.has(r.branch)) findings.push({ kind: "branch", left: r.branch, right: r.branch });
  const latest = (s: ProjectOwnership) =>
    s.reservations?.findLast((r) => r.workspace === s.owner && r.start);
  const a = latest(local),
    b = latest(peer);
  if (a?.start && b?.start && a.start.baseCommit !== b.start.baseCommit)
    findings.push({
      kind: "base",
      left: [a.workspace, a.branch, a.start.baseCommit].join(" · "),
      right: [b.workspace, b.branch, b.start.baseCommit].join(" · "),
    });
  const order = { reserved: 1, started: 0, branch: 1, conflict: 2, base: 3, duplicate: 4 };
  findings.sort(
    (x, y) =>
      order[x.kind] - order[y.kind] ||
      x.left.localeCompare(y.left) ||
      x.right.localeCompare(y.right),
  );
  return { items: findings.slice(0, 20), more: Math.max(0, findings.length - 20) };
}
