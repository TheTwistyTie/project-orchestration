import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { projectHealth } from "./ProjectHealth.ts";

it.effect(
  "rechecks approved idle work once per topic run and respects stops and human decisions",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT,project_id TEXT,deleted_at TEXT,payload_json TEXT)`;
      yield* sql`CREATE TABLE orchestration_v2_projection_runs(thread_id TEXT,run_id TEXT,requested_at TEXT,completed_at TEXT,status TEXT,payload_json TEXT)`;
      yield* sql`CREATE TABLE orchestration_v2_projection_subagents(thread_id TEXT,status TEXT,payload_json TEXT)`;
      yield* sql`CREATE TABLE orchestration_command_receipts(command_id TEXT,status TEXT,command_type TEXT)`;
      yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES ('parent','p',NULL,'{}'),('topic','p',NULL,'{}')`;
      const at = "2026-12-23T05:00:00Z";
      yield* sql`INSERT INTO orchestration_v2_projection_runs VALUES ('topic','one',${at},${at},'completed','{}')`;
      const state = {
        owner: "p",
        members: ["p"],
        coordinator: { threadId: "parent", ready: true },
        capacity: { limit: 4, agents: "topics" },
        plans: [
          { id: "topic", status: "created", coordinator: "parent", approval: { at, revision: 1 } },
        ],
        topics: { rows: [{ id: "topic", kind: "task", dependsOn: [] }] },
      };
      const read = (issues: string[] = [], elapsed = 100000, status = "completed") =>
        projectHealth(
          sql,
          state as unknown as Parameters<typeof projectHealth>[1],
          [
            { id: "parent", issues, status },
            { id: "topic", issues: [], run: "one", status: "completed" },
          ] as unknown as Parameters<typeof projectHealth>[2],
          Date.parse(at) + elapsed,
        );
      assert.equal((yield* read([], 80000))?.alert, undefined);
      assert.equal((yield* read(["Paused"]))?.status, "Paused");
      assert.equal((yield* read(["Decision pending"]))?.status, "Waiting for you");
      assert.equal((yield* read(["In progress"]))?.status, "Working");
      assert.equal((yield* read([], 100000, "interrupted"))?.recover, false);
      const first = yield* read();
      assert.equal(first?.status, "Waiting for review");
      assert.isTrue(first?.recover);
      yield* sql`INSERT INTO orchestration_command_receipts VALUES (${first!.alert!},'accepted','message.dispatch')`;
      yield* sql`INSERT INTO orchestration_v2_projection_runs VALUES ('parent','retry',${at},${at},'completed','{}')`;
      assert.equal((yield* read())?.recover, false);
      yield* sql`INSERT INTO orchestration_v2_projection_runs VALUES ('topic','two',${at},${at},'completed','{}')`;
      assert.isTrue((yield* read())?.recover);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
