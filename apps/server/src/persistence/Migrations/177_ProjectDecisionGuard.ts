import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Older hosts may strip unknown fields on write. Refuse to erase recorded decisions.
  yield* sql`CREATE TRIGGER IF NOT EXISTS project_decision_guard BEFORE UPDATE OF record ON project_ownership
WHEN json_array_length(OLD.record,'$.decisionLog')>0 AND coalesce(json_array_length(NEW.record,'$.decisionLog'),0)<json_array_length(OLD.record,'$.decisionLog')
BEGIN SELECT RAISE(ABORT,'Project decision history requires a compatible host'); END`;
});
