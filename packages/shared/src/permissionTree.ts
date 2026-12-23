import {
  isRuntimeModeAbove,
  type RuntimeMode,
  type ThreadId,
  type ProjectPermissionRows,
} from "@t3tools/contracts";

// Only native subagent ancestry conveys inherited authority. A board assignment
// or a secondary reference must never add a target to a permission change.
export function permissionTree(rows: ProjectPermissionRows, root: ThreadId) {
  const children = new Map<ThreadId, ThreadId[]>();
  const registry = new Map(rows.map((r) => [r.id, r]));
  for (const row of rows) {
    if (!row.parent) continue;
    const list = children.get(row.parent) ?? [];
    list.push(row.id);
    children.set(row.parent, list);
  }
  const targets = [];
  const seen = new Set<ThreadId>();
  const queue = [root];
  for (const id of queue) {
    const row = registry.get(id);
    if (!row || seen.has(id)) continue;
    seen.add(id);
    targets.push(row);
    queue.push(...(children.get(id) ?? []));
  }
  return targets;
}
export function restrictionPlan(
  rows: ProjectPermissionRows,
  root: ThreadId,
  selected: ReadonlySet<ThreadId>,
  ceiling: RuntimeMode,
  pause: boolean,
) {
  return permissionTree(rows, root)
    .filter((r) => selected.has(r.id) && !r.managed)
    .flatMap((r) => {
      const reduce = !r.restricted && isRuntimeModeAbove(r.mode, ceiling);
      const hold = pause && !r.held;
      return reduce || hold ? [{ row: r, reduce, hold }] : [];
    });
}
