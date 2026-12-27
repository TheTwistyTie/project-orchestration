import { workerInstructions, supervisorInstructions } from "./AgentInstructions.ts";
import { agentPreset } from "@t3tools/shared/projectCoordinator";
import type { ProjectOwnership } from "@t3tools/contracts";
import { topicNotice, projectSupervisor } from "./TopicDelivery.ts";
import { RunId, MessageId } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { ProjectId, ThreadId } from "@t3tools/contracts";
import { coordinatorContext, isCoordinatorCandidate } from "./CoordinatorContext.ts";

it("separates worker roles and describes Auto only for opted-in roles", () => {
  const a = agentPreset("quality");
  const state = {
    agentSettings: { ...a, reviewer: { ...a.reviewer, auto: true } },
    capacity: { agents: "topics", limit: 4 },
  } as ProjectOwnership;
  assert.include(supervisorInstructions(state, "task"), "Auto model selection for reviewer.");
  assert.include(supervisorInstructions(state), "orchestrator_capabilities");
  assert.include(workerInstructions("review"), "Do not edit files");
  assert.include(workerInstructions("test"), "reproducible steps");
  assert.include(workerInstructions("implementation"), "file ownership");
});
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
    assert.include(context, "permanent project orchestrator");
    assert.include(context, "Do not spawn additional subagents");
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

it.effect(
  "queues only assigned topic results for the current supervisor with a stable receipt",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      yield* sql`CREATE TABLE project_ownership(logical_id TEXT,record TEXT)`;
      yield* sql`CREATE TABLE project_ownership_members(logical_id TEXT,project_id TEXT)`;
      yield* sql`CREATE TABLE project_questions(logical_id TEXT,message_id TEXT,record TEXT,open INTEGER,sequence INTEGER)`;
      yield* sql`INSERT INTO project_ownership_members VALUES('a','p'),('a','other')`;
      yield* sql`INSERT INTO project_ownership VALUES('a','{"logicalId":"a","version":1,"registry":"host","home":"p","owner":"p","members":["p","other"],"pending":null,"revision":1,"coordinator":{"threadId":"primary","projectId":"p","modelSelection":{"instanceId":"codex","model":"model"},"runtimeMode":"approval-required","automaticSummary":true,"ready":true}}')`;

      yield* sql`UPDATE project_ownership SET record=json_set(record,'$.topics',json('{"version":1,"journal":[],"undo":null,"rows":[{"id":"child","kind":"persistent","parent":null,"supervisor":"primary","priority":2,"references":[],"dependsOn":[]}]}'))`;
      yield* sql`CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT, project_id TEXT, payload_json TEXT)`;
      yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES ('child','p','{}'),('primary','p','{}')`;
      yield* sql`CREATE TABLE orchestration_v2_projection_turn_items(thread_id TEXT,run_id TEXT,type TEXT,payload_json TEXT)`;
      yield* sql`INSERT INTO orchestration_v2_projection_turn_items VALUES('child','r','user_message','{"messageId":"m","senderThreadId":"primary"}')`;
      const run = {
        threadId: ThreadId.make("child"),
        id: RunId.make("r"),
        userMessageId: MessageId.make("m"),
        status: "completed" as const,
      };
      const notice = yield* topicNotice(sql, run);
      assert.equal(notice?.threadId, "primary");
      assert.include(notice!.text, "t3_project_goal");
      assert.include(notice!.text, "send_to_user");
      assert.include(notice!.text, "[Full report](");
      assert.include(notice!.text, "host/child");
      yield* sql`UPDATE orchestration_v2_projection_turn_items SET type='notification',payload_json='{"id":"turn-item:message:m","source":{"kind":"delegated_task"}}'`;
      assert.equal((yield* topicNotice(sql, run))?.threadId, "primary");
      yield* sql`UPDATE orchestration_v2_projection_turn_items SET payload_json='{"id":"turn-item:message:m","source":{"kind":"system"}}'`;
      assert.isUndefined(yield* topicNotice(sql, run));
      yield* sql`UPDATE orchestration_v2_projection_turn_items SET type='user_message'`;
      yield* sql`UPDATE orchestration_v2_projection_turn_items SET payload_json='{"messageId":"m","createdBy":"user"}'`;
      assert.equal((yield* topicNotice(sql, run))?.threadId, "primary");
      assert.notInclude(
        (yield* topicNotice(sql, { ...run, status: "failed" }))!.text,
        "action complete",
      );
      assert.equal(notice?.dispatchMode?.type, "queue_after_active");
      assert.equal(notice?.commandId, (yield* topicNotice(sql, run))?.commandId);
      assert.isUndefined(yield* topicNotice(sql, { ...run, status: "running" }));
      assert.include(
        yield* coordinatorContext(sql, ProjectId.make("p"), run.threadId, "approval-required"),
        "projectQuestion true",
      );
      assert.include(
        yield* coordinatorContext(sql, ProjectId.make("p"), run.threadId, "approval-required"),
        "Own this system",
      );
      yield* sql`UPDATE project_ownership SET record=json_set(record,'$.topics.rows[0].kind','task')`;
      assert.include(
        yield* coordinatorContext(sql, ProjectId.make("p"), run.threadId, "approval-required"),
        "Deliver the assigned objective",
      );
      assert.isFalse(projectSupervisor(undefined, run.threadId));
      yield* sql`UPDATE orchestration_v2_projection_turn_items SET payload_json='{"messageId":"m","senderThreadId":"unrelated"}'`;
      assert.isUndefined(yield* topicNotice(sql, run));
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
