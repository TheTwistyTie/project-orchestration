import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS project_questions(
 sequence INTEGER PRIMARY KEY AUTOINCREMENT, logical_id TEXT NOT NULL, request_id TEXT NOT NULL,
 message_id TEXT NOT NULL, open INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL, record TEXT NOT NULL,
 UNIQUE(logical_id,request_id))`;
  yield* sql`CREATE INDEX IF NOT EXISTS project_questions_page ON project_questions(logical_id,sequence DESC)`;
  yield* sql`CREATE INDEX IF NOT EXISTS project_questions_chain ON project_questions(logical_id,message_id,sequence DESC)`;
  yield* sql`CREATE INDEX IF NOT EXISTS project_questions_open ON project_questions(logical_id,open,sequence DESC)`;
});
