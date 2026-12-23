import { recipientOrder } from "@t3tools/shared/recipientQueue";
export const faultSizes = [1000, 5000, 10000] as const;
type Message = { id: number; human: boolean; priority: number; age: number };
export function simulationOrder(messages: readonly Message[]) {
  return recipientOrder(messages, 3);
}

// Synthetic requests only. A lost receipt never proves that the provider failed.
export function faultExercise(size: (typeof faultSizes)[number]) {
  let outbox = new Map<number, "offline" | "retry" | "unknown" | "interrupted" | "conflict">();
  let completed = new Set<number>(),
    inbox = new Set<number>();
  let duplicates = 0;
  function deliver(id: number) {
    if (completed.has(id)) {
      duplicates++;
      return;
    }
    completed.add(id);
    outbox.delete(id);
    if (id % 3 === 0) inbox.add(id);
  }
  for (let id = 0; id < size; id++) {
    if (id % 17 === 0) outbox.set(id, "conflict");
    else if (id % 13 === 0) outbox.set(id, "interrupted");
    else if (id % 11 === 0) outbox.set(id, "unknown");
    else if (id % 7 === 0) outbox.set(id, "retry");
    else if (id % 2 === 1) outbox.set(id, "offline");
    else deliver(id);
  }
  const before = completed.size;
  // Simulate a durable snapshot. No original collection survives restoration.
  function restart() {
    const snapshot = structuredClone({ outbox, completed, inbox });
    outbox.clear();
    completed.clear();
    inbox.clear();
    ({ outbox, completed, inbox } = snapshot);
  }
  restart();
  let reconnected = 0,
    recovered = 0,
    lateReceipts = 0,
    staleRejected = 0;
  const unacknowledged: number[] = [];
  for (const [id, reason] of outbox) {
    if (reason === "conflict") {
      inbox.add(id);
      inbox.add(id);
    }
    if (reason === "offline" || reason === "retry") {
      if (reason === "offline") reconnected++;
      else recovered++;
      deliver(id);
      unacknowledged.push(id);
    }
  }
  // Crash after commit but before receipt. Replaying the same IDs must be inert.
  restart();
  for (const id of unacknowledged) deliver(id);
  const recipient = { id: "parent", revision: 2 };
  function receipt(id: number, target: string, revision: number) {
    if (target !== recipient.id || revision !== recipient.revision) {
      staleRejected++;
      return;
    }
    if (outbox.get(id) === "unknown") {
      lateReceipts++;
      deliver(id);
    }
  }
  for (const [id, reason] of outbox)
    if (reason === "unknown") {
      receipt(id, "former-parent", 2);
      receipt(id, "parent", 1);
      if (id % 2 === 0) receipt(id, "parent", 2);
    }
  const inboxIds = [...inbox];
  const pages = [];
  for (let start = 0; start < inboxIds.length; start += 50)
    pages.push(inboxIds.slice(start, start + 50));
  // One new blocker every tick competes with an older P5 entry. Finite human bursts
  // consume three of each four slots. A saturated human queue has no agent bound.
  let agedWait = 0,
    saturatedWait = 0;
  for (let tick = 0; tick < size; tick++) {
    const oldest = { id: 0, human: false, priority: 5, age: tick };
    const blocker = { id: tick + 1, human: false, priority: 2, age: 0 };
    const human = { id: tick + size + 1, human: true, priority: 1, age: 0 };
    if (
      !agedWait &&
      simulationOrder([oldest, blocker, ...(tick % 4 === 3 ? [] : [human])])[0]?.id === 0
    )
      agedWait = tick + 1;
    if (simulationOrder([oldest, human])[0]?.human) saturatedWait++;
  }
  const blocked = [...outbox.values()];
  const queue = simulationOrder([
    { id: 0, human: false, priority: 5, age: 9 },
    { id: 1, human: false, priority: 2, age: 0 },
    { id: 2, human: true, priority: 1, age: 0 },
    { id: 3, human: true, priority: 1, age: 0 },
  ]);
  return {
    size,
    before,
    lateReceipts,
    staleRejected,
    agedWait,
    saturatedWait,
    pages: pages.length,
    paged: pages.flat().length,
    reconnected,
    recovered,
    duplicates,
    completed: completed.size,
    escalations: inbox.size,
    unknown: blocked.filter((s) => s === "unknown").length,
    interrupted: blocked.filter((s) => s === "interrupted").length,
    conflicts: blocked.filter((s) => s === "conflict").length,
    order: queue.map((m) => m.id),
  };
}
