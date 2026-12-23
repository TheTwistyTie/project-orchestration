import {
  isRuntimeModeAbove,
  ProjectSafetyRequest,
  ProjectOwnershipError,
  type ProjectSafetyResult,
  type ProjectOwnership,
  type ProjectId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import { permissionTree, restrictionPlan } from "@t3tools/shared/permissionTree";
import { makeProjectPermissions } from "./ProjectPermissions.ts";

const encodePeer = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));
const encodeResults = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const request = Schema.fromJsonString(ProjectSafetyRequest.fields.operation);
const encode = Schema.encodeEffect(request),
  decode = Schema.decodeUnknownEffect(request);
const isKnown = Schema.is(ProjectOwnershipError);
const reject = (message: string) => new ProjectOwnershipError({ message });
export function makeProjectSafety(
  sql: SqlClient.SqlClient,
  read: (id: ProjectId) => Effect.Effect<ProjectOwnership | null, ProjectOwnershipError>,
) {
  const permissions = makeProjectPermissions(sql, read);
  return Effect.fn("ProjectSafety")(
    function* (input: ProjectSafetyRequest, actor: { actor: string; device: string }) {
      const state = yield* read(input.projectId);
      const { operation: op, logicalId, registry, revision } = input;
      if (
        !state ||
        state.owner !== input.projectId ||
        state.pending ||
        state.logicalId !== logicalId ||
        state.registry !== registry ||
        state.revision !== revision
      )
        return yield* reject("Owner changed. Refresh the project.");
      const [cursor] = yield* sql<{
        activity: number;
        questions: number;
      }>`SELECT coalesce((SELECT max(sequence) FROM project_journal WHERE logical_id=${logicalId}),0) AS activity,coalesce((SELECT max(sequence) FROM project_questions WHERE logical_id=${logicalId}),0) AS questions`;
      const marker = {
        registry,
        logicalId,
        revision,
        activity: cursor!.activity,
        questions: cursor!.questions,
      };
      const category = op.type === "recent" || op.type === "prepare" ? "batch" : "checkpoint";
      const peer =
        op.type === "compare"
          ? yield* encodePeer([op.peer, op.project])
          : op.type === "checkpoint"
            ? yield* encodePeer([op.there.registry, op.there.logicalId])
            : "";
      if (op.type === "recent" || op.type === "compare") {
        const records = yield* sql<{
          sequence: number;
          payload: string;
        }>`SELECT s.sequence,s.payload FROM project_safety s LEFT JOIN project_batch_observation o ON o.sequence=s.sequence WHERE s.logical_id=${logicalId} AND s.category=${category} AND s.peer=${peer} AND coalesce(o.closed,0)=0 ORDER BY s.sequence DESC`;
        const open = [],
          checkpoints = [];
        const rows = op.type === "recent" && records.length ? yield* permissions(input) : [];
        for (const record of records) {
          const prior = yield* decode(record.payload);
          if (prior.type === "checkpoint") {
            checkpoints.push(prior);
            continue;
          }
          if (prior.type !== "prepare") return yield* reject("Unreadable receipt.");
          const { root, targets, ceiling, pause } = prior.batch;
          const family = new Map(permissionTree(rows, root).map((r) => [r.id, r]));
          const results = targets.map(({ id }) => {
            const row = family.get(id);
            return {
              id,
              limit:
                !row || row.managed
                  ? "unknown"
                  : row.restricted
                    ? "pending"
                    : isRuntimeModeAbove(row.mode, ceiling)
                      ? "above"
                      : "confirmed",
              paused: row?.held ?? false,
            };
          });
          const closed = results.every((r) => r.limit === "confirmed" && (!pause || r.paused));
          const outcomes = yield* encodeResults(results);
          yield* sql`INSERT OR REPLACE INTO project_batch_observation(sequence,closed,outcomes) VALUES(${record.sequence},${closed ? 1 : 0},${outcomes})`;
          if (!closed) open.push(prior);
        }
        return { marker, open, checkpoints } as ProjectSafetyResult;
      }
      const payload = yield* encode(op);
      const [previous] = yield* sql<{
        payload: string;
      }>`SELECT payload FROM project_safety WHERE logical_id=${logicalId} AND request_id=${op.id}`;
      if (previous && previous.payload !== payload)
        return yield* reject("Request ID already used.");
      if (previous) return { marker, id: op.id } as ProjectSafetyResult;
      if (op.type === "prepare") {
        const { targets, root, ceiling, pause } = op.batch;
        const rows = yield* permissions(input);
        const plan = restrictionPlan(rows, root, new Set(targets.map((t) => t.id)), ceiling, pause);
        const byId = new Map(targets.map((t) => [t.id, t]));
        if (
          plan.length !== targets.length ||
          plan.some(({ row }) => {
            const t = byId.get(row.id);
            return (
              !t ||
              row.revision !== t.revision ||
              row.mode !== t.mode ||
              row.queueRevision !== t.queueRevision
            );
          })
        )
          return yield* reject("Review the updated permission targets.");
      } else if (
        op.here.registry !== registry ||
        op.here.logicalId !== logicalId ||
        op.here.revision !== revision ||
        op.here.questions !== marker.questions ||
        op.here.activity !== marker.activity ||
        op.there.registry === registry
      )
        return yield* reject("Snapshot changed. Compare the journals again.");
      yield* sql`INSERT INTO project_safety(logical_id,request_id,category,peer,payload,actor,device) VALUES(${logicalId},${op.id},${category},${peer},${payload},${actor.actor},${actor.device})`;
      return { marker, id: op.id } as ProjectSafetyResult;
    },
    sql.withTransaction,
    Effect.mapError((error) =>
      isKnown(error) ? error : reject("Cannot verify the recovery record."),
    ),
  );
}
