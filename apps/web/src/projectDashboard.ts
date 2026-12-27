import {
  threadFollowsConnection,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";

export function dashboardThreads<
  T extends {
    environmentId: string;
    projectId: string;
    archivedAt: string | null;
    updatedAt: string;
  },
>(threads: readonly T[], member: { environmentId: string; id: string }) {
  return threads
    .filter(
      (t) =>
        t.environmentId === member.environmentId &&
        t.projectId === member.id &&
        t.archivedAt === null,
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function dashboardHost(
  label: string | null,
  hostname: string | undefined,
  id: string,
  duplicate: boolean,
) {
  const name = [...new Set([label, hostname].filter(Boolean))].join(" · ");
  return name ? (duplicate ? `${name} · ${id.slice(-8)}` : name) : id;
}

export function dashboardActivity(t: EnvironmentThreadShell) {
  if (t.handoff?.state === "departed") return "moved";
  if (t.hasPendingApprovals) return "approval";
  if (
    t.hasPendingUserInput ||
    t.hasActionableProposedPlan ||
    t.blockedOnThreadWait ||
    t.runtime?.status === "waiting"
  )
    return "waiting";
  if (t.runtime?.status === "queued") return "queued";
  if (threadFollowsConnection(t) || t.remoteWorking) return "working";
  if (t.runtime?.status === "completed") return "completed";
  if (t.runtime?.status === "failed" || t.handoff?.state === "failed") return "failed";
  return "idle";
}

// Sort families as units. A working child keeps its parent at the top even when folded.
export function familyActivityRank<T>(
  children: (row: T) => readonly T[],
  band: (row: T) => number,
) {
  const cache = new Map<T, number>();
  function rank(row: T): number {
    const known = cache.get(row);
    if (known !== undefined) return known;
    let best = band(row);
    cache.set(row, best);
    for (const child of children(row)) best = Math.min(best, rank(child));
    cache.set(row, best);
    return best;
  }
  return rank;
}

export function dashboardBand(activity: ReturnType<typeof dashboardActivity>, settled: boolean) {
  if (activity === "working") return 0;
  if (settled) return 3;
  if (activity === "queued" || activity === "waiting" || activity === "approval") return 1;
  return 2;
}

// A wave describes dependencies, never a promise about available workers.
// Use the full host graph so filtering, folding and retries cannot renumber starts.
export function topicExecution(
  topics: readonly {
    id: string;
    dependsOn: readonly string[];
    firstStartedAt?: string | null | undefined;
  }[],
) {
  const steps = new Map<string, number>();
  const next = new Map<string, string[]>();
  const left = new Map<string, number>();
  const queue: string[] = [];
  for (const t of topics) {
    left.set(t.id, t.dependsOn.length);
    if (!t.dependsOn.length) queue.push(t.id);
    for (const id of t.dependsOn) {
      const list = next.get(id) ?? [];
      list.push(t.id);
      next.set(id, list);
    }
  }
  for (const id of queue) {
    const wave = steps.get(id) ?? 1;
    steps.set(id, wave);
    for (const child of next.get(id) ?? []) {
      steps.set(child, Math.max(steps.get(child) ?? 0, wave + 1));
      const count = left.get(child)! - 1;
      left.set(child, count);
      if (!count) queue.push(child);
    }
  }
  for (const [id, count] of left) if (count) steps.delete(id);
  const starts = new Map<string, number>();
  const times = [
    ...new Set(
      topics
        .flatMap((t) => (t.firstStartedAt ? [Date.parse(t.firstStartedAt)] : []))
        .filter(Number.isFinite),
    ),
  ].sort((a, b) => a - b);
  const positions = new Map(times.map((time, i) => [time, i + 1]));
  for (const t of topics) {
    const position = t.firstStartedAt && positions.get(Date.parse(t.firstStartedAt));
    if (position) starts.set(t.id, position);
  }
  return { steps, starts };
}

export const clampSplit = (width: number) => Math.max(30, Math.min(70, Math.round(width)));

export function dashboardEnabledForClient(
  settings: { readonly projectDashboardEnabled?: boolean },
  development = import.meta.env.DEV,
) {
  return settings.projectDashboardEnabled ?? development;
}

export function supportsDashboard(
  member: { readonly isScratch?: boolean; readonly archivedAt?: string | null | undefined },
  capability: boolean | undefined,
) {
  return capability === true && !member.isScratch && member.archivedAt == null;
}

export function workspaceKey(environmentId: string, projectId: string) {
  return JSON.stringify([environmentId, projectId]);
}

/** Only a confirmed successor replaces a departed thread. Equal titles and equal local IDs are not mirrors. */
// Include only the exact child named by the owner's receipt, never the
// remainder of a peer checkout with a similar title or repository.
export function includeRemoteWorkers<
  T extends { environmentId: string; id: string; archivedAt: unknown },
>(
  local: readonly T[],
  shells: readonly T[],
  parents: ReadonlyMap<string, string>,
  readable: ReadonlySet<string>,
) {
  const seen = new Set(local.map((t) => workspaceKey(t.environmentId, t.id)));
  const result = [...local];
  for (const t of shells) {
    const key = workspaceKey(t.environmentId, t.id);
    if (
      !parents.has(key) ||
      seen.has(key) ||
      !readable.has(t.environmentId) ||
      t.archivedAt !== null
    )
      continue;
    seen.add(key);
    result.push(t);
  }
  return result;
}

export function projectThreads(
  threads: readonly EnvironmentThreadShell[],
  members: ReadonlySet<string>,
) {
  const unique = new Map<string, EnvironmentThreadShell>();
  for (const thread of threads) {
    if (
      thread.archivedAt !== null ||
      !members.has(workspaceKey(thread.environmentId, thread.projectId))
    )
      continue;
    const key = workspaceKey(thread.environmentId, thread.id);
    const prev = unique.get(key);
    if (!prev || prev.updatedAt < thread.updatedAt) unique.set(key, thread);
  }
  return [...unique.values()]
    .filter(
      (t) =>
        t.handoff?.state !== "departed" ||
        !unique.has(workspaceKey(t.handoff.environmentId, t.handoff.threadId)),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function needsAttention(t: EnvironmentThreadShell) {
  return (
    t.hasPendingApprovals ||
    t.hasPendingUserInput ||
    t.hasActionableProposedPlan ||
    t.blockedOnThreadWait ||
    t.runtime?.status === "failed" ||
    t.handoff?.state === "failed"
  );
}

/** Only the home record can add members. Local project grouping never widens a dashboard. */
export function resolveDashboardView<
  T extends { member: { environmentId: string; id: string }; supported: boolean; host: string },
>(
  options: readonly T[],
  membership: ReadonlySet<string>,
  device: string,
  mayRead: (option: T) => boolean,
  isOnline: (option: T) => boolean,
) {
  const participants = options.filter(
    (o) =>
      o.supported &&
      membership.has(workspaceKey(o.member.environmentId, o.member.id)) &&
      mayRead(o),
  );
  const devices = new Map(participants.map((o) => [o.member.environmentId, o.host]));
  const partial = participants.length < membership.size || participants.some((o) => !isOnline(o));
  const included = participants.filter((o) => !device || device === o.member.environmentId);
  return { devices, partial, included, participants };
}

/** Pin only the registered primary on this host. Filter the remaining rows separately. */
export function splitDashboardThreads<T extends { environmentId: string; id: string }>(
  authorized: readonly T[],
  environmentId: string,
  primaryId: string | undefined,
) {
  const pinned =
    primaryId === undefined
      ? undefined
      : authorized.find((t) => t.environmentId === environmentId && t.id === primaryId);
  return { pinned, others: pinned ? authorized.filter((t) => t !== pinned) : authorized };
}

export type PanelHistory = { keys: readonly string[]; index: number };
export const emptyPanelHistory: PanelHistory = { keys: [], index: -1 };

export function selectPanelThread(history: PanelHistory, key: string): PanelHistory {
  if (history.keys[history.index] === key) return emptyPanelHistory;
  const keys = [...history.keys.slice(0, history.index + 1), key];
  return { keys, index: keys.length - 1 };
}

// History is scoped to one dashboard. Never use cached thread contents after access changes.
export function panelNeighbor(
  history: PanelHistory,
  direction: -1 | 1,
  readable: ReadonlyMap<string, unknown>,
) {
  for (let i = history.index + direction; i >= 0 && i < history.keys.length; i += direction) {
    if (readable.has(history.keys[i]!)) return i;
  }
  return -1;
}

export function panelWidth(value: number) {
  return Math.max(360, Math.min(960, Math.round(value)));
}

export type DashboardOrder = "recent" | "oldest" | "title";
export function orderDashboardRows<T extends { title: string; updatedAt: string }>(
  rows: T[],
  order: DashboardOrder,
) {
  // projectThreads already puts the most recent thread first.
  if (order === "recent") return rows;
  return order === "oldest"
    ? rows.toReversed()
    : rows.toSorted((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
}

export function dashboardPreferenceKey(environmentId: string, projectId: string) {
  return "t3:dashboard:view:" + workspaceKey(environmentId, projectId);
}
