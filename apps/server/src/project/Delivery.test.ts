import { rankWorkers, type WorkerHost } from "./WorkerPlacement.ts";
import { assert, it } from "@effect/vitest";
import type {
  ProjectOwnership,
  OrchestratorMcpDelegateTaskInput,
  ThreadId,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { prepareDelivery, reserveReview, testScope, deliveryRules, budget } from "./Delivery.ts";
import { evaluateObjectives, releasedEdges } from "./ProjectObjectives.ts";
import { projectMetrics } from "./ProjectMetrics.ts";
import { projectWorkers } from "./ProjectQueue.ts";
import { projectHealth } from "./ProjectHealth.ts";

it("routes only to eligible hosts with matching OS and free capacity", () => {
  const host = {
    environmentId: "A",
    cpu: 20,
    memory: 12,
    providers: ["p"],
    platform: "darwin",
    pressure: [],
  } as unknown as WorkerHost;
  const hosts = [
    host,
    { ...host, cpu: 10 },
    { ...host, pressure: ["severe"] },
    { ...host, platform: "linux" },
    { ...host, providers: [] },
  ];
  assert.deepEqual(
    rankWorkers(hosts, "darwin").map((h) => h.cpu),
    [10, 20],
  );
});
const state = {
  owner: "p",
  capacity: { limit: 4, agents: "topics" },
  members: ["p"],
  logicalId: "p",
  coordinator: { threadId: "main", ready: true },
  plans: [
    {
      id: "child",
      coordinator: "main",
      status: "created",
      approval: { revision: 1 },
      milestones: ["a"],
    },
  ],
  topics: { rows: [{ id: "a", kind: "task", dependsOn: [] }] },
  objectives: [{ id: "a", revision: 1, accepted: true }],
} as unknown as ProjectOwnership;
it("keeps hard edges and invalidates milestone releases on reopen", () => {
  const graph = {
    ...state,
    topics: {
      rows: [
        { id: "a", kind: "task", dependsOn: [] },
        { id: "child", kind: "task", dependsOn: ["a"] },
        { id: "hard", kind: "task", dependsOn: ["a"] },
        { id: "advisory", kind: "task", dependsOn: [] },
      ],
    },
  } as unknown as ProjectOwnership;
  const run = (s: ProjectOwnership) =>
    evaluateObjectives(
      s,
      ["a", "child", "hard", "advisory"].map((id) => ({
        id,
        status: id === "a" ? "running" : null,
        run: null,
        issues: [],
        archived: false,
      })),
    )
      .filter((t) => t.ready)
      .map((t) => t.id);
  assert.deepEqual(run(graph), ["child", "advisory"]);
  assert.deepEqual(run({ ...graph, objectives: [] }), ["advisory"]);
  assert.deepEqual([...releasedEdges(state, "child")], ["a"]);
  assert.equal(releasedEdges(state, "unapproved").size, 0);
  assert.equal(releasedEdges({ ...state, objectives: [] }, "child").size, 0);
});
it("defaults to balanced and expands testing for sensitive paths and production", () => {
  assert.include(deliveryRules(state), "balanced");
  assert.deepEqual(budget, { rapid: 0, balanced: 1, production: 2 });
  assert.include(testScope(["src/render.ts"], false), "render");
  assert.include(testScope(["src/render.ts"], true), "full");
  assert.include(testScope(["src\\auth\\user.ts"], false), "full");
});
it.effect(
  "reserves a milestone once, permits one evidenced exception and tracks project work",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE orchestration_v2_projection_subagents(thread_id TEXT,status TEXT,payload_json TEXT)`;
      yield* sql`CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT,project_id TEXT,deleted_at TEXT,archived_at TEXT)`;
      yield* sql`CREATE TABLE orchestration_v2_projection_turn_items(thread_id TEXT,run_id TEXT,type TEXT,payload_json TEXT,updated_at TEXT)`;
      yield* sql`CREATE TABLE orchestration_v2_projection_runs(thread_id TEXT,run_id TEXT,requested_at TEXT,completed_at TEXT,status TEXT,payload_json TEXT)`;
      yield* sql`CREATE TABLE orchestration_command_receipts(command_id TEXT)`;
      yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES('a','p',NULL,NULL)`;
      yield* sql`INSERT INTO orchestration_v2_projection_runs VALUES('a','r','2026-01-01T00:00:00Z','2026-01-01T00:05:00Z','completed','{}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_turn_items VALUES('a','r','file_change','{"fileName":"src/trees.ts"}','2026-01-01T00:01:00Z')`;
      const input = {
        task: "verify",
        role: "review",
        reviewOf: "a",
      } as OrchestratorMcpDelegateTaskInput;
      const delivery = yield* prepareDelivery(sql, state, "main" as ThreadId, input);
      assert.include(delivery.instructions, "trees");
      const reserve = (reason?: string) =>
        reserveReview(sql, state, delivery, {
          ...input,
          ...(reason ? { reviewReason: reason } : {}),
        });
      const release = yield* reserve();
      assert.isTrue(yield* Effect.isFailure(reserve()));
      yield* release;
      const record = () =>
        sql`INSERT INTO orchestration_v2_projection_subagents VALUES('a','completed',${JSON.stringify({ reviewKey: delivery.reviewKey, remoteChild: {} })})`;
      yield* record();
      assert.isTrue(yield* Effect.isFailure(reserve()));
      const end = yield* reserve("Regression in forest rendering");
      yield* end;
      assert.deepEqual(yield* projectMetrics(sql, state, Date.now()), {
        runs: 1,
        agentMinutes: 5,
        workers: 1,
        remote: 1,
        reviews: 1,
        compactions: 0,
      });
      yield* record();
      assert.isTrue(yield* Effect.isFailure(reserve("Again")));
      yield* sql`UPDATE orchestration_v2_projection_runs SET status='running',completed_at=NULL`;
      const health = (minutes: number) =>
        projectHealth(
          sql,
          state,
          [
            { id: "main", status: "completed", issues: [] },
            { id: "a", status: "running", issues: ["In progress"] },
          ] as unknown as Parameters<typeof projectHealth>[2],
          Date.parse("2026-01-01T00:00:00Z") + minutes * 60000,
        );
      assert.equal((yield* health(10))?.status, "Working");
      assert.isTrue((yield* health(25))?.recover);
      yield* sql`UPDATE orchestration_v2_projection_turn_items SET updated_at='2026-01-01T00:24:00Z'`;
      assert.equal((yield* health(25))?.status, "Working");
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect(
  "projects only registered remote work, keeps latest follow-ups and excludes private prompts",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT,project_id TEXT,deleted_at TEXT,archived_at TEXT)`;
      yield* sql`CREATE TABLE orchestration_v2_projection_subagents(thread_id TEXT,started_at TEXT,updated_at TEXT,status TEXT,payload_json TEXT)`;
      yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES ('main','p',NULL,NULL),('unrelated','other',NULL,NULL)`;
      const payload = JSON.stringify({
        prompt: "private",
        remoteChild: {
          environmentId: "mac",
          threadId: "peer",
          label: "Mac",
          topicId: "a",
          title: "Verify",
        },
      });
      yield* sql`INSERT INTO orchestration_v2_projection_subagents VALUES ('main','01','01','completed',${payload}),('main','02','03','running',${payload}),('unrelated','03','04','failed',${payload})`;
      assert.deepEqual<unknown>(yield* projectWorkers(sql, state), [
        {
          parent: "main",
          environmentId: "mac",
          threadId: "peer",
          topic: "a",
          label: "Mac",
          title: "Verify",
          status: "running",
          updatedAt: "03",
        },
      ]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
