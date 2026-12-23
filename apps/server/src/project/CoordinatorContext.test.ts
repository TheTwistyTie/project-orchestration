import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { ProjectId, ThreadId } from "@t3tools/contracts";
import { coordinatorContext, isCoordinatorCandidate } from "./CoordinatorContext.ts";

it.effect("limits context to a ready owner and open questions addressed to it", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const project = ProjectId.make("p"),
      thread = ThreadId.make("primary");
    yield* sql`CREATE TABLE project_ownership(logical_id TEXT,record TEXT)`;
    yield* sql`CREATE TABLE project_ownership_members(logical_id TEXT,project_id TEXT)`;
    yield* sql`CREATE TABLE project_questions(logical_id TEXT,message_id TEXT,record TEXT,open INTEGER,sequence INTEGER)`;
    yield* sql`INSERT INTO project_ownership_members VALUES('a','p'),('a','other')`;
    yield* sql`INSERT INTO project_ownership VALUES('a','{"logicalId":"a","version":1,"registry":"host","home":"p","owner":"p","members":["p","other"],"pending":null,"revision":1,"coordinator":{"threadId":"primary","projectId":"p","modelSelection":{"instanceId":"codex","model":"model"},"runtimeMode":"approval-required","automaticSummary":true,"ready":true}}')`;
    yield* sql`INSERT INTO project_questions VALUES('a','1','{"recipient":"primary","text":"visible"}',1,1),('a','2','{"recipient":"other","text":"secret"}',1,2),('a','3','{"recipient":"primary","text":"closed"}',0,3)`;
    const load = coordinatorContext(sql, project, thread, "approval-required");
    const context = yield* load;
    assert.include(context, "visible");
    assert.include(context, "t3_project_topic");
    yield* sql`UPDATE project_ownership SET record=json_set(record,'$.capacity',json('{"limit":1,"agents":"off","contextBudget":6000,"revision":1,"actor":"tester","device":"test","at":"now"}'),'$.members',json_array('p','other',${"x".repeat(7000)}))`;
    const trimmed = yield* load;
    assert.include(trimmed, "visible");
    assert.include(trimmed, '"truncated":true');
    assert.include(trimmed, '"workerLimit":1');
    yield* sql`UPDATE project_ownership SET record=json_set(record,'$.capacity.manual',json('true'))`;
    assert.include(yield* load, "Wait for explicit user direction");
    assert.include(trimmed, "Delegation is off or paused");
    assert.notInclude(yield* load, "t3_thread_send");
    yield* sql`UPDATE project_ownership SET record=json_set(record,'$.capacity.manual',json('false'),'$.capacity.agents','coordinator')`;
    assert.include(yield* load, "t3_thread_send");
    yield* sql`UPDATE project_ownership SET record=json_set(record,'$.capacity.limit',0)`;
    assert.notInclude(yield* load, "t3_thread_send");
    assert.isBelow(trimmed.length, 6600);
    assert.notInclude(context, "secret");
    assert.notInclude(context, "closed");
    assert.equal(
      yield* coordinatorContext(sql, ProjectId.make("other"), thread, "full-access"),
      "",
    );
    assert.equal(
      yield* coordinatorContext(sql, project, ThreadId.make("other"), "full-access"),
      "",
    );
    yield* sql`UPDATE project_ownership SET record=json_set(record,'$.coordinator.ready',json('false'),'$.reservations',json('[{"workspace":"p","threadId":"independent:t3/orchestration-abc","branch":"t3/orchestration-abc","start":{"instanceId":"codex","model":"test","baseCommit":"base-xyz","source":"private-source"}}]'))`;
    assert.equal(yield* load, "");
    const independent = (branch: string, path: string) =>
      coordinatorContext(
        sql,
        project,
        ThreadId.make("independent:t3/orchestration-abc"),
        "approval-required",
        { branch, worktreePath: path },
      );
    const branch = "t3/orchestration-abc",
      path = "C:/test/independent/orchestration-abc";
    assert.isTrue(isCoordinatorCandidate("independent:" + branch));
    assert.isFalse(isCoordinatorCandidate("planned-abc"));
    const context2 = yield* independent(branch, path);
    assert.include(context2, "base-xyz");
    assert.notInclude(context2, "private-source");
    assert.notInclude(context2, "visible");
    assert.equal(yield* independent("main", path), "");
    assert.equal(yield* independent(branch, "wrong"), "");
    yield* sql`UPDATE project_ownership SET record=json_set(record,'$.pending','other')`;
    assert.equal(yield* load, "");
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
