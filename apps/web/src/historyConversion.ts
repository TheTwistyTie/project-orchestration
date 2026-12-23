import { ThreadId, type TopicRow } from "@t3tools/contracts";
import { hasTopicCycle } from "@t3tools/shared/projectTopics";
import * as Schema from "effect/Schema";
const rules = [
  [
    "Interface",
    /\b(ui|ux|dashboard|menu|interface|panel|toolbar|sidebar|layout|button|window|hud)\b/i,
  ],
  [
    "Infrastructure",
    /\b(build|compilation|git|merge|repository|package|platform|pipeline|migration|mac|windows)\b/i,
  ],
  ["Testing", /\b(test(s|ing)?|verify|validation|review|regression|qa)\b/i],
  ["World", /\b(colony|planet(s|ary)?|terrain|map|world|orbit|galaxy|solar)\b/i],
  [
    "Gameplay",
    /\b(player|gameplay|building|city|combat|economy|resource(s)?|population|simulation|construction)\b/i,
  ],
  ["Assets", /\b(sprite|asset(s)?|model(s)?|prefab|texture|animation|shader|material(s)?)\b/i],
] as const;
export function promptMatches(words: ReadonlySet<string>) {
  const text = [...words].join(" ");
  return rules.filter(([, pattern]) => pattern.test(text)).map(([group]) => group);
}
export const groups = ["Unassigned", ...rules.map(([name]) => name)] as const;
export const decisions = ["Unreviewed", "Current", "Superseded", "No decision"] as const;
export const kinds = ["Thread", "Task", "Persistent"] as const;
export const overridesSchema = Schema.Record(
  Schema.String,
  Schema.Struct({
    locked: Schema.optionalKey(Schema.Boolean),
    bulk: Schema.optionalKey(Schema.Boolean),
    priority: Schema.optionalKey(Schema.Literals([2, 3, 4, 5])),
    parent: Schema.optionalKey(Schema.Number),
    manager: Schema.optionalKey(Schema.Number),
    group: Schema.Literals(groups),
    kind: Schema.Literals(kinds),
    decision: Schema.Literals(decisions),
    supervisor: Schema.NullOr(Schema.Literals(groups)),
  }),
);
export type Overrides = typeof overridesSchema.Type;
export function convertHistory(
  threads: readonly { title: string; updated: string }[],
  overrides: Overrides,
  evidence?: ReadonlyMap<number, ReturnType<typeof promptMatches>>,
) {
  const counts = new Map<string, number>();
  const titles = threads.map((t) => t.title.trim().toLowerCase());
  for (const title of titles) counts.set(title, (counts.get(title) ?? 0) + 1);
  return threads.map((thread, index) => {
    const candidates = rules
      .filter(([, pattern]) => pattern.test(thread.title))
      .map(([name]) => name);
    const hints = evidence?.get(index) ?? [];
    const matching = hints.filter((name) => candidates.includes(name));
    const suggestion =
      candidates.length === 1
        ? candidates
        : matching.length
          ? matching
          : candidates.length
            ? candidates
            : hints;
    const repeated = (counts.get(titles[index] ?? "") ?? 0) > 1;
    const group: (typeof groups)[number] =
      suggestion.length === 1 ? (suggestion[0] ?? "Unassigned") : "Unassigned";
    const manual = overrides[String(index)];
    return {
      index,
      repeated,
      candidates,
      hints,
      updated: thread.updated,
      confidence: manual
        ? manual.bulk
          ? "Bulk assigned"
          : "Reviewed"
        : repeated || !candidates.length || group === "Unassigned"
          ? "Needs review"
          : "Suggested",
      priority: manual?.priority ?? (3 as const),
      parent: manual?.parent,
      manager: manual?.manager,
      ...(manual ?? {
        group,
        kind: "Thread" as const,
        decision: "Unreviewed" as const,
        supervisor: null,
      }),
    };
  });
}

export const totalTicks = 20;
export function simulate(tick: number, disconnected: boolean) {
  return advanceReplay(undefined, tick, disconnected);
}
type Update = { key: string; topic: number; step: number };
type Delivery = {
  tick: number;
  internal: string[];
  inbox: string[];
  pending: Update[];
  retries: number;
  answered: number;
};
export function advanceReplay(previous: Delivery | undefined, tick: number, disconnected: boolean) {
  const topics = Array.from({ length: 20 }, (_, id) => ({
    id,
    kind: id < 5 ? "Persistent" : "Task",
    parent: id < 5 ? "Coordinator" : "Topic " + ((id % 5) + 1),
    host: id % 2 ? "Mac" : "PC",
    provider: id % 3 ? "Codex" : "Claude",
    mode: id % 4 ? "Supervised" : "Auto-accept edits",
    dependency: id > 5 ? id - 1 : null,
    child: "Worker " + (id + 1),
    status: ["Running", "Queued", "Paused", "Failed", "Completed"][(id + tick) % 5],
  }));

  const seen = new Set(previous?.internal);
  const pending: Update[] = [];
  const inbox = [...(previous?.inbox ?? [])];
  let retries = previous?.retries ?? 0,
    answered = previous?.answered ?? 0;
  function deliver(update: Update) {
    if (seen.has(update.key)) {
      retries++;
      return;
    }
    seen.add(update.key);
    const topic = topics[update.topic];
    if (!topic) return;
    if (update.step === 8) {
      // Routine requests stop with a parent. In this scripted fixture every
      // seventh request requires human approval after escalation.
      if (update.topic % 7 === 0) inbox.push("Approval · " + topic.child);
      else answered++;
    }
  }
  for (const event of previous?.pending ?? []) {
    if (disconnected) pending.push(event);
    else deliver(event);
  }
  for (let step = (previous?.tick ?? 0) + 1; step <= tick; step++) {
    for (const topic of topics) {
      const update = { key: topic.id + "-" + step, topic: topic.id, step };
      if (topic.host === "Mac" && disconnected && step >= 6) {
        pending.push(update);
        continue;
      }
      deliver(update);
      if (topic.host === "Mac" && step === 5) deliver(update);
    }
  }
  return {
    tick,
    topics: topics.map((topic) =>
      inbox.includes("Approval · " + topic.child) ? { ...topic, status: "Approval" } : topic,
    ),
    waiting: pending.length,
    pending,
    retries,
    internal: [...seen],
    inbox,
    answered,
  };
}

// Archive IDs are relative to the selected immutable archive and test slot.
// This graph is never dispatched to a host or registered as a live workspace.
export function historyBoard(
  rows: ReturnType<typeof convertHistory>,
  previous?: ReturnType<typeof convertHistory>,
) {
  const id = (position: number) => ThreadId.make("copy-" + position);
  const groupId = (name: string) => ThreadId.make("group-" + name);
  const groupRows: TopicRow[] = groups.slice(1).map((g) => ({
    id: groupId(g),
    kind: "persistent",
    parent: null,
    supervisor: null,
    priority: 3,
    references: [],
    dependsOn: [],
  }));
  const entries: TopicRow[] = rows.map((row) => ({
    id: id(row.index),
    kind: row.kind === "Thread" ? null : row.kind === "Task" ? "task" : "persistent",
    priority: row.priority,
    parent:
      row.parent !== undefined
        ? id(row.parent)
        : row.group === "Unassigned"
          ? null
          : groupId(row.group),
    supervisor:
      row.manager !== undefined ? id(row.manager) : row.supervisor ? groupId(row.supervisor) : null,
    references: [],
    dependsOn: [],
  }));
  const prior = new Map(previous?.map((row) => [row.index, row]));
  const visible = new Set(rows.map((r) => r.index));
  const placeholders = new Set<ThreadId>();
  for (const row of rows) {
    for (const key of ["parent", "manager"] as const) {
      const ref = row[key];
      if (ref !== undefined && !visible.has(ref)) {
        if (prior.get(row.index)?.[key] !== ref) return { error: "missing" as const };
        placeholders.add(id(ref));
      }
    }
  }
  const all = [
    ...groupRows,
    ...Array.from(placeholders, (id) => ({ ...groupRows[0]!, id })),
    ...entries,
  ];
  const topics = new Set(all.filter((r) => r.kind).map((r) => r.id));
  if (
    entries.some(
      (r) => (r.parent && !topics.has(r.parent)) || (r.supervisor && !topics.has(r.supervisor)),
    )
  )
    return { error: "missing" as const };
  const registry = new Map(all.map((r) => [r.id, r]));
  if (hasTopicCycle(registry, (id) => registry.get(id), null)) return { error: "cycle" as const };
  return { board: { version: 1 as const, rows: all, undo: null, journal: [] } };
}

export function remapReview(
  values: Overrides,
  from: readonly string[],
  to: readonly string[],
): Overrides {
  const positions = new Map(to.map((id, i) => [id, i]));
  const translate = (i: number) => {
    const id = from[i];
    const result = id ? positions.get(id) : undefined;
    if (result === undefined) throw new Error("Review refers to a missing thread");
    return result;
  };
  if (new Set(from).size !== from.length || positions.size !== to.length)
    throw new Error("Ambiguous ids");
  return Object.fromEntries(
    Object.entries(values).map(([id, row]) => [
      translate(Number(id)),
      {
        ...row,
        ...(row.parent !== undefined ? { parent: translate(row.parent) } : {}),
        ...(row.manager !== undefined ? { manager: translate(row.manager) } : {}),
      },
    ]),
  );
}
