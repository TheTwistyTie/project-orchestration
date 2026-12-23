import { promptMatches } from "./historyConversion.ts";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import * as Schema from "effect/Schema";

const indexSchema = Schema.Struct({
  version: Schema.Literals([1, 2]),
  projectId: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1024), Schema.isPattern(/\S/)),
  ),
  project: Schema.String,
  threads: Schema.Array(
    Schema.Struct({
      threadId: Schema.optionalKey(
        Schema.String.check(
          Schema.isMinLength(1),
          Schema.isMaxLength(1024),
          Schema.isPattern(/\S/),
        ),
      ),
      title: Schema.String,
      updated: Schema.String,
      archived: Schema.Boolean,
      count: Schema.Number,
      start: Schema.Number,
      end: Schema.Number,
    }),
  ),
});
const messagesSchema = Schema.Array(
  Schema.Struct({
    role: Schema.Literals(["user", "assistant"]),
    text: Schema.String,
    time: Schema.String,
  }),
);

export type HistoryMessages = ReadonlyArray<(typeof messagesSchema.Type)[number] & { key: string }>;
export type HistoryHit = { index: number; position: number; excerpt: string; matches: number };
export function excerpt(text: string, at: number, length: number) {
  const from = Math.max(0, at - 34);
  return (from ? "…" : "") + text.slice(from, at + Math.min(length, 80) + 68).replace(/\s+/g, " ");
}

// Offsets are bytes relative to the first line, so only one transcript enters memory at a time.
export async function openHistory(file: Blob) {
  const header = new Uint8Array(await file.slice(0, 4 * 1024 * 1024).arrayBuffer());
  const offset = header.indexOf(10) + 1;
  if (!offset)
    throw new Error(
      header.length === 4 * 1024 * 1024 ? "History index too large" : "Missing history index",
    );
  const index = Schema.decodeSync(Schema.fromJsonString(indexSchema))(
    new TextDecoder().decode(header.subarray(0, offset)),
  );
  const order =
    index.version === 2
      ? index.threads.map((t) => {
          if (!t.threadId) throw new Error("Missing thread ID");
          return t.threadId;
        })
      : undefined;
  if (order && (!index.projectId || new Set(order).size !== order.length))
    throw new Error("Invalid archive identity");
  let cursor = 0;
  for (const entry of index.threads) {
    if (
      entry.start !== cursor ||
      !Number.isSafeInteger(entry.end) ||
      entry.end <= cursor ||
      entry.end + offset > file.size
    )
      throw new Error("Invalid history range");
    cursor = entry.end;
  }
  if (cursor + offset !== file.size) throw new Error("Unindexed trailing data");
  const hash = sha256.create();
  const chunk = 1024 * 1024;
  for (let at = 0; at < file.size; at += chunk)
    hash.update(new Uint8Array(await file.slice(at, at + chunk).arrayBuffer()));
  const identity = bytesToHex(hash.digest());
  const reviewIdentity = order
    ? "v2-" + bytesToHex(sha256(new TextEncoder().encode(index.projectId)))
    : identity;
  const evidence = new Map<number, ReturnType<typeof promptMatches>>();
  const postings = new Map<string, Set<number>>();
  let covered = 0;
  // This index only belongs to this explicit file handle. With partial coverage,
  // search still scans the uncovered suffix so an interrupted build loses no hits.
  async function build(signal: AbortSignal, progress: (n: number) => void) {
    for (let i = covered; i < index.threads.length; i++) {
      signal.throwIfAborted();
      const messages = await read(i);
      signal.throwIfAborted();
      const words = new Set<string>();
      for (const message of messages) {
        if (message.role === "user" && words.size < 128)
          for (const word of message.text
            .slice(0, 700)
            .toLowerCase()
            .match(/[a-z]+/g) ?? []) {
            if (words.size >= 128) break;
            words.add(word);
          }
      }
      evidence.set(i, promptMatches(words));
      for (const message of messages) {
        for (const word of message.text.toLowerCase().match(/[a-z0-9_]+/g) ?? []) {
          if (word.length < 3) continue;
          let found = postings.get(word);
          if (!found) {
            found = new Set<number>();
            postings.set(word, found);
          }
          found.add(i);
        }
      }
      covered = i + 1;
      if (covered % 16 === 0 || covered === index.threads.length) {
        progress(covered);
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    }
    return { covered, words: postings.size };
  }
  async function read(i: number): Promise<HistoryMessages> {
    const thread = index.threads[i];
    if (!thread) throw new Error("Unknown thread");
    const messages = Schema.decodeSync(Schema.fromJsonString(messagesSchema))(
      await file.slice(offset + thread.start, offset + thread.end).text(),
    );
    if (messages.length !== thread.count) throw new Error("Incomplete history");
    return messages.map((message, position) => ({
      ...message,
      key: `${message.time}-${position}`,
    }));
  }
  // Search one entry at a time. Never submit a local query to a connected host.
  async function search(query: string, signal: AbortSignal) {
    const needle = query.trim().toLowerCase();
    const results: HistoryHit[] = [];
    signal.throwIfAborted();
    const indexed = covered;
    const term = needle.match(/[a-z0-9_]{3,}/g)?.sort((a, b) => b.length - a.length)[0];
    const candidates = new Set<number>();
    if (term && indexed)
      for (const [word, ids] of postings)
        if (word.includes(term)) for (const id of ids) candidates.add(id);
    for (const [i, t] of index.threads.entries()) {
      signal.throwIfAborted();
      const title = t.title.toLowerCase().includes(needle);
      let position = -1;
      let preview = "";
      let matches = 0;
      if (needle && (!term || i >= indexed || candidates.has(i))) {
        const messages = await read(i);
        for (const [n, m] of messages.entries()) {
          const at = m.text.toLowerCase().indexOf(needle);
          if (at < 0) continue;
          if (position === -1) {
            position = n;
            preview = excerpt(m.text, at, needle.length);
          }
          matches++;
        }
      }
      if (title || matches) results.push({ index: i, position, excerpt: preview, matches });
    }
    signal.throwIfAborted();
    return results;
  }
  return { identity, reviewIdentity, order, evidence, index, read, search, build };
}

export const simulatedTopics = [
  {
    name: "Colony construction",
    kind: "Persistent",
    priority: 2,
    host: "Studio PC",
    children: [
      {
        name: "Validate building placement",
        priority: 2,
        host: "Studio PC",
        status: "Running",
        queue: 2,
      },
      {
        name: "Review save migration",
        priority: 3,
        host: "Build PC",
        status: "Approval",
        queue: 1,
      },
      {
        name: "Balance material costs",
        priority: 4,
        host: "Studio PC",
        status: "Paused",
        queue: 0,
      },
    ],
  },
  {
    name: "Launch window review",
    kind: "Task",
    priority: 3,
    host: "Build PC",
    children: [
      { name: "Check transfer budget", priority: 2, host: "Build PC", status: "Blocked", queue: 3 },
      { name: "Compare trajectories", priority: 3, host: "Studio PC", status: "Queued", queue: 2 },
      {
        name: "Prepare test scenarios",
        priority: 4,
        host: "Studio PC",
        status: "Completed",
        queue: 0,
      },
    ],
  },
] as const;
