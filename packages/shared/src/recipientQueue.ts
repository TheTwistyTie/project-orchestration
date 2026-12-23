import type { OrchestrationV2Run as Run } from "@t3tools/contracts";
import {
  idleCompactionOf,
  type OrchestrationV2ConversationMessage as Message,
} from "@t3tools/contracts";

import { isHumanPrompt } from "./projectConversation.ts";
// One recipient only. Age and interval use the same clock units.
export interface RecipientItem {
  readonly human: boolean;
  readonly priority: number;
  readonly age: number;
  readonly id: number;
  /** Only deliberate ranks. Ordinary machine lane positions are incomparable. */
  readonly position?: number;
  readonly time?: number;
  readonly sendNext?: boolean;
}
export function effectivePriority(item: RecipientItem, interval: number) {
  if (item.human) return 1;
  if (!(interval > 0 && Number.isFinite(interval))) return 6;
  const base =
    Number.isInteger(item.priority) && item.priority >= 2 && item.priority <= 6 ? item.priority : 6;
  return Math.max(
    2,
    base - Math.floor((Number.isFinite(item.age) ? Math.max(0, item.age) : 0) / interval),
  );
}
export function recipientOrder<T extends RecipientItem>(items: readonly T[], interval: number) {
  return [...items].sort(
    (a, b) =>
      Number(!!b.sendNext) - Number(!!a.sendNext) ||
      effectivePriority(a, interval) - effectivePriority(b, interval) ||
      (a.time ?? 0) - (b.time ?? 0) ||
      (a.position ?? a.id) - (b.position ?? b.id) ||
      a.id - b.id,
  );
}
export function messageReason(m: Message) {
  if (m.notification?.source.kind === "delegated_task" && m.notification.outcome === "updated")
    return "question";
  if (m.delegatedCompletion) return "completion";
  if (m.notification?.source.kind === "system" && m.role === "user" && isHumanPrompt(m))
    return "human";
  if (m.notification)
    return m.createdBy === "agent" && m.creationSource === "provider" ? "buffered" : "notification";
  if (m.scheduledTaskId) return "scheduled";
  if (m.idleCompaction || m.workflowScript || (typeof m.text === "string" && idleCompactionOf(m)))
    return "maintenance";
  return m.role === "user" && isHumanPrompt(m) ? "human" : "message";
}
const priorities = {
  human: 1,
  question: 2,
  completion: 3,
  message: 4,
  notification: 5,
  buffered: 5,
  scheduled: 5,
  maintenance: 5,
} as const;
export function messagePriority(m: Message | undefined) {
  return m ? priorities[messageReason(m)] : 6;
}

// A mixed queue drains with its existing lane order. Provider buffers represent
// output already produced. On-return maintenance must precede the waiting prompt.
export function inboxOrder(runs: readonly Run[], now: number) {
  if (!runs.length || runs.some((r) => !r.inbox?.intervalMs)) return undefined;
  const items = runs.map((run) => {
    const box = run.inbox!;
    const age = now - box.acceptedAtMs;
    const human = box.priority === 1;
    const priority = effectivePriority(
      { human, id: run.ordinal, priority: box.priority, age },
      box.intervalMs!,
    );
    return {
      run,
      human,
      priority,
      age: 0,
      id: run.ordinal,
      sendNext: box.sendNext === true,
      time: human ? 0 : (box.manualTime ?? box.acceptedAtMs),
      position: human ? (run.queuePosition ?? run.ordinal) : (box.manualRank ?? run.ordinal),
    };
  });
  const scheduled = recipientOrder(items, 1).map((i) => i.run);
  const drains = scheduled.filter((r) => r.inbox?.reason === "buffered" || r.inbox?.beforePrompt);
  return [
    ...drains.sort((a, b) => a.ordinal - b.ordinal),
    ...scheduled.filter((r) => r.inbox?.reason !== "buffered" && !r.inbox?.beforePrompt),
  ];
}

export function moveClass(box: Run["inbox"], now: number) {
  if (!box?.intervalMs) return "native";
  if (box.sendNext || box.beforePrompt || box.reason === "buffered") return null;
  return [
    box.priority,
    effectivePriority(
      { human: box.priority === 1, priority: box.priority, id: 0, age: now - box.acceptedAtMs },
      box.intervalMs,
    ),
  ].join("/");
}
