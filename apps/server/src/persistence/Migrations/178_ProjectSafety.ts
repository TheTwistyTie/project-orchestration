import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS project_safety(sequence INTEGER PRIMARY KEY,logical_id TEXT NOT NULL,request_id TEXT NOT NULL,category TEXT NOT NULL,peer TEXT NOT NULL,payload TEXT NOT NULL,actor TEXT NOT NULL,device TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,UNIQUE(logical_id,request_id))`;
  yield* sql`CREATE TABLE IF NOT EXISTS project_batch_observation(sequence INTEGER PRIMARY KEY REFERENCES project_safety(sequence), closed INTEGER NOT NULL, outcomes TEXT NOT NULL)`;
  yield* sql`CREATE INDEX IF NOT EXISTS project_safety_latest ON project_safety(logical_id,category,peer,sequence DESC)`;
  yield* sql`CREATE TABLE IF NOT EXISTS project_decision_entries(logical_id TEXT NOT NULL,ordinal INTEGER NOT NULL,record TEXT NOT NULL,PRIMARY KEY(logical_id,ordinal))`;
  yield* sql`INSERT OR IGNORE INTO project_decision_entries SELECT logical_id,d.key,d.value FROM project_ownership o,json_each(o.record,'$.decisionLog') d`;
});
