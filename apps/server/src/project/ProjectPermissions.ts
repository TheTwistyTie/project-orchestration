import {
  ProjectOwnershipError,
  ProjectPermissionRows,
  ThreadId,
  type ProjectPermissionRequest,
  type ProjectId,
  type ProjectOwnership,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

const isOwnershipError = Schema.is(ProjectOwnershipError);
const decode = Schema.decodeUnknownEffect(ProjectPermissionRows);
export function makeProjectPermissions(
  sql: SqlClient.SqlClient,
  read: (id: ProjectId) => Effect.Effect<ProjectOwnership | null, ProjectOwnershipError>,
) {
  return Effect.fn("ProjectPermissions.preview")(
    function* (request: ProjectPermissionRequest) {
      const state = yield* read(request.projectId);
      if (
        !state ||
        state.owner !== request.projectId ||
        state.pending ||
        state.registry !== request.registry ||
        state.logicalId !== request.logicalId ||
        state.revision !== request.revision
      )
        return yield* new ProjectOwnershipError({
          message: "Refresh the owner workspace before reviewing permissions.",
        });
      const assignments = new Map(state.topics?.rows.map((r) => [r.id, r.supervisor]));
      const rows = yield* sql<{
        id: string;
        title: string;
        mode: string;
        revision: number;
        parent: string | null;
        held: number;
        queueRevision: number;
        restricted: number;
        managed: number;
        archived: number;
        provider: number;
      }>`
 SELECT thread_id AS id,title,runtime_mode AS mode,coalesce(json_extract(payload_json,'$.permissionRevision'),0) AS revision,
 CASE WHEN json_extract(payload_json,'$.lineage.relationshipToParent')='subagent' THEN json_extract(payload_json,'$.lineage.parentThreadId') END AS parent,
 coalesce(json_extract(payload_json,'$.queueControl.paused'),0) AS held,coalesce(json_extract(payload_json,'$.queueControl.revision'),0) AS queueRevision,
 json_extract(payload_json,'$.pendingRestriction') IS NOT NULL AS restricted,
 archived_at IS NOT NULL AS archived,json_extract(payload_json,'$.creationSource')='provider' AS provider,CASE WHEN archived_at IS NOT NULL OR json_extract(payload_json,'$.creationSource')='provider' OR coalesce(json_extract(payload_json,'$.handoff.state'),'failed')!='failed' THEN 1 ELSE 0 END AS managed
 FROM orchestration_v2_projection_threads WHERE ${sql.in("project_id", state.members)} AND deleted_at IS NULL ORDER BY thread_id`;
      return yield* decode(
        rows.map((row) => ({
          ...row,
          held: !!row.held,
          restricted: !!row.restricted,
          managed: !!row.managed,
          archived: !!row.archived,
          provider: !!row.provider,
          supervisor: assignments.get(ThreadId.make(row.id)) ?? null,
        })),
      );
    },
    sql.withTransaction,
    Effect.mapError((error) =>
      isOwnershipError(error)
        ? error
        : new ProjectOwnershipError({
            message: "Unable to verify project permissions. Refresh the owner workspace.",
          }),
    ),
  );
}
