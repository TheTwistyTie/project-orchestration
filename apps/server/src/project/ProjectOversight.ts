import { workImportance } from "./WorkImportance.ts";
import type { ProjectOwnership } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

export const oversight = Effect.fn("project.oversight")(function* (
  sql: SqlClient.SqlClient,
  state: ProjectOwnership,
) {
  const rows = yield* sql<{
    id: string;
    title: string | null;
    parent: string | null;
    settled: string | null;
    archived: number;
    paused: number;
    pending: number;
    firstStartedAt: string | null;
    run: string | null;
    status: string | null;
    restricted: number;
    active: number;
    executing: number;
    queued: number;
  }>`SELECT t.thread_id id,t.archived_at IS NOT NULL archived,json_extract(t.payload_json,'$.settledOverride') settled,json_extract(t.payload_json,'$.title') title,
 CASE WHEN json_extract(t.payload_json,'$.lineage.relationshipToParent')='subagent' THEN json_extract(t.payload_json,'$.lineage.parentThreadId') END parent,
 json_extract(t.payload_json,'$.queueControl.paused') paused,
 (json_extract(t.payload_json,'$.pendingRestriction') IS NOT NULL OR coalesce(json_extract(t.payload_json,'$.handoff.state'),'failed')!='failed') restricted,
 EXISTS(SELECT 1 FROM orchestration_v2_projection_runtime_requests WHERE thread_id=t.thread_id AND status='pending') pending,
 EXISTS(SELECT 1 FROM orchestration_v2_projection_runs WHERE thread_id=t.thread_id AND status NOT IN ('completed','cancelled','failed','interrupted','rolled_back')) active,
 EXISTS(SELECT 1 FROM orchestration_v2_projection_runs WHERE thread_id=t.thread_id AND status NOT IN ('queued','completed','cancelled','failed','interrupted','rolled_back')) executing,
 EXISTS(SELECT 1 FROM orchestration_v2_projection_runs WHERE thread_id=t.thread_id AND status='queued') queued,
 (SELECT json_extract(first_run.payload_json,'$.startedAt') FROM orchestration_v2_projection_runs first_run WHERE first_run.thread_id=t.thread_id AND json_extract(first_run.payload_json,'$.startedAt') IS NOT NULL ORDER BY first_run.ordinal LIMIT 1) firstStartedAt,
 r.run_id run,r.status status FROM orchestration_v2_projection_threads t LEFT JOIN orchestration_v2_projection_runs r ON r.run_id=(SELECT run_id FROM orchestration_v2_projection_runs WHERE thread_id=t.thread_id ORDER BY ordinal DESC LIMIT 1)
 WHERE t.deleted_at IS NULL AND ${sql.in("t.project_id", state.members)}`;
  const threads = new Map(
    rows.map((r) => [
      r.id,
      {
        archived: !!r.archived,
        id: r.id,
        title: r.title || r.id,
        failures: [] as {
          source: string;
          outcome: "failed" | "cancelled" | "interrupted" | "unavailable";
        }[],
        nativeActive: 0,
        remoteActive: 0,
        issues: new Set<string>(),
        status: r.status,
        firstStartedAt: r.firstStartedAt,
        run: r.run,
      },
    ]),
  );
  const reviewed = new Map(
    state.failureReviews?.map((r) => [
      JSON.stringify([r.id, r.source === "thread" ? r.run : null, r.source, r.outcome]),
      !r.withdrawn,
    ]),
  );
  function resolved(id: string, source: string, status: string | null) {
    const row = threads.get(id);
    if (
      !row?.run ||
      !(
        status === "failed" ||
        status === "cancelled" ||
        status === "interrupted" ||
        status === "unavailable"
      )
    )
      return false;
    if (reviewed.get(JSON.stringify([id, source === "thread" ? row.run : null, source, status])))
      return true;
    row.failures.push({ source, outcome: status });
    return false;
  }
  const waived = new Set<string>();
  const parents = new Map<string, string[]>();
  function link(child: string, parent?: string | null) {
    if (parent) parents.set(child, [...(parents.get(child) ?? []), parent]);
  }
  for (const r of rows) {
    const issues = threads.get(r.id)?.issues;
    link(r.id, r.parent);
    if (r.pending) issues?.add("Decision pending");
    if (r.paused) issues?.add("Paused");
    if (r.restricted) issues?.add("Restricted");
    if (resolved(r.id, "thread", r.status)) waived.add(r.id);
    else if (
      r.settled !== "settled" &&
      (r.status === "failed" || r.status === "interrupted" || r.status === "cancelled")
    )
      issues?.add(r.status);
  }
  for (const row of state.topics?.rows ?? []) link(row.id, row.parent);
  const questions = yield* sql<{
    id: string;
    human: number;
  }>`SELECT json_extract(record,'$.sender') id,open human FROM project_questions WHERE logical_id=${state.logicalId} AND open>0`;
  for (const q of questions)
    if (!threads.has(q.id) && state.coordinator)
      threads.get(state.coordinator.threadId)?.issues.add("Question from unavailable thread");
  for (const q of questions)
    threads.get(q.id)?.issues.add(q.human === 2 ? "Human question" : "Parent question");
  const subagents = yield* sql<{
    id: string;
    status: string;
    remote: number;
    importance: 2 | 3 | 4 | 5 | null;
    agent: string;
    started: string | null;
    child: string | null;
    run: string | null;
    native: number;
  }>`SELECT json_extract(s.payload_json,'$.importance') importance,json_extract(s.payload_json,'$.origin')='provider_native' native,s.started_at started,json_array(s.subagent_id,s.run_id,s.started_at,s.child_thread_id,json_extract(s.payload_json,'$.remoteChild.environmentId'),s.status) agent,s.thread_id id,s.status,json_extract(s.payload_json,'$.remoteChild') IS NOT NULL remote,s.child_thread_id child,s.run_id run FROM orchestration_v2_projection_subagents s JOIN orchestration_v2_projection_threads t ON t.thread_id=s.thread_id WHERE t.deleted_at IS NULL AND ${sql.in("t.project_id", state.members)}`;
  const unsafe = new Set<string>();
  for (const sub of subagents) {
    const parent = threads.get(sub.id);
    if (!parent) continue;
    const active = ["pending", "waiting", "running"].includes(sub.status);
    if (active && sub.native) parent.nativeActive++;
    if (active && sub.remote) parent.remoteActive++;
    const source = sub.agent;
    if (sub.child && threads.has(sub.child)) link(sub.child, sub.id);
    if (sub.remote && (active || sub.status === "completed")) {
      // Remote children are tracked by their parent-side follower, not local thread rows.
      if (active) unsafe.add(sub.id);
      continue;
    }
    if (!sub.remote && sub.child && !threads.has(sub.child)) {
      if (!active && resolved(sub.id, source, "unavailable")) continue;
      parent.issues.add("Child unavailable");
    } else if (["failed", "cancelled", "interrupted"].includes(sub.status)) {
      if (resolved(sub.id, source, sub.status)) continue;
      parent.issues.add("Subagent · " + sub.status);
      unsafe.add(sub.id);
    } else if (!sub.child && sub.status !== "completed" && sub.run === parent.run) {
      if (sub.status !== "running") parent.issues.add("Subagent · " + sub.status);
      unsafe.add(sub.id);
    }
    if (active) unsafe.add(sub.id);
  }
  const pending = new Set([...threads.values()].filter((t) => t.issues.size).map((t) => t.id));
  for (const id of pending)
    for (const parent of parents.get(id) ?? []) {
      const t = threads.get(parent);
      if (!t && parents.has(parent)) pending.add(parent);
      if (t) {
        t.issues.add("Unresolved child");
        pending.add(parent);
      }
    }
  for (const r of rows) {
    if (r.executing) threads.get(r.id)?.issues.add("In progress");
    if (r.queued) threads.get(r.id)?.issues.add("Queued");
  }
  for (const r of rows)
    if (
      r.active ||
      (!waived.has(r.id) &&
        ["failed", "interrupted", "cancelled", "rolled_back"].includes(r.status ?? "")) ||
      threads.get(r.id)?.issues.size
    )
      unsafe.add(r.id);
  const children = new Set<string>();
  for (const id of unsafe)
    for (const parent of parents.get(id) ?? []) {
      children.add(parent);
      unsafe.add(parent);
    }
  // A child exception changes the evidence for every ancestor. Newest wins.
  const reviewRevision = new Map<string, number>();
  for (const review of [...(state.failureReviews ?? [])].reverse()) {
    const chain = new Set<string>([review.id]);
    for (const id of chain) {
      if (reviewRevision.has(id)) continue;
      reviewRevision.set(id, review.revision);
      for (const parent of parents.get(id) ?? []) chain.add(parent);
    }
  }
  const signals = [...threads.values()].map((t) => ({
    reviewRevision: reviewRevision.get(t.id) ?? 0,
    ...t,
    issues: [...t.issues],
    childBlocked:
      children.has(t.id) || (unsafe.has(t.id) && t.status === "completed" && !t.issues.size),
  }));
  const ratings = workImportance(state.topics?.rows ?? [], signals, subagents);
  return signals.map((t) => ({
    ...t,
    ...(ratings.has(t.id) ? { importance: ratings.get(t.id)! } : {}),
  }));
});

export const receipts = Effect.fn("project.receipts")(function* (
  sql: SqlClient.SqlClient,
  state: ProjectOwnership,
  ids: Set<string>,
) {
  const history = yield* sql<{
    id: string;
    message: string;
    kind: string;
    recipient: string | null;
    revision: number | null;
    source: string;
    delivery: string | null;
  }>`WITH recent AS (
 SELECT message_id,record,sequence FROM project_questions WHERE logical_id=${state.logicalId} AND open>0
 UNION SELECT * FROM (SELECT message_id,record,sequence FROM project_questions WHERE logical_id=${state.logicalId} ORDER BY sequence DESC LIMIT 50)
 ), notes AS (SELECT message_id,record,sequence FROM project_journal WHERE logical_id=${state.logicalId} AND request_id LIKE 'note/%' ORDER BY sequence DESC LIMIT 50),
 events AS (SELECT *, 'question' source FROM recent UNION ALL SELECT *, 'note' FROM notes)
 SELECT json_extract(record,'$.sender') id,message_id message,json_extract(record,'$.kind') kind,source,
 json_extract(record,'$.recipient') recipient,json_extract(record,'$.recipientRevision') revision,
 CASE WHEN json_extract(record,'$.origin')='host' AND json_extract(record,'$.kind')='ask' THEN
 (SELECT status FROM orchestration_v2_projection_runs WHERE thread_id=json_extract(events.record,'$.recipient') AND json_extract(payload_json,'$.userMessageId')=events.message_id ORDER BY ordinal DESC LIMIT 1) END delivery FROM events ORDER BY sequence DESC`;
  const latest = new Map<string, { id: string; message: string; status: string }>();
  for (const r of history) {
    const key = r.source + "/" + r.message;
    if (!ids.has(r.id) || latest.has(key)) continue;
    const status =
      r.kind === "complete"
        ? "Completed"
        : r.kind === "ask" && r.delivery === "interrupted"
          ? "Delivered to host · interrupted"
          : r.kind === "answer"
            ? "Answered"
            : r.kind === "acknowledge"
              ? "Acknowledged"
              : r.kind === "dismiss" || r.kind === "withdraw"
                ? "Closed"
                : r.kind === "escalate"
                  ? "Escalated"
                  : r.kind === "post"
                    ? "Posted"
                    : r.delivery === "queued"
                      ? "Queued"
                      : r.delivery === "failed"
                        ? "Failed"
                        : r.delivery === "cancelled" || r.delivery === "rolled_back"
                          ? "Blocked"
                          : r.delivery
                            ? "Delivered to host"
                            : "Unconfirmed";
    latest.set(key, {
      id: r.id,
      message: key,
      status:
        status +
        (r.recipient && ids.has(r.recipient)
          ? " → " + r.recipient + " · permission r" + (r.revision ?? "?")
          : ""),
    });
  }
  return [...latest.values()];
});
