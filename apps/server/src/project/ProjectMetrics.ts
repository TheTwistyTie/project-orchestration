import type { ProjectOwnership } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

type Metrics = {
  runs: number;
  agentMinutes: number;
  workers: number;
  remote: number;
  reviews: number;
  compactions: number;
};
const cache = new WeakMap<SqlClient.SqlClient, Map<string, { at: number; value: Metrics }>>();
export const projectMetrics = Effect.fn("project.metrics")(function* (
  sql: SqlClient.SqlClient,
  state: ProjectOwnership,
  now: number,
) {
  const store = cache.get(sql) ?? new Map<string, { at: number; value: Metrics }>();
  cache.set(sql, store);
  const key = JSON.stringify([state.logicalId, state.members]);
  const saved = store.get(key);
  if (saved && now >= saved.at && now - saved.at < 60000) return saved.value;
  const [stats] =
    yield* sql<Metrics>`WITH members AS (SELECT thread_id FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL AND ${sql.in("project_id", state.members)}),
 work AS (SELECT * FROM orchestration_v2_projection_subagents WHERE thread_id IN members)
 SELECT count(*) runs,coalesce(round(sum(max(0,(julianday(coalesce(completed_at,'now'))-julianday(coalesce(json_extract(payload_json,'$.startedAt'),requested_at)))*1440))),0) agentMinutes,
 (SELECT count(*) FROM work) workers,
 (SELECT count(*) FROM work WHERE json_extract(payload_json,'$.remoteChild') IS NOT NULL) remote,
 (SELECT count(*) FROM work WHERE json_extract(payload_json,'$.reviewKey') IS NOT NULL OR json_extract(payload_json,'$.prompt') LIKE '%Act as the review sub-agent%') reviews,
 (SELECT count(*) FROM orchestration_v2_projection_turn_items WHERE type='compaction' AND thread_id IN members) compactions
 FROM orchestration_v2_projection_runs WHERE status!='queued' AND thread_id IN members`;
  if (stats) store.set(key, { at: now, value: stats });
  return stats;
});
