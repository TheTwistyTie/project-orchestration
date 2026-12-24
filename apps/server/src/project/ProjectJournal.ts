import {
  ThreadId,
  type ProjectExchangeRequest,
  type ProjectExchanges,
  ProjectOwnershipError,
  ProjectJournalRequest,
  JournalRecord,
  type ProjectOwnership,
  type ProjectId,
} from "@t3tools/contracts";
import { projectRecipient } from "@t3tools/shared/projectTopics";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

export const projectCandidates = Effect.fn("projectCandidates")(function* (
  sql: SqlClient.SqlClient,
  current: ProjectOwnership,
) {
  const candidates = yield* sql<{
    id: string;
    parent: string | null;
    eligible: number;
    permission: number;
    restricted: number;
  }>`
        SELECT thread_id AS id, coalesce(json_extract(payload_json,'$.permissionRevision'),0) AS permission,
          json_extract(payload_json,'$.pendingRestriction') IS NOT NULL AS restricted,
          CASE WHEN json_extract(payload_json,'$.lineage.relationshipToParent')='subagent' THEN json_extract(payload_json,'$.lineage.parentThreadId') END AS parent,
          CASE WHEN json_extract(payload_json,'$.pendingRestriction') IS NULL AND COALESCE(json_extract(payload_json,'$.creationSource'),'')!='provider' THEN 1 ELSE 0 END AS eligible
        FROM orchestration_v2_projection_threads
        WHERE ${sql.in("project_id", current.members)}
          AND json_extract(payload_json,'$.archivedAt') IS NULL AND json_extract(payload_json,'$.deletedAt') IS NULL
          AND COALESCE(json_extract(payload_json,'$.handoff.state'),'failed')='failed'`;

  return candidates.map((r) => ({
    id: ThreadId.make(r.id),
    parent: r.parent ? ThreadId.make(r.parent) : null,
    eligible: r.eligible === 1,
    permission: r.permission,
    restricted: r.restricted === 1,
  }));
});
const isJournalError = Schema.is(ProjectOwnershipError);
const reject = (message: string) => new ProjectOwnershipError({ message });
const encode = Schema.encodeEffect(Schema.fromJsonString(JournalRecord));
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(JournalRecord));
const encodeRequest = Schema.encodeEffect(
  Schema.fromJsonString(ProjectJournalRequest.fields.operation),
);
type Row = { sequence: number; record: string; payload: string };
const parse = (row: Row) =>
  decode(row.record).pipe(Effect.map((record) => ({ ...record, sequence: row.sequence })));

export function makeProjectJournal(
  sql: SqlClient.SqlClient,
  read: (id: ProjectId) => Effect.Effect<ProjectOwnership | null, ProjectOwnershipError>,
) {
  return Effect.fn("ProjectJournal.request")(
    function* (
      request: ProjectJournalRequest,
      identity: { actor: string; device: string },
      agentTarget?: ThreadId,
      supervisor?: ThreadId,
    ) {
      const current = yield* read(request.projectId);
      const { logicalId, operation: op } = request;
      if (!current || current.logicalId !== logicalId || current.registry !== request.registry)
        return yield* reject("Open the current project owner to access activity.");
      if (supervisor) {
        if (
          current.pending ||
          current.owner !== request.projectId ||
          !current.coordinator?.ready ||
          !(yield* projectCandidates(sql, current)).some(
            (t) => t.id === supervisor && t.eligible,
          ) ||
          !["inbox", "answer", "dismiss", "escalate"].includes(op.type)
        )
          return yield* reject("An active question supervisor is required.");
        if (op.type === "inbox") {
          if (op.human) return yield* reject("Human questions are reserved for the user.");
          const rows =
            yield* sql<Row>`SELECT sequence,record,payload FROM project_questions WHERE logical_id=${logicalId} AND open=1 AND json_extract(record,'$.recipient')=${supervisor} AND sequence<${op.before ?? Number.MAX_SAFE_INTEGER} ORDER BY sequence DESC LIMIT 10`;
          return yield* Effect.forEach(rows, parse);
        }
      }
      if (op.type === "inbox") {
        const rows = yield* sql<Row>`SELECT sequence,record,payload FROM project_questions
 WHERE logical_id=${logicalId} AND open=${op.human ? 2 : 1} AND sequence<${op.before ?? Number.MAX_SAFE_INTEGER}
 ORDER BY sequence DESC LIMIT 50`;
        return yield* Effect.forEach(rows, parse);
      }
      if (op.type === "list") {
        const events =
          yield* sql<Row>`SELECT sequence,json_set(record,'$.sequence',sequence) AS record,'' AS payload FROM ${sql(op.questions ? "project_questions" : "project_journal")} WHERE logical_id=${logicalId} AND sequence<${op.before ?? Number.MAX_SAFE_INTEGER} ORDER BY sequence DESC LIMIT 50`;
        return yield* Effect.forEach(events, parse);
      }
      const payload = yield* encodeRequest(op);
      const question =
        op.type === "ask" ||
        op.type === "sendToHuman" ||
        op.type === "escalate" ||
        op.type === "answer" ||
        op.type === "dismiss";
      const key = (question ? "question/" : "note/") + op.id;
      const [found] =
        yield* sql<Row>`SELECT sequence,record,payload FROM ${sql(question ? "project_questions" : "project_journal")} WHERE logical_id=${logicalId} AND request_id=${key}`;
      if (found) {
        if (agentTarget && op.type === "ask") {
          const prior = yield* parse(found);
          if (
            prior.origin === "host" &&
            prior.actor === identity.actor &&
            prior.sender === op.threadId &&
            prior.recipient === agentTarget &&
            prior.text === op.text &&
            prior.kind === "ask"
          )
            return [prior];
          return yield* reject("Question ID already used. Check the original recipient.");
        }
        if (supervisor && (yield* parse(found)).actor !== identity.actor)
          return yield* reject("Different supervisor.");
        if (found.payload !== payload) return yield* reject("Journal request ID already used.");
        return [yield* parse(found)];
      }
      if (current.owner !== request.projectId || current.pending)
        return yield* reject("Open the current owner before recording activity.");
      const live = yield* projectCandidates(sql, current);
      const at = DateTime.formatIso(yield* DateTime.now);
      let next: JournalRecord;
      if (op.type === "post" || op.type === "ask") {
        if (op.revision !== current.revision)
          return yield* reject("Supervision changed. Review the recipient.");
        const sender = live.find((t) => t.id === op.threadId);
        if (!sender || sender.restricted)
          return yield* reject("The source is unavailable or has a pending restriction.");
        const recipient = projectRecipient(
          current.topics,
          live,
          current.coordinator?.ready ? current.coordinator.threadId : null,
          sender.id,
        );
        const target = live.find((t) => t.id === recipient);
        if (!target || (agentTarget && agentTarget !== target.id))
          return yield* reject(
            "Supervisor unavailable. Resolve restrictions or review the assignment.",
          );
        const [route] = yield* sql<{
          id: string;
          target: string | null;
        }>`SELECT json_extract(record,'$.id') AS id,json_extract(record,'$.recipient') AS target FROM project_journal WHERE logical_id=${logicalId} AND json_extract(record,'$.kind')='handoff' AND json_extract(record,'$.sender')=${sender.id} ORDER BY sequence DESC LIMIT 1`;
        next = {
          ...identity,
          version: 1,
          origin: agentTarget ? "host" : "operator",
          sequence: 0,
          id: op.id,
          messageId: op.id,
          at,
          kind: op.type,
          ...(op.type === "ask" ? { path: [sender.id, target.id] } : {}),
          sender: sender.id,
          recipient: target.id,
          revision: current.revision,
          route: route?.target === target.id ? route.id : null,
          permissionRevision: sender.permission,
          recipientRevision: target.permission,
          priority: agentTarget ? 3 : 1,
          text: op.text,
        };
      } else if (
        op.type === "answer" ||
        op.type === "dismiss" ||
        op.type === "sendToHuman" ||
        op.type === "escalate"
      ) {
        const [last] =
          yield* sql<Row>`SELECT sequence,record,payload FROM project_questions WHERE logical_id=${logicalId} AND message_id=${op.messageId} ORDER BY sequence DESC LIMIT 1`;
        if (!last || last.sequence !== op.expected)
          return yield* reject("Question changed. Refresh the inbox.");
        const prior = yield* parse(last);
        if ((prior.kind !== "ask" && prior.kind !== "escalate") || !prior.path || !prior.sender)
          return yield* reject("This question is closed.");
        const coordinator = current.coordinator?.ready ? current.coordinator.threadId : null;
        const path = prior.path;
        const holder = live.find((t) => t.id === path.at(-1));
        if (
          supervisor &&
          (prior.recipient !== supervisor ||
            holder?.id !== supervisor ||
            path
              .slice(0, -1)
              .some(
                (id, i) => projectRecipient(current.topics, live, coordinator, id) !== path[i + 1],
              ))
        )
          return yield* reject("Question no longer belongs to this supervisor.");
        yield* sql`UPDATE project_questions SET open=0 WHERE logical_id=${logicalId} AND sequence=${last.sequence}`;
        next = {
          ...prior,
          ...identity,
          id: op.id,
          at,
          sequence: 0,
          kind: op.type === "sendToHuman" ? "escalate" : op.type,
          route: null,
          revision: current.revision,
          reason: op.reason,
        };
        if (op.type === "sendToHuman") {
          if (!prior.recipient) return yield* reject("Already in the human inbox.");
          if (
            holder?.eligible &&
            prior.recipient !== coordinator &&
            projectRecipient(current.topics, live, coordinator, prior.recipient)
          )
            return yield* reject("Consult the next available parent first.");
          next = { ...next, recipient: null };
        } else if (op.type === "escalate") {
          if (!prior.recipient) return yield* reject("Already in the human inbox.");
          if (!holder?.eligible)
            return yield* reject("Parent unavailable. Send to human with a reason.");
          const target = projectRecipient(current.topics, live, coordinator, prior.recipient);
          if (prior.recipient !== coordinator && (!target || path.includes(target)))
            return yield* reject("No available parent. Check supervision.");
          next = {
            ...next,
            recipient: target,
            path: target ? [...path, target] : path,
            recipientRevision: live.find((t) => t.id === target)?.permission ?? holder.permission,
          };
        }
      } else {
        const [last] =
          yield* sql<Row>`SELECT sequence,record,payload FROM project_journal WHERE logical_id=${logicalId} AND message_id=${op.messageId} AND request_id LIKE 'note/%' ORDER BY sequence DESC LIMIT 1`;
        if (!last || last.sequence !== op.expected)
          return yield* reject("Activity changed. Refresh the journal.");
        const previous = yield* parse(last);
        if (op.type === "withdraw") {
          if (previous.kind !== "post" && previous.kind !== "acknowledge")
            return yield* reject("This note is already closed.");
          next = {
            ...previous,
            ...identity,
            sequence: 0,
            id: op.id,
            at,
            kind: "withdraw",
            reason: op.reason,
          };
        } else {
          if (previous.kind !== (op.type === "acknowledge" ? "post" : "acknowledge"))
            return yield* reject("Acknowledge receipt before completing the note.");
          const sender = live.find((t) => t.id === previous.sender);
          const target = live.find((t) => t.id === previous.recipient);
          if (
            !sender ||
            sender.restricted ||
            !target?.eligible ||
            sender.permission !== previous.permissionRevision ||
            target.permission !== previous.recipientRevision
          )
            return yield* reject(
              "Permissions or availability changed. Review the note before proceeding.",
            );
          next = { ...previous, ...identity, sequence: 0, id: op.id, at, kind: op.type };
        }
      }
      const record = yield* encode(next);
      const [inserted] = yield* sql<{
        sequence: number;
      }>`INSERT INTO ${sql(question ? "project_questions" : "project_journal")}(logical_id,request_id,message_id,payload,record) VALUES(${logicalId},${key},${next.messageId},${payload},${record}) RETURNING sequence`;
      if (!inserted) return yield* reject("Could not append activity.");
      if (next.kind === "ask" || next.kind === "escalate")
        yield* sql`UPDATE project_questions SET open=${next.recipient ? 1 : 2} WHERE sequence=${inserted.sequence}`;
      return [{ ...next, sequence: inserted.sequence }];
    },
    sql.withTransaction,
    Effect.mapError((error) =>
      isJournalError(error) ? error : reject("Could not verify project activity."),
    ),
  );
}

// Read the original message destination. Joins to the current assignment would
// silently rewrite delivery history after a transfer. A provider turn is evidence
// for the initiating message only, never for a subsequent steer in that run.
export function makeProjectExchanges(
  sql: SqlClient.SqlClient,
  read: (id: ProjectId) => Effect.Effect<ProjectOwnership | null, ProjectOwnershipError>,
) {
  return Effect.fn("ProjectJournal.exchanges")(
    function* (input: ProjectExchangeRequest) {
      const current = yield* read(input.projectId);
      if (!current || current.registry !== input.registry || current.logicalId !== input.logicalId)
        return yield* reject("Project changed. Reopen activity.");
      const rows = yield* sql<{
        id: string;
        at: string;
        sender: string;
        recipient: string;
        run: string | null;
        status: string | null;
        permission: number | null;
        attempts: number;
        turn: number;
      }>`
  WITH page AS MATERIALIZED (
  SELECT m.message_id AS id,m.created_at AS at,m.thread_id AS recipient,s.thread_id AS sender,m.run_id AS run,m.node_id AS node
  FROM orchestration_v2_projection_threads AS t
  JOIN orchestration_v2_projection_messages AS m ON m.thread_id=t.thread_id
  JOIN orchestration_v2_projection_threads AS s ON s.thread_id=json_extract(m.payload_json,'$.senderThreadId')
  WHERE ${sql.in("t.project_id", current.members)} AND ${sql.in("s.project_id", current.members)}
    AND t.deleted_at IS NULL AND s.deleted_at IS NULL AND m.role='user'
    AND m.thread_id<>s.thread_id AND coalesce(json_extract(m.payload_json,'$.creationSource'),'') NOT IN ('server','provider')
    AND json_extract(m.payload_json,'$.notification') IS NULL
    AND coalesce(json_extract(t.payload_json,'$.creationSource'),'')<>'provider'
    AND json_extract(m.payload_json,'$.linkedSender') IS NULL
    AND (${input.before?.at ?? null} IS NULL OR (m.created_at,m.message_id)<(${input.before?.at ?? null},${input.before?.id ?? null}))
  ORDER BY m.created_at DESC,m.message_id DESC LIMIT 50)
  SELECT p.id,p.at,p.recipient,p.sender,p.run,r.status AS status,json_extract(r.payload_json,'$.permissionRevision') AS permission,
    count(a.attempt_id) FILTER (WHERE json_extract(a.payload_json,'$.startedAt') IS NOT NULL) AS attempts,
    max(EXISTS(SELECT 1 FROM orchestration_v2_projection_provider_turns v WHERE v.thread_id=p.recipient AND v.run_attempt_id=a.attempt_id
     AND coalesce(json_extract(v.payload_json,'$.promptDropped'),0)<>1)) AS turn
  FROM page p LEFT JOIN orchestration_v2_projection_runs r ON r.thread_id=p.recipient AND r.run_id=p.run AND (
    json_extract(r.payload_json,'$.userMessageId')=p.id OR
    p.id=(SELECT json_extract(i.payload_json,'$.messageId') FROM orchestration_v2_projection_turn_items i
      WHERE i.thread_id=p.recipient AND i.node_id=p.node AND i.run_id=p.run AND i.type='user_message' ORDER BY i.ordinal,i.turn_item_id LIMIT 1))
  LEFT JOIN orchestration_v2_projection_run_attempts a ON a.run_id=r.run_id AND a.thread_id=r.thread_id AND a.root_node_id=p.node
  GROUP BY p.id ORDER BY p.at DESC,p.id DESC`;
      return rows.map(({ permission, turn, sender, recipient, ...r }) => ({
        ...r,
        sender: ThreadId.make(sender),
        recipient: ThreadId.make(recipient),
        permissionRevision: permission,
        providerTurnRecorded: turn === 1,
      })) satisfies ProjectExchanges;
    },
    sql.withTransaction,
    Effect.mapError((error) =>
      isJournalError(error) ? error : reject("Could not read project exchanges."),
    ),
  );
}
