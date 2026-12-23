import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE INDEX IF NOT EXISTS orchestration_v2_unsettled_delivery_idx
 ON orchestration_v2_projection_runtime_requests(thread_id) WHERE status='resolved' AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.deliveryStatus') IN ('pending','sending') END`;
});
