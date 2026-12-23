import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS project_ownership(logical_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, record TEXT NOT NULL)`;
  yield* sql`CREATE TABLE IF NOT EXISTS project_ownership_members(project_id TEXT PRIMARY KEY, logical_id TEXT NOT NULL REFERENCES project_ownership(logical_id))`;
  yield* sql`CREATE TABLE IF NOT EXISTS project_ownership_requests(request_id TEXT PRIMARY KEY, payload TEXT NOT NULL, result TEXT NOT NULL)`;
});
