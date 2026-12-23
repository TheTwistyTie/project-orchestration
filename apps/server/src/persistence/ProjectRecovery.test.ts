import { EnvironmentId, ProjectId, ProjectOwnershipChange } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { makeProjectOwnership } from "../project/ProjectOwnership.ts";
import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Sqlite from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import { BUILD_MIGRATION_HEAD, runMigrations } from "./Migrations.ts";

const encodeChange = Schema.encodeEffect(Schema.fromJsonString(ProjectOwnershipChange));

it.effect(
  "restores a pre-upgrade snapshot into a separate database and replays decision history once",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped();
      const source = path.join(dir, "source.sqlite");
      const backup = path.join(dir, "backup.sqlite");
      const restored = path.join(dir, "restored.sqlite");
      const registry = EnvironmentId.make("local");
      const home = ProjectId.make("home");
      const request: ProjectOwnershipChange = {
        registry,
        requestId: "saved",
        projectId: home,
        logicalId: null,
        action: "initialize",
        destination: null,
        directoryRevision: 1,
        revision: 0,
      };
      const payload = yield* encodeChange(request);
      const record = JSON.stringify({
        version: 1,
        registry,
        logicalId: "project",
        home,
        members: [home],
        owner: home,
        pending: null,
        revision: 2,
        decisionLog: ["first", "second"].map((id) => ({
          id,
          source: "thread",
          statement: id,
          rationale: "reason",
          supersedes: null,
          question: null,
          actor: "owner",
          device: "local",
          at: "2026-12-22T00:00:00Z",
        })),
      });
      const history = Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return {
          threads: yield* sql`SELECT * FROM orchestration_v2_projection_threads`,
          runs: yield* sql`SELECT * FROM orchestration_v2_projection_runs`,
          requests: yield* sql`SELECT * FROM orchestration_v2_projection_runtime_requests`,
        };
      });
      const before = yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: 172 });
        yield* sql`INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json) VALUES ('thread','home','Keep','codex','approval-required','default','2026-12-22','2026-12-22','{}')`;
        yield* sql`INSERT INTO orchestration_v2_projection_runs(run_id,thread_id,ordinal,provider,status,requested_at,payload_json) VALUES ('run','thread',1,'codex','queued','2026-12-22','{}')`;
        yield* sql`INSERT INTO orchestration_v2_projection_runtime_requests(runtime_request_id,thread_id,node_id,kind,status,created_at,payload_json) VALUES ('req','thread','node','approval','resolved','2026-12-22','{"deliveryStatus":"sending"}')`;
        const original = yield* history;
        yield* runMigrations({ toMigrationInclusive: 174 });
        yield* sql`INSERT INTO project_ownership VALUES ('project',1,'{"topics":{"journal":[{"requestId":"request","handoffs":[{"threadId":"thread","next":"parent"}]}]}}')`;
        yield* runMigrations({ toMigrationInclusive: 176 });
        yield* sql`UPDATE project_ownership SET revision=2,record=${record} WHERE logical_id='project'`;
        yield* sql`INSERT INTO project_ownership_members VALUES ('home','project')`;
        yield* sql`INSERT INTO project_ownership_requests VALUES ('saved',${payload},${record})`;
        yield* sql`VACUUM INTO ${backup}`;
        yield* runMigrations({ toMigrationInclusive: 177 });
        return original;
      }).pipe(Effect.provide(Sqlite.layer({ filename: source })));
      const upgrade = (filename: string, version: number) =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          assert.deepStrictEqual(
            yield* sql`SELECT max(migration_id) AS version FROM effect_sql_migrations`,
            [{ version }],
          );
          yield* runMigrations();
          assert.deepStrictEqual(yield* runMigrations(), []);
          assert.deepStrictEqual(
            yield* sql`SELECT max(migration_id) AS version FROM effect_sql_migrations`,
            [{ version: BUILD_MIGRATION_HEAD }],
          );
          assert.deepStrictEqual(
            yield* sql`SELECT ordinal,json_extract(record,'$.id') AS id FROM project_decision_entries ORDER BY ordinal`,
            [
              { ordinal: 0, id: "first" },
              { ordinal: 1, id: "second" },
            ],
          );
          assert.deepStrictEqual(yield* history, before);
          const service = makeProjectOwnership(sql, registry, Effect.succeed({}));
          const saved = yield* service.read(home);
          assert.deepStrictEqual(
            saved?.decisionLog?.map((entry) => entry.id),
            ["first", "second"],
          );
          assert.deepStrictEqual(yield* service.change(request), saved);
          const stale = yield* Effect.flip(
            sql`UPDATE project_ownership SET record='{}' WHERE logical_id='project'`.pipe(
              Effect.asVoid,
            ),
          );
          assert.include(String(stale.cause.cause), "compatible host");
          assert.deepStrictEqual(yield* sql`SELECT record FROM project_ownership`, [{ record }]);
          assert.deepStrictEqual(
            yield* sql`SELECT request_id,json_extract(record,'$.recipient') AS recipient FROM project_journal`,
            [{ request_id: "route/request/0", recipient: "parent" }],
          );
          assert.deepStrictEqual(yield* sql`PRAGMA integrity_check`, [{ integrity_check: "ok" }]);
          assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
        }).pipe(Effect.provide(Sqlite.layer({ filename })));
      yield* upgrade(source, 177);
      yield* fs.copyFile(backup, restored);
      yield* upgrade(restored, 176);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "rolls back a failed decision backfill and resumes after the invalid fixture is removed",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 177 });
      yield* sql`INSERT INTO project_ownership VALUES ('good',1,'{"decisionLog":[{"id":"retain"}]}'), ('bad',1,'invalid')`;
      const failure = yield* Effect.exit(runMigrations({ toMigrationInclusive: 178 }));
      assert.equal(failure._tag, "Failure");
      assert.deepStrictEqual(
        yield* sql`SELECT max(migration_id) AS version FROM effect_sql_migrations`,
        [{ version: 177 }],
      );
      assert.deepStrictEqual(
        yield* sql`SELECT name FROM sqlite_master WHERE name IN ('project_safety','project_decision_entries')`,
        [],
      );
      assert.deepStrictEqual(yield* sql`SELECT count(*) AS n FROM project_ownership`, [{ n: 2 }]);
      yield* sql`DELETE FROM project_ownership WHERE logical_id='bad'`;
      yield* runMigrations();
      assert.deepStrictEqual(
        yield* sql`SELECT logical_id,ordinal,json_extract(record,'$.id') AS id FROM project_decision_entries`,
        [{ logical_id: "good", ordinal: 0, id: "retain" }],
      );
    }).pipe(Effect.provide(Sqlite.layer({ filename: ":memory:" }))),
);
