import { agentPreset, effectiveWorkerLimit } from "@t3tools/shared/projectCoordinator";
import { approvalNotice } from "./TopicDelivery.ts";
import { coordinatorTopics } from "./CoordinatorTopics.ts";
import * as Schema from "effect/Schema";
import {
  initialMode,
  permissionDescendants,
  checkCapacity,
  checkAgent,
  admission,
  checkUnmanagedTarget,
} from "./ProjectCapacity.ts";
import { checkPrerequisites } from "./PlanDelegation.ts";
import { prepareQuestion } from "./ParentQuestion.ts";
import { permissionTree, restrictionPlan } from "@t3tools/shared/permissionTree";
import {
  ThreadId,
  type TopicEdit,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type OrchestrationV2ServerCommand,
} from "@t3tools/contracts";
import * as Stream from "effect/Stream";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, type ProjectOwnershipChange } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import safetyMigration from "../persistence/Migrations/178_ProjectSafety.ts";
import decisionGuard from "../persistence/Migrations/177_ProjectDecisionGuard.ts";
import questionsMigration from "../persistence/Migrations/176_ProjectQuestions.ts";
import journalMigration from "../persistence/Migrations/175_ProjectJournal.ts";
import migrate from "../persistence/Migrations/173_ProjectOwnership.ts";
import { makeProjectOwnership } from "./ProjectOwnership.ts";

const encodeFixture = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const registry = EnvironmentId.make("gaming");
const remote = EnvironmentId.make("mac");
const home = ProjectId.make("mobile");
const member = ProjectId.make("web");
const other = ProjectId.make("other");
const directory = (environmentId = registry, homeProjectId = home) =>
  Effect.succeed({
    dashboardDirectory: {
      version: 1 as const,
      revision: 1,
      projects: [{ homeProjectId, members: [{ environmentId, projectId: member }] }],
    },
  });
const register: ProjectOwnershipChange = {
  registry,
  requestId: "first",
  projectId: home,
  logicalId: null,
  action: "register",
  destination: null,
  directoryRevision: 1,
  revision: 0,
};
const setup = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* migrate;
  yield* safetyMigration;
  yield* questionsMigration;
  yield* journalMigration;
  yield* sql`CREATE TABLE projection_projects(project_id TEXT PRIMARY KEY,deleted_at TEXT,archived_at TEXT)`;
  yield* sql`INSERT INTO projection_projects(project_id) VALUES(${home}),(${member}),(${other})`;
  return sql;
});
it.effect("serializes competing registrations, rejects overlap and rolls back partial claims", () =>
  Effect.gen(function* () {
    const sql = yield* setup;
    const service = makeProjectOwnership(sql, registry, directory());
    const results = yield* Effect.forEach(
      [register, { ...register, requestId: "second" }],
      (input) => Effect.result(service.change(input)),
      { concurrency: "unbounded" },
    );
    assert.equal(results.filter((r) => r._tag === "Success").length, 1);
    const overlap = makeProjectOwnership(sql, registry, directory(registry, other));
    yield* Effect.flip(overlap.change({ ...register, requestId: "overlap", projectId: other }));
    assert.isNull(yield* service.read(other));
    assert.deepEqual(yield* service.read(member), yield* service.read(home));
    assert.lengthOf(yield* sql`SELECT logical_id FROM project_ownership`, 1);
    const state = (yield* service.read(home))!;
    const approve = service.integrationAudit(
      home,
      state.logicalId,
      state.revision,
      { actor: "tester", device: "client" },
      "req",
      "topic",
      { target: "main", head: "old", incoming: "new" },
    );
    const sequence = yield* approve;
    yield* Effect.flip(approve);
    assert.lengthOf(
      yield* service.integrationPending(state.logicalId, "topic", home, "main", "old"),
      0,
    );
    assert.lengthOf(
      yield* service.integrationPending(state.logicalId, "topic", home, "main", "new"),
      1,
    );
    yield* sql`UPDATE project_ownership SET revision=revision+1,record=json_set(record,'$.revision',revision+1)`;
    yield* service.integrationResult(sequence, "verified");
    yield* Effect.flip(service.integrationResult(sequence, "unconfirmed"));
    assert.lengthOf(
      yield* service.integrationPending(state.logicalId, "topic", home, "main", "new"),
      0,
    );
    assert.equal(
      (yield* sql`SELECT actor FROM project_safety WHERE sequence=${sequence}`)[0]?.actor,
      "tester",
    );
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
it.effect(
  "fails closed for remote claims, wrong registry, stale directory or archived workspace",
  () =>
    Effect.gen(function* () {
      const sql = yield* setup;
      const service = makeProjectOwnership(sql, registry, directory());
      yield* Effect.flip(makeProjectOwnership(sql, registry, directory(remote)).change(register));
      yield* Effect.flip(service.change({ ...register, registry: remote }));
      yield* Effect.flip(service.change({ ...register, directoryRevision: 0 }));
      yield* sql`UPDATE projection_projects SET archived_at='now' WHERE project_id=${member}`;
      yield* Effect.flip(service.change(register));
      assert.isNull(yield* service.read(home));
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
it.effect(
  "reopens pending transfers, reconciles lost replies and guards confirmation and cancellation",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const filename = path.join(yield* fs.makeTempDirectoryScoped(), "registry.sqlite");
      const pending = yield* Effect.gen(function* () {
        const sql = yield* setup;
        const service = makeProjectOwnership(sql, registry, directory());
        const first = yield* service.change(register);
        assert.deepEqual(yield* service.change(register), first);
        yield* Effect.flip(service.change({ ...register, action: "cancel" }));
        return yield* service.change({
          ...register,
          logicalId: first.logicalId,
          revision: 1,
          requestId: "prepare",
          action: "prepare",
          destination: member,
        });
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename })), Effect.scoped);
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const service = makeProjectOwnership(sql, registry, directory());
        assert.deepEqual(yield* service.read(member), pending);
        yield* Effect.flip(makeProjectOwnership(sql, remote, directory()).read(home));
        const accept = {
          ...register,
          logicalId: pending.logicalId,
          revision: 2,
          action: "confirm" as const,
          requestId: "accept",
          projectId: member,
        };
        yield* Effect.flip(service.change({ ...accept, projectId: home }));
        yield* Effect.flip(service.change({ ...accept, action: "cancel" }));
        const accepted = yield* service.change(accept);
        assert.equal(accepted.owner, member);
        assert.isNull(accepted.pending);
        yield* Effect.flip(service.change({ ...accept, requestId: "stale" }));
        yield* service.change({
          ...accept,
          revision: 3,
          requestId: "back",
          action: "prepare",
          destination: home,
        });
        const cancelled = yield* makeProjectOwnership(sql, registry, Effect.succeed({})).change({
          ...accept,
          revision: 4,
          requestId: "cancel",
          action: "cancel",
        });
        assert.equal(cancelled.owner, member);
        assert.isNull(cancelled.pending);
        assert.deepEqual(yield* service.change(accept), accepted);
        assert.deepEqual(yield* service.read(home), cancelled);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename })));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "releases and re-enrolls local members without changing identity or taking remote claims",
  () =>
    Effect.gen(function* () {
      const sql = yield* setup;
      const local = makeProjectOwnership(sql, registry, directory());
      const first = yield* local.change(register);
      const update = {
        ...register,
        logicalId: first.logicalId,
        revision: 1,
        requestId: "release",
        action: "membership" as const,
      };
      const changed = makeProjectOwnership(sql, registry, directory(remote));
      const released = yield* changed.change(update);
      assert.deepEqual(released.members, [home]);
      assert.isNull(yield* local.read(member));
      yield* Effect.flip(changed.change({ ...update, requestId: "stale" }));
      const restored = yield* local.change({ ...update, requestId: "restore", revision: 2 });
      assert.equal(restored.logicalId, first.logicalId);
      assert.deepEqual(yield* local.read(member), restored);
      const pending = yield* local.change({
        ...update,
        requestId: "transfer",
        revision: 3,
        action: "prepare",
        destination: member,
      });
      yield* Effect.flip(
        changed.change({ ...update, requestId: "pending", revision: pending.revision }),
      );
      yield* local.change({
        ...update,
        requestId: "approve",
        revision: 4,
        action: "confirm",
        projectId: member,
      });
      yield* Effect.flip(
        changed.change({ ...update, requestId: "remove-owner", projectId: member, revision: 5 }),
      );
      assert.equal((yield* local.read(member))?.owner, member);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
it.effect(
  "two disconnected registries reserve independently, retries converge and deliberate repeats coexist",
  () =>
    Effect.gen(function* () {
      const simulate = (device: EnvironmentId) =>
        Effect.gen(function* () {
          const sql = yield* setup;
          const local = makeProjectOwnership(sql, device, directory(device));
          const input = {
            ...register,
            action: "reserve" as const,
            registry: device,
            independent: {
              baseCommit: "a".repeat(40),
              source: "source",
              instanceId: ProviderInstanceId.make("example"),
              model: "demo",
            },
          };
          yield* Effect.flip(local.change({ ...input, projectId: member, requestId: "non-home" }));
          const first = yield* local.change(input);
          assert.deepEqual(yield* local.change(input), first);
          assert.equal(first.reservations?.[0]?.start?.baseCommit, input.independent.baseCommit);
          assert.isDefined(first.reservations?.[0]?.threadId);
          yield* Effect.flip(
            local.change({
              ...input,
              independent: { ...input.independent, baseCommit: "b".repeat(40) },
            }),
          );
          const second = yield* local.change({
            ...input,
            logicalId: first.logicalId,
            revision: 1,
            requestId: "another",
          });
          assert.lengthOf(second.reservations ?? [], 2);
          assert.deepEqual(yield* local.read(home), second);
          yield* Effect.flip(
            local.change({
              ...input,
              requestId: "wrong-host",
              registry: device === registry ? remote : registry,
            }),
          );
          return second;
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" })));
      const [a, b] = yield* Effect.all([simulate(registry), simulate(remote)], {
        concurrency: "unbounded",
      });
      assert.notEqual(a.logicalId, b.logicalId);
      assert.equal(
        new Set([...(a.reservations ?? []), ...(b.reservations ?? [])].map((r) => r.branch)).size,
        4,
      );
    }),
);

it.effect(
  "initial registration is retryable and only unused standalone claims can be released",
  () =>
    Effect.gen(function* () {
      const sql = yield* setup;
      const local = makeProjectOwnership(sql, registry, directory());
      const init = { ...register, action: "initialize" as const };
      const created = yield* local.change(init);
      assert.deepEqual(created.members, [home]);
      assert.deepEqual(yield* local.change(init), created);
      const release = {
        ...register,
        logicalId: created.logicalId,
        revision: 1,
        action: "release" as const,
        requestId: "release",
      };
      yield* local.change(release);
      assert.isNull(yield* local.read(home));
      const active = yield* local.change({ ...register, action: "reserve", requestId: "branch" });
      yield* Effect.flip(
        local.change({ ...release, logicalId: active.logicalId, requestId: "blocked" }),
      );
      assert.deepEqual(yield* local.read(home), active);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("pushes changes to a different session and snapshots current state on reconnect", () =>
  Effect.gen(function* () {
    const sql = yield* setup;
    const writer = makeProjectOwnership(sql, registry, directory());
    const reader = makeProjectOwnership(sql, registry, directory());
    const seen = yield* reader.watch(member).pipe(
      Stream.take(3),
      Stream.tap((state) =>
        Effect.gen(function* () {
          if (state === null) yield* writer.change(register);
          else if (state.revision === 1)
            yield* writer.change({
              ...register,
              action: "reserve",
              logicalId: state.logicalId,
              revision: 1,
              requestId: "more",
            });
        }),
      ),
      Stream.runCollect,
    );
    assert.deepEqual(
      seen.map((v) => v?.revision ?? 0),
      [0, 1, 2],
    );
    const fresh = yield* reader.watch(member).pipe(Stream.take(1), Stream.runCollect);
    assert.deepEqual(fresh, [seen[2]]);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

const provider: ServerProvider = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  status: "ready",
  version: null,
  auth: { status: "authenticated" },
  checkedAt: "1970-01-01T00:00:00.000Z",
  models: [
    {
      slug: "demo",
      name: "Demo",
      isCustom: false,
      capabilities: {
        optionDescriptors: [
          {
            id: "reasoningEffort",
            type: "select",
            label: "Reasoning",
            options: [{ id: "medium", label: "Medium" }],
          },
        ],
      },
    },
  ],
  skills: [],
  slashCommands: [],
};
const activateInput = {
  registry,
  projectId: home,
  instanceId: provider.instanceId,
  model: "demo",
  effort: "medium",
  automaticSummary: true,
  revision: 1,
};
it.effect("validates role defaults on the owner and captures the model once per proposal", () =>
  Effect.gen(function* () {
    const sql = yield* setup;
    const service = makeProjectOwnership(sql, registry, directory());
    const { logicalId } = yield* service.change(register);
    const state = yield* service.activate(
      { ...activateInput, logicalId },
      Effect.succeed([provider]),
      () => Effect.void,
    );
    const settings = agentPreset("economy");
    const topic = {
      model: {
        instanceId: provider.instanceId,
        model: "demo",
        options: [{ id: "bad", value: true }],
      },
      effort: "medium" as const,
    };
    const base = { logicalId, projectId: home, registry, revision: state.revision };
    const configure = (model: string) =>
      service.plan(
        {
          ...base,
          operation: {
            type: "agentSettings",
            settings: { ...settings, topic: { ...topic, model: { ...topic.model, model } } },
          },
        },
        () => Effect.die("dispatch"),
        undefined,
        { actor: "owner", device: "pc" },
        undefined,
        undefined,
        undefined,
        Effect.succeed([provider]),
      );
    yield* Effect.flip(configure("missing"));
    const saved = yield* configure("demo");
    assert.equal(effectiveWorkerLimit(saved), 1);
    assert.equal((yield* service.read(home))?.agentSettings?.profile, "economy");
    yield* Effect.flip(configure("demo"));
    const proposed = yield* service.plan(
      {
        ...base,
        revision: saved.revision,
        operation: {
          type: "propose",
          draft: { title: "Agent tests", objective: "verify", kind: "task", priority: 3 },
        },
      },
      () => Effect.die("dispatch"),
    );
    assert.deepEqual(proposed.plans?.[0]?.modelSelection.options, [
      { id: "reasoningEffort", value: "medium" },
    ]);
    assert.equal(proposed.plans?.[0]?.status, "proposed");
    const automatic = yield* service.plan(
      {
        ...base,
        revision: proposed.revision,
        operation: {
          type: "agentSettings",
          settings: {
            ...settings,
            individualApprovals: true,
            topic: { model: null, auto: true, effort: "medium" },
          },
        },
      },
      () => Effect.die("dispatch"),
      undefined,
      { actor: "owner", device: "pc" },
      undefined,
      undefined,
      undefined,
      Effect.succeed([provider]),
    );
    const proposeAuto = (model?: string) =>
      coordinatorTopics(
        sql,
        registry,
        home,
        automatic.coordinator!.threadId,
        {
          action: "propose",
          title: "Auto topic",
          objective: "test rendering",
          priority: 3,
          kind: "task",
          ...(model
            ? {
                autoTarget: {
                  model,
                  providerInstanceId: provider.instanceId,
                  reason: "Supports required tools",
                },
              }
            : {}),
        },
        () => Effect.die("dispatch"),
        Effect.succeed([provider]),
      );
    yield* Effect.flip(proposeAuto());
    yield* Effect.flip(proposeAuto("missing"));
    yield* proposeAuto("demo");
    const result = (yield* service.read(home))?.plans?.at(-1);
    assert.equal(result?.modelReason, "Supports required tools");
    assert.equal(result?.modelSelection.model, "demo");
    assert.equal(result?.status, "proposed");
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
it.effect.each(["auto", "approval-required"] as const)(
  "Pilot activates %s with inherited worker permissions",
  (mode) =>
    Effect.gen(function* () {
      const sql = yield* setup;
      const service = makeProjectOwnership(sql, registry, directory(), undefined, true);
      const { logicalId } = yield* service.change(register);
      const result = yield* service.activate(
        { ...activateInput, logicalId, ...(mode === "auto" ? {} : { runtimeMode: mode }) },
        Effect.succeed([provider]),
        (command) => Effect.sync(() => assert.equal(command.runtimeMode, mode)),
      );
      assert.equal(result.coordinator?.runtimeMode, mode);
      assert.equal(initialMode(result, mode), mode);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("resumes a lost thread creation reply with a single stable supervised binding", () =>
  Effect.gen(function* () {
    const sql = yield* setup;
    const service = makeProjectOwnership(sql, registry, directory());
    const { logicalId } = yield* service.change(register);
    const input = { ...activateInput, logicalId };
    const commands: Extract<OrchestrationV2ServerCommand, { type: "thread.create" }>[] = [];
    const catalog = Effect.succeed([provider]);
    yield* Effect.flip(
      service.activate(input, catalog, (c) => {
        commands.push(c);
        return Effect.fail("connection lost");
      }),
    );
    const pending = yield* service.read(member);
    assert.equal(pending?.coordinator?.ready, false);
    const restarted = makeProjectOwnership(sql, registry, directory());
    const ready = yield* restarted.activate(input, catalog, (c) =>
      Effect.sync(() => commands.push(c)),
    );
    assert.isTrue(ready.coordinator?.ready);
    assert.deepEqual(commands[0], commands[1]);
    assert.equal(commands[0]?.runtimeMode, "approval-required");
    assert.isUndefined(commands[0]?.initialMessage);
    assert.deepEqual(
      ready,
      yield* restarted.activate(input, catalog, () => Effect.die("already bound")),
    );
    assert.deepEqual(yield* restarted.read(member), ready);
    yield* Effect.flip(
      restarted.change({
        ...register,
        logicalId,
        revision: ready.revision,
        requestId: "handoff",
        action: "prepare",
        destination: member,
      }),
    );
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
it.effect(
  "requires current owner, supported reasoning, authenticated provider and supervised runtime",
  () =>
    Effect.gen(function* () {
      const sql = yield* setup;
      const service = makeProjectOwnership(sql, registry, directory());
      const { logicalId } = yield* service.change(register);
      const input = { ...activateInput, logicalId };
      const never = () => Effect.die("invalid setup must not dispatch");
      for (const patch of [
        { registry: remote },
        { revision: 0 },
        { projectId: member },
        { logicalId: "different" },
        { effort: "unknown" },
        { model: "missing" },
      ]) {
        yield* Effect.flip(
          service.activate({ ...input, ...patch }, Effect.succeed([provider]), never),
        );
      }
      for (const item of [
        { ...provider, enabled: false },
        { ...provider, auth: { status: "unauthenticated" as const } },
        { ...provider, supportedRuntimeModes: ["full-access" as const] },
      ]) {
        yield* Effect.flip(service.activate(input, Effect.succeed([item]), never));
      }
      assert.isUndefined((yield* service.read(home))?.coordinator);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
it.effect(
  "concurrent setup requests converge and competing preferences do not overwrite the winner",
  () =>
    Effect.gen(function* () {
      const sql = yield* setup;
      const service = makeProjectOwnership(sql, registry, directory());
      const { logicalId } = yield* service.change(register);
      const input = { ...activateInput, logicalId };
      const catalog = Effect.succeed([provider]);
      const ids = new Set<string>();
      const start = service.activate(input, catalog, (c) => Effect.sync(() => ids.add(c.threadId)));
      const [a, b] = yield* Effect.all([start, start], { concurrency: "unbounded" });
      assert.equal(ids.size, 1);
      assert.deepEqual(a, b);
      yield* Effect.flip(
        service.activate({ ...input, automaticSummary: false }, catalog, () =>
          Effect.die("conflicting options"),
        ),
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("respects Claude effort and fast-mode limits when saving the binding", () =>
  Effect.gen(function* () {
    const sql = yield* setup;
    const service = makeProjectOwnership(sql, registry, directory());
    const { logicalId } = yield* service.change(register);
    const driver = {
      ...provider,
      driver: ProviderDriverKind.make("claudeAgent"),
      instanceId: ProviderInstanceId.make("claudeAgent"),
    };
    const catalog = Effect.succeed([driver]);
    const input = { ...activateInput, logicalId, instanceId: driver.instanceId };
    yield* Effect.flip(
      service.activate({ ...input, effort: null }, catalog, () => Effect.die("missing effort")),
    );
    const state = yield* service.activate(input, catalog, () => Effect.void);
    assert.deepEqual(state.coordinator?.modelSelection.options, [
      { id: "reasoningEffort", value: "medium" },
      { id: "fastMode", value: false },
      { id: "ultracode", value: false },
    ]);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect.each(["approval-required", "auto-accept-edits", "auto", "full-access"] as const)(
  "honors supported coordinator permission mode %s",
  (mode) =>
    Effect.gen(function* () {
      const sql = yield* setup;
      const service = makeProjectOwnership(sql, registry, directory());
      const { logicalId } = yield* service.change(register);
      const catalog = Effect.succeed([{ ...provider, supportedRuntimeModes: [mode] }]);
      const input = { ...activateInput, logicalId, runtimeMode: mode };
      const result = yield* service.activate(input, catalog, (command) =>
        Effect.sync(() => assert.equal(command.runtimeMode, mode)),
      );
      assert.equal(result.coordinator?.runtimeMode, mode);
      const other = mode === "full-access" ? "approval-required" : "full-access";
      yield* Effect.flip(
        service.activate({ ...input, runtimeMode: other }, Effect.succeed([provider]), () =>
          Effect.die("stale permission overwrite"),
        ),
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("keeps the last successful summary after competing refreshes and restart", () =>
  Effect.gen(function* () {
    const sql = yield* setup;
    const service = makeProjectOwnership(sql, registry, directory());
    const { logicalId } = yield* service.change(register);
    const state = yield* service.activate(
      { ...activateInput, logicalId },
      Effect.succeed([provider]),
      () => Effect.void,
    );
    const binding = state.coordinator!;
    const entry = {
      version: 1,
      sourceSequence: 8,
      generatedAt: "2026-12-20T12:00:00Z",
      sourceIds: ["a"],
      threadId: binding.threadId,
      modelSelection: binding.modelSelection,
      summary: "Goal",
      direction: "Direction",
      plan: "Plan",
      decisions: "",
      questions: "",
    };
    const saved = yield* service.publish(state, entry);
    yield* Effect.flip(service.publish(state, { ...entry, summary: "Stale" }));
    const restarted = makeProjectOwnership(sql, registry, directory());
    assert.deepEqual((yield* restarted.read(home))?.knowledge, [entry]);
    yield* restarted.publish(saved, {
      ...entry,
      version: 2,
      summary: "Corrected",
      sourceIds: ["b"],
    });
    assert.deepEqual(
      (yield* service.read(home))?.knowledge?.map((k) => k.summary),
      ["Goal", "Corrected"],
    );
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("keeps topic moves atomic, scoped and independent of the original parent", () =>
  Effect.gen(function* () {
    const sql = yield* setup;
    yield* sql`CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT PRIMARY KEY,project_id TEXT,payload_json TEXT)`;
    const service = makeProjectOwnership(sql, registry, directory());
    const registered = yield* service.change(register);
    const [a, b, x, y, z] = ["a", "b", "x", "y", "z"].map((id) => ThreadId.make(id)) as [
      ThreadId,
      ThreadId,
      ThreadId,
      ThreadId,
      ThreadId,
    ];
    for (const id of [a, b, x, y, z])
      yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES(${id},${id === z ? other : home},${JSON.stringify(id === x ? { lineage: { relationshipToParent: "subagent", parentThreadId: a } } : id === y ? { pendingRestriction: {} } : {})})`;
    yield* sql`CREATE TABLE orchestration_v2_projection_runs(thread_id TEXT,status TEXT)`;
    yield* sql`CREATE TABLE orchestration_v2_projection_runtime_requests(thread_id TEXT,status TEXT)`;
    yield* sql`INSERT INTO orchestration_v2_projection_runs VALUES(${x},'running')`;
    yield* sql`INSERT INTO orchestration_v2_projection_runtime_requests VALUES(${x},'pending')`;
    const snapshot = sql`SELECT t.payload_json,r.status AS run,q.status AS approval FROM orchestration_v2_projection_threads t JOIN orchestration_v2_projection_runs r USING(thread_id) JOIN orchestration_v2_projection_runtime_requests q USING(thread_id) WHERE t.thread_id=${x}`;
    const active = yield* snapshot;
    assert.equal(active.length, 1);
    let serial = 0;
    const change = (revision: number, edit: TopicEdit) =>
      service.change({
        ...register,
        logicalId: registered.logicalId,
        requestId: "topic-" + ++serial,
        revision,
        action: "topics",
        edit,
      });
    const define = (id: ThreadId): TopicEdit => ({
      type: "define",
      id,
      kind: "persistent",
      priority: 2,
    });
    yield* Effect.flip(change(1, define(z)));
    yield* change(1, define(a));
    yield* change(2, define(b));
    yield* change(3, define(y));
    const move = { type: "move", ids: [x], parent: b, choice: "keep" } as const;
    const kept = yield* change(4, move);
    assert.equal(kept.topics?.rows.find((r) => r.id === x)?.supervisor, a);
    yield* Effect.flip(change(4, move));
    yield* Effect.flip(change(5, { ...move, parent: y, choice: "transfer" }));
    yield* Effect.flip(change(5, { ...move, ids: [x, z] }));
    const transfer = {
      ...register,
      logicalId: registered.logicalId,
      requestId: "transfer-one",
      revision: 5,
      action: "topics",
      edit: { ...move, choice: "transfer" },
    } as const;
    const transferred = yield* service.change(transfer, {
      actor: "operator",
      device: "workstation",
    });
    const retry = yield* makeProjectOwnership(sql, registry, directory()).change(transfer);
    assert.deepEqual(retry, transferred);
    assert.deepEqual(retry.topics?.journal.at(-1)?.handoffs, [
      { threadId: x, origin: a, previous: a, next: b, previousGroup: b, nextGroup: b },
    ]);
    assert.equal(retry.topics?.journal.at(-1)?.actor, "operator");
    assert.equal(transferred.topics?.rows.find((r) => r.id === x)?.supervisor, b);
    assert.deepEqual(yield* snapshot, active);
    yield* sql`DELETE FROM project_journal`;
    yield* questionsMigration;
    yield* journalMigration;
    const ref = { registry, logicalId: registered.logicalId, projectId: home };
    const operator = { actor: "desktop", device: "abc" };
    const note = {
      ...ref,
      operation: { type: "post", id: "one", threadId: x, revision: 6, text: "Review tests" },
    } as const;
    const [posted] = yield* service.journal(note, operator);
    assert.equal(posted?.recipient, b);
    assert.equal(posted?.route, transfer.requestId);
    yield* Effect.flip(
      service.journal({ ...note, operation: { ...note.operation, text: "different" } }, operator),
    );
    yield* Effect.flip(service.journal({ ...note, registry: remote }, operator));
    const undone = yield* change(6, { type: "undo" });
    const reopened = makeProjectOwnership(sql, registry, directory());
    const [same] = yield* reopened.journal(note, operator);
    assert.deepEqual(same, posted);
    assert.deepEqual(
      (yield* reopened.journal({ ...note, projectId: member }, operator))[0],
      posted,
    );
    yield* Effect.flip(
      reopened.journal(
        { ...note, projectId: member, operation: { ...note.operation, id: "new" } },
        operator,
      ),
    );
    const ack = {
      ...ref,
      operation: { type: "acknowledge", id: "read", messageId: "one", expected: posted!.sequence },
    } as const;
    yield* Effect.flip(
      reopened.journal({ ...ref, operation: { ...ack.operation, type: "complete" } }, operator),
    );
    const [received] = yield* reopened.journal(ack, operator);
    assert.equal(received?.recipient, b);
    yield* Effect.flip(
      reopened.journal({ ...ref, operation: { ...ack.operation, id: "another" } }, operator),
    );
    const done = {
      ...ref,
      operation: { ...ack.operation, id: "done", type: "complete", expected: received!.sequence },
    } as const;
    yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json='{"pendingRestriction":{}}' WHERE thread_id=${b}`;
    yield* Effect.flip(reopened.journal(done, operator));
    yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json='{}' WHERE thread_id=${b}`;
    yield* reopened.journal(done, operator);
    const page = yield* reopened.journal({ ...ref, operation: { type: "list" } }, operator);
    assert.deepEqual(
      page.map((e) => e.kind),
      ["complete", "acknowledge", "handoff", "post", "handoff"],
    );
    assert.deepEqual(
      (yield* reopened.journal(
        { ...ref, operation: { type: "list", before: posted!.sequence } },
        operator,
      )).map((e) => e.kind),
      ["handoff"],
    );
    assert.equal(page.at(-1)?.handoff?.previous, a);
    assert.deepEqual(yield* snapshot, active);
    const [open] = yield* reopened.journal(
      { ...note, operation: { ...note.operation, id: "second", revision: 7 } },
      operator,
    );
    yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json='{"permissionRevision":1}' WHERE thread_id=${a}`;
    const pending = {
      ...ack.operation,
      id: "stale",
      messageId: "second",
      expected: open!.sequence,
    };
    yield* Effect.flip(reopened.journal({ ...ref, operation: pending }, operator));
    const withdraw = {
      ...pending,
      type: "withdraw",
      id: "withdraw",
      reason: "Changed policy",
    } as const;
    assert.equal(
      (yield* reopened.journal({ ...ref, operation: withdraw }, operator))[0]?.kind,
      "withdraw",
    );
    yield* Effect.flip(
      reopened.journal({ ...ref, operation: { ...withdraw, id: "duplicate" } }, operator),
    );
    assert.deepEqual(undone.topics?.rows, kept.topics?.rows);
    yield* change(7, { ...move, ids: [a] });
    yield* Effect.flip(change(8, { ...move, ids: [b], parent: a }));
    yield* change(8, { type: "links", id: b, references: [], dependsOn: [a] });
    yield* Effect.flip(change(9, { type: "links", id: a, references: [], dependsOn: [b] }));
    assert.equal((yield* service.read(home))?.revision, 9);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect(
  "reads actual destinations and distinguishes attempts from steers, even after recovery",
  () =>
    Effect.gen(function* () {
      const sql = yield* setup;
      const service = makeProjectOwnership(sql, registry, directory());
      const registered = yield* service.change(register);
      const input = { projectId: home, registry, logicalId: registered.logicalId };
      yield* sql`CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT PRIMARY KEY,project_id TEXT,deleted_at TEXT,payload_json TEXT DEFAULT '{}')`;
      yield* sql`CREATE TABLE orchestration_v2_projection_messages(message_id TEXT PRIMARY KEY,thread_id TEXT,run_id TEXT,created_at TEXT,role TEXT,payload_json TEXT,node_id TEXT DEFAULT 'first')`;
      yield* sql`CREATE TABLE orchestration_v2_projection_runs(run_id TEXT PRIMARY KEY,thread_id TEXT,status TEXT,payload_json TEXT)`;
      yield* sql`CREATE TABLE orchestration_v2_projection_run_attempts(attempt_id TEXT PRIMARY KEY,thread_id TEXT,run_id TEXT,root_node_id TEXT,payload_json TEXT)`;
      yield* sql`CREATE TABLE orchestration_v2_projection_provider_turns(thread_id TEXT,run_attempt_id TEXT,payload_json TEXT)`;
      yield* sql`CREATE TABLE orchestration_v2_projection_turn_items(thread_id TEXT,run_id TEXT,node_id TEXT,type TEXT,ordinal INTEGER,turn_item_id TEXT,payload_json TEXT)`;
      yield* sql`INSERT INTO orchestration_v2_projection_turn_items VALUES('A','r','first','user_message',1,'original','{"messageId":"m1"}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_provider_turns VALUES('A','x','{"promptDropped":true}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,deleted_at) VALUES('A',${home},null),('B',${member},null),('C',${other},null)`;
      yield* sql`INSERT INTO orchestration_v2_projection_messages(message_id,thread_id,run_id,created_at,role,payload_json) VALUES
 ('m1','A','r','now','user','{"senderThreadId":"B"}'),('m2','A','r','now','user','{"senderThreadId":"B"}'),
 ('m3','A','r','now','user','{"senderThreadId":"C"}'),('m4','C','r','now','user','{"senderThreadId":"B"}'),
 ('m5','A','r','now','user','{"senderThreadId":"B","linkedSender":{}}'),('m6','A','r','now','user','{}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_runs VALUES('r','A','interrupted','{"userMessageId":"m1","permissionRevision":3}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_run_attempts VALUES('x','A','r','first','{"startedAt":"earlier"}')`;
      const rows = yield* service.exchanges(input);
      assert.deepEqual(
        rows.map((r) => r.id),
        ["m2", "m1"],
      );
      assert.equal(rows[0]?.status, null);
      assert.equal(rows[1]?.status, "interrupted");
      assert.equal(rows[1]?.providerTurnRecorded, false);
      yield* sql`INSERT INTO orchestration_v2_projection_run_attempts VALUES('y','A','r','first','{"startedAt":"now"}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_provider_turns VALUES('A','y','{}'),('A','y','{}')`;
      yield* sql`UPDATE orchestration_v2_projection_runs SET status='completed' WHERE run_id='r'`;
      const after = yield* makeProjectOwnership(sql, registry, directory()).exchanges({
        ...input,
        before: { at: "now", id: "m2" },
      });
      assert.equal(after.length, 1);
      assert.deepEqual(after[0], {
        id: "m1",
        sender: ThreadId.make("B"),
        recipient: ThreadId.make("A"),
        at: "now",
        run: "r",
        status: "completed",
        permissionRevision: 3,
        attempts: 2,
        providerTurnRecorded: true,
      });
      yield* sql`UPDATE orchestration_v2_projection_runs SET payload_json='{"userMessageId":"m2","permissionRevision":4}'`;
      yield* sql`UPDATE orchestration_v2_projection_messages SET node_id='restart' WHERE message_id='m2'`;
      yield* sql`INSERT INTO orchestration_v2_projection_run_attempts VALUES('z','A','r','restart','{}')`;
      const restarted = yield* service.exchanges(input);
      assert.deepEqual(
        restarted.map((e) => [e.id, e.attempts, e.providerTurnRecorded]),
        [
          ["m2", 0, false],
          ["m1", 2, true],
        ],
      );
      yield* Effect.flip(service.exchanges({ ...input, registry: remote }));
      yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at='now' WHERE thread_id='B'`;
      assert.deepEqual(yield* service.exchanges(input), []);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect(
  "limits reductions to the selected active execution family even after a supervisor move",
  () =>
    Effect.gen(function* () {
      const sql = yield* setup;
      const service = makeProjectOwnership(sql, registry, directory());
      const registered = yield* service.change(register);
      const request = { projectId: home, registry, logicalId: registered.logicalId, revision: 1 };
      yield* sql`CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT PRIMARY KEY,project_id TEXT,deleted_at TEXT,archived_at TEXT,title TEXT,runtime_mode TEXT,payload_json TEXT)`;
      const root = ThreadId.make("A"),
        child = ThreadId.make("B"),
        foreign = ThreadId.make("C");
      for (const [id, parent] of [
        ["A", null],
        ["B", "A"],
        ["C", null],
        ["D", "B"],
        ["E", "A"],
        ["F", "A"],
        ["G", "A"],
        ["H", "A"],
        ["I", "H"],
      ] as const) {
        const data = {
          permissionRevision: 3,
          ...(parent
            ? { lineage: { relationshipToParent: "subagent", parentThreadId: parent } }
            : {}),
          ...(id === "E"
            ? { pendingRestriction: {} }
            : id === "F"
              ? { creationSource: "provider" }
              : {}),
        };
        yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES(${id},${id === "G" ? other : home},null,${id === "H" ? "now" : null},${id},${id === "D" ? "approval-required" : "full-access"},${JSON.stringify(data)})`;
      }
      yield* service.change({
        ...register,
        ...request,
        requestId: "promote",
        action: "topics",
        edit: { type: "define", id: foreign, kind: "persistent", priority: 2 },
      });
      yield* service.change({
        ...register,
        ...request,
        revision: 2,
        requestId: "move",
        action: "topics",
        edit: { type: "move", ids: [child], parent: foreign, choice: "transfer" },
      });
      yield* Effect.flip(service.permissions(request));
      const rows = yield* service.permissions({ ...request, revision: 3 });
      assert.deepEqual(
        permissionTree(rows, root).map((t) => String(t.id)),
        ["A", "B", "E", "F", "H", "D", "I"],
      );
      assert.deepEqual(
        permissionTree(rows, foreign).map((t) => String(t.id)),
        ["C"],
      );
      assert.equal(rows.find((t) => t.id === child)?.supervisor, foreign);
      const all = new Set(rows.map((t) => t.id));
      assert.deepEqual(
        restrictionPlan(rows, root, all, "auto", false).map((t) => String(t.row.id)),
        ["A", "B", "I"],
      );
      assert.deepEqual(
        restrictionPlan(rows, root, all, "auto", true).map((t) => [
          String(t.row.id),
          t.reduce,
          t.hold,
        ]),
        [
          ["A", true, true],
          ["B", true, true],
          ["E", false, true],
          ["D", false, true],
          ["I", true, true],
        ],
      );
      assert.equal(
        restrictionPlan(rows, root, new Set([child]), "approval-required", false)[0]?.row.revision,
        3,
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("asks each parent before one human escalation and closes once across restarts", () =>
  Effect.gen(function* () {
    const sql = yield* setup;
    const service = makeProjectOwnership(sql, registry, directory());
    const { logicalId } = yield* service.change(register);
    const state = yield* service.activate(
      { ...activateInput, logicalId },
      Effect.succeed([provider]),
      () => Effect.void,
    );
    const root = state.coordinator!.threadId;
    const parent = ThreadId.make("parent"),
      child = ThreadId.make("child");
    yield* sql`CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT PRIMARY KEY,project_id TEXT,payload_json TEXT)`;
    for (const id of [root, parent, child])
      yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES(${id},${home},${JSON.stringify(id === child ? { lineage: { relationshipToParent: "subagent", parentThreadId: parent } } : {})})`;
    const ref = { registry, logicalId, projectId: home };
    assert.isTrue(
      yield* Effect.isFailure(
        prepareQuestion(sql, registry, home, child, root, "skip parent", "bad"),
      ),
    );
    const record = yield* prepareQuestion(
      sql,
      registry,
      home,
      child,
      parent,
      "which host?",
      "agent-q",
    );
    const [q] = yield* record;
    assert.equal(q?.recipient, parent);
    assert.equal(q?.origin, "host");
    assert.equal(q?.messageId, "agent-q");
    assert.equal((yield* record)[0]?.sequence, q?.sequence);
    const collision = yield* prepareQuestion(
      sql,
      registry,
      home,
      child,
      parent,
      "changed",
      "agent-q",
    );
    assert.isTrue(yield* Effect.isFailure(collision));
    assert.deepEqual(yield* record, [q]);
    const resolve = (
      caller: ThreadId,
      input: typeof import("./CoordinatorTopics.ts").GoalInput.Type,
    ) =>
      coordinatorTopics(sql, registry, home, caller, input, () =>
        Effect.die("must never dispatch work"),
      );
    const mine = yield* resolve(parent, { action: "questions" });
    assert.deepEqual("questions" in mine && mine.questions?.map((item) => item.expected), [
      q!.sequence,
    ]);
    const hidden = yield* resolve(root, { action: "questions" });
    assert.deepEqual("questions" in hidden && hidden.questions, []);
    const close = {
      action: "dismiss",
      messageId: q!.messageId,
      expected: q!.sequence,
      reason: "superseded by the merged fix",
    } as const;
    yield* Effect.flip(resolve(root, close));
    yield* Effect.flip(resolve(child, close));
    yield* Effect.flip(resolve(parent, { ...close, reason: " " }));
    yield* Effect.flip(resolve(parent, { ...close, expected: q!.sequence + 1 }));
    const closed = yield* resolve(parent, close);
    assert.deepEqual(closed, { goals: [], recorded: "dismiss" });
    assert.deepEqual(yield* resolve(parent, close), closed);
    yield* Effect.flip(resolve(parent, { ...close, action: "answer" }));
    const another = yield* prepareQuestion(
      sql,
      registry,
      home,
      child,
      parent,
      "review status?",
      "second-agent",
    );
    const [second] = yield* another;
    const escalate = {
      action: "escalate",
      messageId: second!.messageId,
      expected: second!.sequence,
      reason: "review requested",
    } as const;
    yield* resolve(parent, escalate);
    const forwarded = yield* resolve(root, { action: "questions" });
    assert.isTrue("questions" in forwarded);
    if ("questions" in forwarded) {
      const answer = {
        ...escalate,
        action: "answer",
        expected: forwarded.questions![0]!.expected,
        reason: "review completed",
      } as const;
      yield* Effect.flip(resolve(parent, answer));
      yield* resolve(root, answer);
    }
    const operator = { actor: "desktop", device: "test" };
    const run = (operation: Parameters<typeof service.journal>[0]["operation"]) =>
      makeProjectOwnership(sql, registry, directory()).journal({ ...ref, operation }, operator);
    const [ask] = yield* run({
      type: "ask",
      id: "q",
      threadId: child,
      revision: state.revision,
      text: "Which branch?",
    });
    assert.equal(ask?.recipient, parent);
    const forward = {
      type: "escalate",
      messageId: "q",
      id: "hop1",
      expected: ask!.sequence,
      reason: "Needs direction",
    } as const;
    const [atRoot] = yield* run(forward);
    assert.equal(atRoot?.recipient, root);
    assert.deepEqual(yield* run(forward), [atRoot]);
    yield* Effect.flip(run({ ...forward, id: "stale" }));
    assert.equal((yield* run({ type: "inbox", human: true })).length, 0);
    assert.equal((yield* run({ type: "inbox", human: false })).length, 1);
    const [human] = yield* run({ ...forward, id: "hop2", expected: atRoot!.sequence });
    assert.equal(human?.recipient, null);
    yield* Effect.flip(resolve(root, { ...close, messageId: "q", expected: human!.sequence }));
    assert.deepEqual(human?.path, [child, parent, root]);
    assert.deepEqual(yield* run({ type: "inbox", human: true }), [human]);
    assert.equal((yield* run({ type: "inbox", human: false })).length, 0);
    yield* Effect.flip(run({ ...forward, id: "again", expected: human!.sequence }));
    assert.isFalse((yield* run({ type: "list" })).some((r) => r.path));
    assert.equal(
      (yield* run({ type: "list", questions: true })).filter((r) => r.path && r.messageId === "q")
        .length,
      3,
    );
    const answer = {
      ...forward,
      type: "answer",
      id: "decision",
      expected: human!.sequence,
      reason: "Sandbox only",
    } as const;
    yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json='{"archivedAt":"yesterday"}' WHERE thread_id=${parent}`;
    yield* service.change({
      ...register,
      logicalId,
      action: "reserve",
      requestId: "unrelated",
      revision: state.revision,
    });
    yield* run(answer);
    yield* Effect.flip(run({ ...answer, id: "duplicate" }));
    assert.equal((yield* run({ type: "inbox", human: true })).length, 0);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("keeps questions registered when the next parent is unavailable", () =>
  Effect.gen(function* () {
    const sql = yield* setup;
    const service = makeProjectOwnership(sql, registry, directory());
    const { logicalId } = yield* service.change({ ...register, action: "initialize" });
    yield* sql`CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT PRIMARY KEY,project_id TEXT,payload_json TEXT)`;
    yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES('p',${home},'{}'),('c',${home},'{"lineage":{"relationshipToParent":"subagent","parentThreadId":"p"}}')`;
    const ref = { registry, logicalId, projectId: home };
    const identity = { actor: "desktop", device: "local" };
    const [q] = yield* service.journal(
      {
        ...ref,
        operation: {
          type: "ask",
          id: "first",
          threadId: ThreadId.make("c"),
          text: "Help?",
          revision: 1,
        },
      },
      identity,
    );
    yield* Effect.flip(
      service.change({
        ...register,
        logicalId,
        revision: 1,
        action: "release",
        requestId: "release",
      }),
    );
    const fallback = {
      type: "sendToHuman",
      messageId: "first",
      id: "no-parent",
      reason: "No coordinator",
      expected: q!.sequence,
    } as const;
    const [sent] = yield* service.journal({ ...ref, operation: fallback }, identity);
    assert.equal(sent?.recipient, null);
    assert.equal(sent?.route, null);
    yield* service.journal(
      {
        ...ref,
        operation: {
          ...fallback,
          type: "answer",
          expected: sent!.sequence,
          id: "answer",
          reason: "Use sandbox",
        },
      },
      identity,
    );
    const choice = {
      ...register,
      logicalId,
      action: "decision",
      requestId: "adopt",
      revision: 1,
      decision: {
        statement: "Sandbox",
        rationale: "Safety",
        supersedes: null,
        source: ThreadId.make("c"),
        question: "first",
      },
    } as const;
    yield* Effect.flip(
      service.change(
        { ...choice, decision: { ...choice.decision, source: ThreadId.make("p") } },
        identity,
      ),
    );
    const result = yield* service.change(choice, identity);
    assert.equal(result.decisionLog?.[0]?.answerId, "answer");
    const updated = yield* service.change(
      {
        ...choice,
        revision: result.revision,
        requestId: "correction",
        decision: {
          ...choice.decision,
          question: null,
          supersedes: "adopt",
          statement: "Sandbox only",
        },
      },
      identity,
    );
    assert.equal(updated.decisionLog?.[1]?.question, "first");
    assert.equal(updated.decisionLog?.[1]?.answerId, "answer");
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect(
  "guards current decisions against stale summaries, duplicate replacement and downgrade loss",
  () =>
    Effect.gen(function* () {
      const sql = yield* setup;
      yield* decisionGuard;
      const service = makeProjectOwnership(sql, registry, directory());
      const { logicalId } = yield* service.change(register);
      const state = yield* service.activate(
        { ...activateInput, logicalId },
        Effect.succeed([provider]),
        () => Effect.void,
      );
      const root = state.coordinator!;
      yield* sql`CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT PRIMARY KEY,project_id TEXT,payload_json TEXT)`;
      yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES(${root.threadId},${home},'{}')`;
      const identity = { actor: "human", device: "host" };
      const first = {
        ...register,
        logicalId,
        revision: state.revision,
        action: "decision",
        requestId: "one",
        decision: {
          statement: "Use branches",
          source: root.threadId,
          rationale: "Isolation",
          question: null,
          supersedes: null,
        },
      } as const;
      yield* Effect.flip(
        service.change({ ...first, decision: { ...first.decision, question: "absent" } }, identity),
      );
      const saved = yield* service.change(first, identity);
      yield* Effect.flip(
        service.change({ ...first, requestId: "duplicate", revision: saved.revision }, identity),
      );
      assert.deepEqual(yield* service.change(first, identity), saved);
      const second = {
        ...first,
        revision: saved.revision,
        requestId: "two",
        decision: { ...first.decision, statement: "Use worktrees", supersedes: "one" },
      };
      yield* sql`DELETE FROM project_decision_entries`;
      yield* Effect.flip(service.change(first, identity));
      const revised = yield* service.change(second, identity);
      assert.equal(revised.decisionLog?.length, 2);
      assert.deepEqual(yield* service.change(first, identity), saved);
      const [compact] = yield* sql<{
        count: number;
      }>`SELECT json_extract(result,'$.decisionCount') AS count FROM project_ownership_requests WHERE request_id='two' AND json_extract(result,'$.decisionLog') IS NULL`;
      assert.equal(compact?.count, 2);
      yield* Effect.flip(
        service.change({ ...second, requestId: "three", revision: revised.revision }, identity),
      );
      yield* Effect.flip(
        service.publish(saved, {
          version: 1,
          sourceSequence: 1,
          generatedAt: "2026-12-20T12:00:00Z",
          sourceIds: ["x"],
          threadId: root.threadId,
          modelSelection: root.modelSelection,
          summary: "Old",
          direction: "",
          plan: "",
          decisions: "",
          questions: "",
        }),
      );
      yield* Effect.flip(
        sql`UPDATE project_ownership SET record=json_remove(record,'$.decisionLog') WHERE logical_id=${logicalId}`,
      );
      assert.deepEqual((yield* service.read(home))?.decisionLog, revised.decisionLog);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect(
  "paginates ten thousand open escalations without leaking another project or repeating a concurrent arrival",
  () =>
    Effect.gen(function* () {
      const sql = yield* setup;
      const service = makeProjectOwnership(sql, registry, directory());
      const { logicalId } = yield* service.change(register);
      const ref = { registry, logicalId, projectId: home };
      const actor = { actor: "operator", device: "fixture" };
      const record = JSON.stringify({
        ...actor,
        sequence: 0,
        version: 1,
        origin: "operator",
        kind: "escalate",
        at: "2026-12-21T00:00:00Z",
        sender: "child",
        recipient: null,
        revision: 1,
        recipientRevision: 0,
        permissionRevision: 0,
        route: null,
        text: "Context",
        reason: "Question",
        priority: 1,
        path: ["child", "parent"],
      });
      yield* sql`WITH RECURSIVE items(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM items WHERE n<10000)
 INSERT INTO project_questions(logical_id,request_id,message_id,open,payload,record)
 SELECT ${logicalId},'question/'||n,'q'||n,2,'{}',json_set(${record},'$.id','id'||n,'$.messageId','q'||n) FROM items`;
      yield* sql`INSERT INTO project_questions(logical_id,request_id,message_id,open,payload,record) VALUES('other','question/no','no',2,'{}','{}')`;
      const seen = new Set<string>();
      let before = Number.MAX_SAFE_INTEGER;
      for (let page = 0; page <= 200; page++) {
        const entries = yield* service.journal(
          { ...ref, operation: { type: "inbox", human: true, before } },
          actor,
        );
        assert.equal(entries.length, page === 200 ? 0 : 50);
        if (!entries.length) break;
        before = entries.at(-1)!.sequence;
        for (const entry of entries) seen.add(entry.messageId);
        if (page === 0)
          yield* sql`INSERT INTO project_questions(logical_id,request_id,message_id,open,payload,record) VALUES(${logicalId},'question/new','new',2,'{}',json_set(${record},'$.id','new','$.messageId','new'))`;
      }
      assert.equal(seen.size, 10000);
      assert.isFalse(seen.has("new"));
      assert.equal(
        (yield* service.journal({ ...ref, operation: { type: "inbox", human: true } }, actor))[0]
          ?.messageId,
        "new",
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect(
  "restores a reviewed family after partial application and rejects stale checkpoint claims",
  () =>
    Effect.gen(function* () {
      const sql = yield* setup;
      const service = makeProjectOwnership(sql, registry, directory());
      const { logicalId } = yield* service.change(register);
      yield* sql`CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT PRIMARY KEY,project_id TEXT,deleted_at TEXT,archived_at TEXT,title TEXT,runtime_mode TEXT,payload_json TEXT)`;
      yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES('root',${home},null,null,'Parent','auto','{}'),('kid',${home},null,null,'Child','auto','{"lineage":{"relationshipToParent":"subagent","parentThreadId":"root"}}')`;
      const ref = { registry, logicalId, revision: 1, projectId: home };
      const identity = { actor: "test", device: "pc" };
      const batch = {
        root: ThreadId.make("root"),
        ceiling: "approval-required",
        pause: true,
        targets: ["root", "kid"].map((id) => ({
          id: ThreadId.make(id),
          revision: 0,
          queueRevision: 0,
          mode: "auto" as const,
        })),
      } as const;
      const req = { ...ref, operation: { type: "prepare", id: "batch", batch } } as const;
      yield* service.safety(req, identity);
      yield* service.safety(req, identity);
      yield* sql`UPDATE orchestration_v2_projection_threads SET runtime_mode='approval-required' WHERE thread_id='root'`;
      const reopened = makeProjectOwnership(sql, registry, directory());
      const saved = yield* reopened.safety({ ...ref, operation: { type: "recent" } }, identity);
      assert.deepEqual(saved.open?.[0]?.batch, batch);
      yield* reopened.safety(req, identity);
      yield* reopened.safety(
        {
          ...req,
          operation: {
            ...req.operation,
            id: "another",
            batch: { ...batch, targets: batch.targets.slice(1) },
          },
        },
        identity,
      );
      const both = yield* reopened.safety({ ...ref, operation: { type: "recent" } }, identity);
      assert.deepEqual(
        both.open?.map((r) => r.id),
        ["another", "batch"],
      );
      yield* Effect.flip(
        reopened.safety({ ...req, operation: { ...req.operation, id: "stale" } }, identity),
      );
      const peer = { ...saved.marker, registry: remote };
      const checkpoint = {
        type: "checkpoint",
        id: "both",
        here: saved.marker,
        there: peer,
      } as const;
      yield* reopened.safety({ ...ref, operation: checkpoint }, identity);
      yield* reopened.safety({ ...ref, operation: { ...checkpoint, id: "one-sided" } }, identity);
      const compared = yield* service.safety(
        { ...ref, operation: { type: "compare", peer: remote, project: logicalId } },
        identity,
      );
      assert.deepEqual(
        compared.checkpoints?.map((r) => r.id),
        ["one-sided", "both"],
      );
      assert.deepEqual(compared.checkpoints?.[1]?.there, peer);
      yield* Effect.flip(
        service.safety(
          {
            ...ref,
            operation: { ...checkpoint, id: "wrong", here: { ...saved.marker, questions: 100 } },
          },
          identity,
        ),
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("reports queued work by owner and separates held waits from active work", () =>
  Effect.gen(function* () {
    const sql = yield* setup;
    const service = makeProjectOwnership(sql, registry, directory());
    const state = yield* service.change(register);
    const ref = { registry, projectId: home, logicalId: state.logicalId, revision: state.revision };
    yield* sql`CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT PRIMARY KEY,project_id TEXT,deleted_at TEXT,archived_at TEXT,payload_json TEXT)`;
    yield* sql`CREATE TABLE orchestration_v2_projection_runs(thread_id TEXT,requested_at TEXT,status TEXT,payload_json TEXT)`;
    yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES('a',${home},null,null,'{}'),('b','unrelated',null,null,'{}')`;
    yield* sql`INSERT INTO orchestration_v2_projection_runs VALUES('a','2000-01-01','queued','{"inbox":{"priority":1,"acceptedAtMs":0}}'),('a','2000-01-01','queued','{"queueHeld":true}'),('a','2000-01-01','running','{}'),('b','2000-01-01','queued','{}')`;
    yield* sql`INSERT INTO orchestration_v2_projection_runs VALUES('a','2000-01-01','queued','{"inbox":{"priority":4,"acceptedAtMs":1}}')`;
    yield* sql`ALTER TABLE orchestration_v2_projection_runs ADD COLUMN ordinal INTEGER`;
    yield* sql`ALTER TABLE orchestration_v2_projection_runs ADD COLUMN run_id TEXT`;
    yield* sql`UPDATE orchestration_v2_projection_runs SET ordinal=rowid,run_id=rowid`;
    yield* sql`CREATE TABLE orchestration_v2_projection_subagents(thread_id TEXT,status TEXT,child_thread_id TEXT,run_id TEXT,payload_json TEXT,subagent_id TEXT,started_at TEXT,updated_at TEXT)`;
    yield* sql`CREATE TABLE orchestration_v2_projection_runtime_requests(thread_id TEXT,status TEXT)`;
    yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES('child',${home},null,null,'{"lineage":{"parentThreadId":"a","relationshipToParent":"subagent"}}')`;
    yield* sql`INSERT INTO orchestration_v2_projection_runtime_requests VALUES('child','pending')`;
    yield* sql`INSERT INTO orchestration_v2_projection_subagents(thread_id,status,payload_json) VALUES('a','running','{"origin":"provider_native"}')`;
    const snapshot = yield* service.queue(ref);
    assert.equal(snapshot.workload?.busy, 1);
    const issues = snapshot.oversight?.find((t) => t.id === "a")?.issues;
    assert.ok(issues?.includes("In progress"));
    assert.ok(issues?.includes("Queued"));
    assert.equal(snapshot.workload?.native, 1);
    assert.equal(snapshot.workload?.reserved, 0);
    yield* sql`DELETE FROM orchestration_v2_projection_subagents`;
    assert.equal(snapshot.oversight?.length, 2);
    assert.ok(snapshot.oversight?.find((t) => t.id === "a")?.issues.includes("Unresolved child"));
    yield* sql`INSERT INTO project_questions(logical_id,request_id,message_id,payload,record,open) VALUES(${state.logicalId},'ask','old','','{"sender":"child","recipient":"a","origin":"host","kind":"ask"}',1)`;
    yield* sql`WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<55) INSERT INTO project_questions(logical_id,request_id,message_id,payload,record,open) SELECT ${state.logicalId},x,x,'','{"sender":"child","kind":"answer"}',0 FROM n`;
    yield* sql`INSERT INTO project_journal(logical_id,request_id,message_id,payload,record) VALUES(${state.logicalId},'note/done','done','','{"sender":"child","kind":"complete"}')`;
    const after = yield* service.queue(ref);
    assert.ok(
      after.receipts?.some(
        (r) => r.message === "question/old" && r.status.startsWith("Unconfirmed"),
      ),
    );
    assert.ok(after.receipts?.some((r) => r.status === "Completed"));
    yield* sql`UPDATE project_questions SET open=0`;
    yield* sql`DELETE FROM orchestration_v2_projection_runtime_requests`;
    yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.settledOverride','settled') WHERE thread_id='child'`;
    yield* sql`INSERT INTO orchestration_v2_projection_runs(thread_id,ordinal,run_id,status,payload_json) VALUES('child',1,'failure','failed','{}')`;
    assert.deepEqual(
      (yield* service.queue(ref)).oversight?.find((t) => t.id === "child")?.issues,
      [],
    );
    assert.equal(snapshot.rows.length, 1);
    assert.equal(snapshot.rows[0]?.human, 1);
    assert.equal(snapshot.rows[0]?.count, 3);
    assert.equal(snapshot.rows[0]?.legacy, 3);
    assert.equal(snapshot.rows[0]?.oldestMs, snapshot.at);
    assert.equal(snapshot.rows[0]?.held, 1);
    const updated = yield* service.change({
      ...ref,
      action: "aging",
      agingMinutes: 15,
      destination: null,
      directoryRevision: 0,
      requestId: "interval",
    });
    assert.equal(updated.agingMinutes, 15);
    assert.match((yield* Effect.flip(service.queue(ref))).message, /owner workspace/);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect(
  "approves a staged graph once, without granting future scope or skipping prerequisites",
  () =>
    Effect.gen(function* () {
      const sql = yield* setup;
      const service = makeProjectOwnership(sql, registry, directory());
      const { logicalId } = yield* service.change(register);
      const state = yield* service.activate(
        { ...activateInput, logicalId },
        Effect.succeed([provider]),
        () => Effect.void,
      );
      yield* sql`CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT PRIMARY KEY, project_id TEXT, payload_json TEXT, runtime_mode TEXT, deleted_at TEXT, archived_at TEXT)`;
      yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES(${state.coordinator!.threadId},${home},'{}','auto',NULL,NULL)`;
      const base = { registry, projectId: home, logicalId };
      const never = () => Effect.die("unexpected dispatch");
      const actor = { actor: "owner", device: "pc" };
      const stage = (revision: number, title: string, dependsOn: ThreadId[] = []) =>
        service.plan(
          {
            ...base,
            revision,
            operation: {
              type: "propose",
              draft: { title, objective: title, priority: 3, kind: "task", dependsOn },
            },
          },
          never,
        );
      const first = yield* stage(state.revision, "Engine");
      const a = first.plans![0]!.id;
      const second = yield* stage(first.revision, "Terrain", [a]);
      const b = second.plans![1]!.id;
      const approve = (revision: number, ids: ThreadId[]) =>
        service.plan(
          { ...base, revision, operation: { type: "approveSet", ids } },
          never,
          undefined,
          actor,
        );
      yield* Effect.flip(approve(first.revision, [a]));
      yield* Effect.flip(approve(second.revision, [b]));
      yield* Effect.flip(approve(second.revision, [a, a]));
      yield* Effect.flip(
        service.plan(
          { ...base, revision: second.revision, operation: { type: "discard", id: a } },
          never,
        ),
      );
      const approved = yield* approve(second.revision, [a, b]);
      assert.deepEqual(
        approved.plans?.map((p) => p.status),
        ["approved", "approved"],
      );
      const wake = approvalNotice(approved, a)!;
      assert.equal(wake.threadId, state.coordinator!.threadId);
      assert.equal(wake.dispatchMode?.type, "queue_after_active");
      assert.equal(wake.commandId, approvalNotice(approved, b)?.commandId);
      yield* Effect.flip(approve(second.revision, [a, b]));
      const settings = yield* service.plan(
        {
          ...base,
          revision: approved.revision,
          operation: {
            type: "agentSettings",
            settings: { ...agentPreset("balanced"), individualApprovals: true },
          },
        },
        never,
        undefined,
        actor,
        undefined,
        undefined,
        undefined,
        Effect.succeed([provider]),
      );
      const extra = yield* stage(settings.revision, "New scope");
      assert.equal(extra.plans?.at(-1)?.status, "proposed");
      assert.isUndefined(approvalNotice(extra, extra.plans!.at(-1)!.id));
      assert.equal(approvalNotice(extra, a)?.commandId, wake.commandId);
      const later = yield* stage(extra.revision, "More scope");
      const c = extra.plans!.at(-1)!.id;
      yield* Effect.flip(approve(later.revision, [c, later.plans!.at(-1)!.id]));
      const single = yield* approve(later.revision, [c]);
      assert.equal(single.plans?.at(-1)?.status, "proposed");
      assert.notEqual(approvalNotice(single, c)?.commandId, wake.commandId);
      const elevated = yield* service.plan(
        {
          ...base,
          revision: single.revision,
          operation: { type: "permissionDefaults", initial: "inherit", maximum: "auto" },
        },
        never,
        undefined,
        actor,
      );
      const blocked = yield* Effect.flip(
        service.plan(
          { ...base, revision: elevated.revision, operation: { type: "create", id: a } },
          never,
          undefined,
          actor,
        ),
      );
      assert.match(blocked.message, /Permissions increased/);
      yield* sql`UPDATE orchestration_v2_projection_threads SET runtime_mode='approval-required'`;
      const create = (id: ThreadId) =>
        coordinatorTopics(
          sql,
          registry,
          home,
          state.coordinator!.threadId,
          { action: "create", id },
          (cmd) =>
            sql`INSERT INTO orchestration_v2_projection_threads VALUES(${cmd.threadId},${home},'{}','approval-required',NULL,NULL)`,
        );
      yield* Effect.flip(create(b));
      yield* create(a);
      yield* create(b);
      yield* create(b);
      const linked = yield* service.read(home);
      assert.deepEqual(linked?.topics?.rows.find((t) => t.id === b)?.dependsOn, [a]);
      assert.lengthOf(linked!.topics!.rows, 2);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect(
  "replaces a single chat outline and creates linked segments only on current approval",
  () =>
    Effect.gen(function* () {
      const sql = yield* setup;
      const service = makeProjectOwnership(sql, registry, directory());
      const { logicalId } = yield* service.change(register);
      const initial = yield* service.activate(
        { ...activateInput, logicalId },
        Effect.succeed([provider]),
        () => Effect.void,
      );
      const never = () => Effect.die("no dispatch before approval");
      const draft = (objective: string, after = 1) =>
        coordinatorTopics(
          sql,
          registry,
          home,
          initial.coordinator!.threadId,
          {
            action: "outline",
            outline: {
              title: "Valley",
              sections: [
                { title: "Renderer", objective },
                { title: "Export", objective: "PNG", after: [after] },
              ],
            },
          },
          never,
        );
      yield* Effect.flip(draft("bad", 2));
      yield* draft("Original");
      const before = (yield* service.read(home))!;
      yield* draft("Corrected");
      const revised = (yield* service.read(home))!;
      assert.isEmpty(revised.plans ?? []);
      assert.isEmpty(revised.topics?.rows ?? []);
      assert.equal(revised.outline?.sections[0]?.objective, "Corrected");
      const approve = (version: number) =>
        service.plan(
          {
            projectId: home,
            registry,
            logicalId,
            revision: revised.revision,
            operation: { type: "approveOutline", version },
          },
          never,
          undefined,
          { actor: "owner", device: "pc" },
        );
      yield* Effect.flip(approve(before.outline!.version));
      const approved = yield* approve(revised.outline!.version);
      assert.isUndefined(approved.outline);
      assert.deepEqual(
        approved.plans?.map((p) => [p.objective, p.status]),
        [
          ["Corrected", "approved"],
          ["PNG", "approved"],
        ],
      );
      const [a, b] = approved.plans!;
      assert.deepEqual(b!.dependsOn, [a!.id]);
      assert.equal(
        approvalNotice(approved, a!.id)?.commandId,
        approvalNotice(approved, b!.id)?.commandId,
      );
      yield* Effect.flip(approve(revised.outline!.version));
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
it.effect("binds approval to a revision and retries creation with a single supervised topic", () =>
  Effect.gen(function* () {
    const sql = yield* setup;
    yield* sql`CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT PRIMARY KEY,project_id TEXT,payload_json TEXT)`;
    const service = makeProjectOwnership(sql, registry, directory());
    const { logicalId } = yield* service.change(register);
    const state = yield* service.activate(
      { ...activateInput, logicalId },
      Effect.succeed([provider]),
      () => Effect.void,
    );
    yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES(${state.coordinator!.threadId},${home},'{}')`;
    const base = { registry, projectId: home, logicalId, revision: state.revision };
    const never = () => Effect.die("unexpected thread creation");
    const proposed = yield* service.plan(
      {
        ...base,
        operation: {
          type: "propose",
          draft: { title: "Test", objective: "Build a fixture", priority: 3, kind: "task" },
        },
      },
      never,
    );
    const id = proposed.plans![0]!.id;
    const create = { type: "create" as const, id };
    yield* Effect.flip(
      service.plan({ ...base, revision: proposed.revision, operation: create }, never),
    );
    const approval = {
      ...base,
      revision: proposed.revision,
      operation: { type: "approve" as const, id },
    };
    yield* Effect.flip(service.plan(approval, never));
    const approved = yield* service.plan(approval, never, undefined, {
      actor: "owner",
      device: "pc",
    });
    assert.equal(approved.plans?.[0]?.approval?.actor, "owner");
    yield* Effect.flip(service.plan(approval, never));
    const command = { ...base, revision: approved.revision, operation: create };
    const ids = new Set<string>();
    yield* Effect.flip(
      service.plan(command, (c) => {
        ids.add(c.commandId);
        return Effect.fail("lost");
      }),
    );
    const result = yield* service.plan(command, (c) => {
      ids.add(c.commandId);
      assert.equal(c.runtimeMode, "approval-required");
      assert.isUndefined(c.initialMessage);
      return sql`INSERT INTO orchestration_v2_projection_threads VALUES(${c.threadId},${home},'{}')`;
    });
    assert.equal(ids.size, 1);
    assert.equal(result.plans?.[0]?.status, "created");
    assert.equal(result.topics?.rows[0]?.id, id);
    yield* sql`ALTER TABLE orchestration_v2_projection_threads ADD COLUMN deleted_at TEXT`;
    yield* sql`ALTER TABLE orchestration_v2_projection_threads ADD COLUMN archived_at TEXT`;
    yield* sql`ALTER TABLE orchestration_v2_projection_threads ADD COLUMN runtime_mode TEXT DEFAULT 'full-access'`;
    yield* sql`CREATE TABLE orchestration_command_receipts(command_id TEXT,aggregate_id TEXT,status TEXT,command_type TEXT)`;
    yield* sql`CREATE TABLE orchestration_v2_projection_runs(thread_id TEXT,ordinal INTEGER,status TEXT,run_id TEXT PRIMARY KEY,payload_json TEXT DEFAULT '{}',requested_at TEXT)`;
    yield* sql`CREATE TABLE orchestration_v2_projection_subagents(thread_id TEXT,status TEXT,child_thread_id TEXT,run_id TEXT,payload_json TEXT,subagent_id TEXT,started_at TEXT,updated_at TEXT)`;
    yield* sql`CREATE TABLE orchestration_v2_projection_runtime_requests(thread_id TEXT,status TEXT)`;
    const start = {
      ...base,
      revision: result.revision,
      operation: { type: "reserve" as const, id },
    };
    yield* Effect.flip(service.plan(start, never, never, { actor: "tester", device: "pc" }));
    yield* sql`UPDATE orchestration_v2_projection_threads SET runtime_mode='approval-required' WHERE thread_id=${id}`;
    yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json='{"queueControl":{"paused":true}}' WHERE thread_id=${state.coordinator!.threadId}`;
    yield* Effect.flip(service.plan(start, never, never, { actor: "tester", device: "pc" }));
    yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json='{}'`;
    const actor = { actor: "tester", device: "pc" };
    const encodedModel = yield* encodeFixture(state.coordinator!.modelSelection);
    yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.modelSelection',json(${encodedModel})) WHERE thread_id=${id}`;
    const policy = { type: "capacity" as const, limit: 0 as const, agents: "off" as const };
    const paused = yield* service.plan({ ...start, operation: policy }, never, never, actor);
    yield* Effect.flip(service.plan({ ...start, revision: paused.revision }, never, never, actor));
    yield* Effect.flip(checkAgent(sql, home, state.coordinator!.threadId, "approval-required"));
    const firstResume = yield* service.plan(
      {
        ...start,
        revision: paused.revision,
        operation: { ...policy, limit: 1, agents: "coordinator" },
      },
      never,
      never,
      actor,
    );
    const coordinator = state.coordinator!.threadId;
    yield* Effect.flip(checkAgent(sql, home, id, "approval-required"));
    for (const elevated of ["auto-accept-edits", "auto", "full-access"]) {
      const refusal = yield* Effect.flip(checkAgent(sql, home, coordinator, elevated));
      assert.include(refusal.message, "supervised delegation");
    }
    const settings = {
      ...base,
      revision: firstResume.revision,
      operation: {
        type: "permissionDefaults" as const,
        initial: "auto-accept-edits" as const,
        maximum: "auto" as const,
      },
    };
    yield* Effect.flip(service.plan(settings, never));
    yield* Effect.flip(
      service.plan(
        { ...settings, operation: { ...settings.operation, initial: "full-access" } },
        never,
        never,
        actor,
      ),
    );
    const resumed = yield* service.plan(settings, never, never, actor);
    assert.equal(resumed.permissionDefaults?.maximum, "auto");
    const inherited = {
      ...resumed,
      permissionDefaults: { ...resumed.permissionDefaults!, initial: "inherit" as const },
    };
    assert.equal(initialMode(inherited, "full-access"), "auto");
    assert.equal(initialMode(inherited, "approval-required"), "approval-required");
    assert.equal(initialMode(inherited, "auto-accept-edits"), "auto-accept-edits");
    const child = ThreadId.make("nested-child");
    assert.deepEqual(
      permissionDescendants(inherited, coordinator, [
        { id: child, parent: id, managed: 0 },
        { id, parent: coordinator, managed: 0 },
        { id: ThreadId.make("separate"), parent: null, managed: 0 },
        { id: ThreadId.make("provider"), parent: id, managed: 1 },
      ]),
      [id, child],
    );
    assert.equal(initialMode(resumed, "auto"), "auto-accept-edits");
    assert.equal(initialMode(resumed, "approval-required"), "approval-required");
    yield* Effect.flip(service.plan(settings, never, never, actor));
    yield* checkAgent(sql, home, coordinator, "auto");
    yield* Effect.flip(checkAgent(sql, home, coordinator, "full-access"));
    yield* sql`UPDATE orchestration_v2_projection_threads SET runtime_mode='approval-required' WHERE thread_id=${coordinator}`;
    yield* Effect.flip(checkAgent(sql, home, coordinator, "auto"));
    yield* Effect.flip(checkAgent(sql, home, coordinator));
    yield* Effect.flip(checkUnmanagedTarget(sql, home));
    yield* checkUnmanagedTarget(sql, other);
    yield* sql`INSERT INTO orchestration_v2_projection_runs(thread_id,ordinal,status,run_id,payload_json) VALUES(${id},-1,'queued','held','{"queueHeld":true}')`;
    yield* checkAgent(sql, home, coordinator, "approval-required");
    yield* sql`DELETE FROM orchestration_v2_projection_runs WHERE run_id='held'`;
    yield* sql`INSERT INTO orchestration_v2_projection_subagents(thread_id,status,payload_json) VALUES(${coordinator},'waiting','{"remoteChild":{"environmentId":"mac"}}')`;
    yield* Effect.flip(checkAgent(sql, home, coordinator, "approval-required"));
    yield* sql`UPDATE orchestration_v2_projection_subagents SET status='completed'`;
    yield* checkAgent(sql, home, coordinator, "approval-required");
    const attempts = yield* Effect.forEach(
      Array.from({ length: 32 }, (_, i) => i),
      (i) =>
        Effect.gen(function* () {
          yield* checkAgent(sql, home, coordinator, "approval-required");
          yield* sql`INSERT INTO orchestration_v2_projection_runs(thread_id,ordinal,status,run_id) VALUES(${id},0,'running',${"busy" + i})`;
          return true;
        }).pipe(
          admission(sql),
          Effect.orElseSucceed(() => false),
        ),
      { concurrency: "unbounded" },
    );
    assert.equal(attempts.filter(Boolean).length, 1);
    yield* checkAgent(sql, home, id, "approval-required", coordinator);
    yield* Effect.flip(checkAgent(sql, home, id, "approval-required", id));
    yield* Effect.flip(service.plan({ ...start, revision: resumed.revision }, never, never, actor));
    yield* sql`DELETE FROM orchestration_v2_projection_runs WHERE status='running'`;
    const reserve = {
      ...start,
      revision: resumed.revision,
      operation: { type: "reserve" as const, id },
    };
    yield* Effect.flip(service.plan({ ...reserve, registry: remote }, never, never, actor));
    const reserved = yield* service.plan(reserve, never, never, actor);
    const submit = {
      ...reserve,
      revision: reserved.revision,
      operation: { type: "submit" as const, id },
    };
    yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.branch','other') WHERE thread_id=${id}`;
    yield* Effect.flip(service.plan(submit, never, never, actor));
    assert.isUndefined((yield* service.read(home))?.plans?.[0]?.assignment?.attempted);
    yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json=json_remove(payload_json,'$.branch') WHERE thread_id=${id}`;
    yield* Effect.flip(service.plan(submit, never, () => Effect.fail("before dispatch"), actor));
    const pending = (yield* service.read(home))!;
    assert.equal(pending.history?.at(-1)?.action, "submit-attempted");
    const cancelled = yield* service.plan(
      { ...submit, revision: pending.revision, operation: { type: "cancelStart", id } },
      never,
      never,
      actor,
      undefined,
      undefined,
      ({ commandId, threadId, commandType, rejectedAt, error }) =>
        sql`INSERT INTO orchestration_command_receipts VALUES(${commandId},${threadId},'rejected',${commandType})`.pipe(
          Effect.orDie,
          Effect.as({
            commandId,
            threadId,
            commandType,
            status: "rejected" as const,
            error,
            acceptedAt: rejectedAt,
            resultSequence: 0,
          }),
        ),
    );
    const held = yield* service.plan(
      { ...reserve, revision: cancelled.revision },
      never,
      never,
      actor,
    );
    assert.notEqual(held.plans?.[0]?.assignment?.command, reserved.plans?.[0]?.assignment?.command);
    assert.equal(held.plans?.[0]?.assignment?.host, registry);
    yield* Effect.flip(checkAgent(sql, home, coordinator, "approval-required"));
    yield* Effect.flip(service.plan(reserve, never, never, actor));
    const interrupted = {
      ...start,
      revision: held.revision,
      operation: { type: "submit" as const, id },
    };
    yield* Effect.flip(
      service.plan(
        interrupted,
        never,
        (c) =>
          Effect.gen(function* () {
            assert.equal(c.threadId, id);
            assert.include(c.text, "Build a fixture");
            assert.equal(c.commandId, held.plans?.[0]?.assignment?.command);
            yield* sql`INSERT INTO orchestration_command_receipts VALUES(${c.commandId},${id},'accepted','message.dispatch')`;
            return yield* Effect.fail("lost reply");
          }),
        actor,
      ),
    );
    const reconnected = makeProjectOwnership(sql, registry, directory());
    const persisted = yield* reconnected.read(home);
    assert.isTrue(persisted?.plans?.[0]?.assignment?.attempted);
    interrupted.revision = persisted!.revision;
    yield* Effect.flip(
      reconnected.plan(
        { ...interrupted, operation: { type: "releaseSlot", id } },
        never,
        never,
        actor,
      ),
    );
    yield* checkAgent(sql, home, coordinator, "approval-required");
    const sent = yield* reconnected.plan(interrupted, never, never, {
      actor: "second",
      device: "mac",
    });
    assert.equal(sent.plans?.[0]?.submission?.reconciledBy?.actor, "second");
    assert.equal(sent.plans?.[0]?.status, "submitted");
    assert.equal(sent.plans?.[0]?.submission?.actor, "tester");
    assert.equal(sent.plans?.[0]?.status, "submitted");
    let check = checkPrerequisites(sql, sent, [id]);
    yield* Effect.flip(check);
    yield* sql`INSERT INTO orchestration_v2_projection_runs(thread_id,ordinal,status,run_id) VALUES(${id},0,'interrupted','previous'),(${id},1,'completed','done')`;
    yield* Effect.flip(check);
    const accept = {
      ...base,
      revision: sent.revision,
      operation: { type: "accept" as const, id, run: "done" },
    };
    const who = { actor: "tester", device: "pc" };
    yield* Effect.flip(
      service.plan(
        { ...accept, operation: { ...accept.operation, run: "previous" } },
        never,
        never,
        who,
      ),
    );
    const complete = (caller: ThreadId, run: string) =>
      coordinatorTopics(sql, registry, home, caller, { action: "complete", id, run }, never);
    yield* Effect.flip(complete(id, "done"));
    yield* Effect.flip(complete(coordinator, "previous"));
    yield* complete(coordinator, "done");
    const accepted = (yield* service.read(home))!;
    assert.equal(accepted.objectives?.[0]?.actor, "coordinator:" + coordinator);
    yield* complete(coordinator, "done");
    assert.equal((yield* service.read(home))?.revision, accepted.revision);
    check = checkPrerequisites(sql, accepted, [id]);
    yield* check;
    yield* sql`INSERT INTO orchestration_v2_projection_subagents VALUES(${id},'running',null,'done','{}','native','attempt-1','attempt-1')`;
    yield* Effect.flip(check);
    yield* sql`UPDATE orchestration_v2_projection_subagents SET status='cancelled'`;
    yield* Effect.flip(check);
    yield* sql`UPDATE orchestration_v2_projection_subagents SET status='completed'`;
    yield* check;
    yield* sql`INSERT INTO orchestration_v2_projection_runtime_requests VALUES(${id},'pending')`;
    yield* Effect.flip(check);
    const reopened = yield* service.plan(
      { ...accept, revision: accepted.revision, operation: { type: "reopen", id, run: "done" } },
      never,
      never,
      who,
    );
    assert.equal(reopened.objectives?.at(-1)?.accepted, false);
    yield* Effect.flip(complete(coordinator, "done"));
    yield* sql`UPDATE orchestration_v2_projection_runtime_requests SET status='resolved'`;
    yield* Effect.flip(checkPrerequisites(sql, reopened, [id]));
    yield* sql`INSERT INTO orchestration_v2_projection_runs(thread_id,ordinal,status,run_id) VALUES(${id},2,'failed','later')`;
    yield* Effect.flip(check);
    const resolve = {
      ...base,
      revision: reopened.revision,
      operation: {
        type: "resolveFailure" as const,
        id,
        run: "later",
        source: "thread",
        outcome: "failed" as const,
        reason: "Replaced by reviewed work",
      },
    };
    yield* Effect.flip(
      service.plan(
        { ...resolve, operation: { ...resolve.operation, run: "done" } },
        never,
        never,
        actor,
      ),
    );
    const reviewed = yield* service.plan(resolve, never, never, actor);
    assert.equal(reviewed.failureReviews?.[0]?.actor, actor.actor);
    const withdrawn = yield* service.plan(
      {
        ...base,
        revision: reviewed.revision,
        operation: { type: "withdrawReview", revision: reviewed.revision },
      },
      never,
      never,
      actor,
    );
    assert.isTrue(withdrawn.failureReviews?.at(-1)?.withdrawn);
    yield* sql`UPDATE orchestration_v2_projection_subagents SET status='failed',child_thread_id='missing'`;
    const readSignals = () => service.queue({ ...base, revision: withdrawn.revision });
    const missing = (yield* readSignals()).oversight?.find((r) => r.id === id);
    assert.ok(missing?.failures?.some((f) => f.outcome === "unavailable"));
    yield* sql`UPDATE orchestration_v2_projection_subagents SET child_thread_id=${coordinator}`;
    assert.ok(
      (yield* readSignals()).oversight
        ?.find((r) => r.id === id)
        ?.failures?.some((f) => f.source.includes("native") && f.outcome === "failed"),
    );
    yield* Effect.flip(checkPrerequisites(sql, reviewed, [id]));
    yield* Effect.flip(checkPrerequisites(sql, sent, [ThreadId.make("missing")]));
    yield* Effect.flip(service.plan(start, never, never, { actor: "tester", device: "pc" }));
    yield* Effect.flip(service.plan(command, never));
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("keeps Quick scratch work out of registered project membership", () =>
  Effect.gen(function* () {
    const sql = yield* setup;
    const service = makeProjectOwnership(sql, registry, directory(), (id) =>
      Effect.succeed(id === member),
    );
    assert.match((yield* Effect.flip(service.change(register))).message, /Promote Quick/);
    const scratch = makeProjectOwnership(sql, registry, directory(), () => Effect.succeed(true));
    for (const action of ["initialize", "reserve"] as const)
      assert.match(
        (yield* Effect.flip(scratch.change({ ...register, action }))).message,
        /Promote Quick/,
      );
    assert.isNull(yield* service.read(home));
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect.each([
  { action: "register", pilot: true },
  { action: "initialize", pilot: true },
  { action: "register", pilot: false },
  { action: "initialize", pilot: false },
] as const)("$action worker defaults with pilot=$pilot", ({ action, pilot }) =>
  Effect.gen(function* () {
    const sql = yield* setup;
    const service = makeProjectOwnership(sql, registry, directory(), undefined, pilot);
    const registration = yield* service.change({ ...register, action });
    const stored = yield* service.read(home);
    if (!pilot) {
      assert.isUndefined(registration.agentSettings);
      assert.isUndefined(registration.capacity);
      assert.isUndefined(stored?.capacity);
      return;
    }
    assert.equal(stored?.permissionDefaults?.initial, "inherit");
    assert.equal(initialMode(registration, "auto"), "auto");
    assert.equal(initialMode(registration, "full-access"), "auto");
    assert.equal(registration.capacity?.limit, 4);
    assert.equal(stored?.capacity?.agents, "topics");
    assert.include(stored?.agentSettings, {
      profile: "quality",
      grouping: true,
      subagents: true,
      parallel: true,
      independentReview: true,
      visuals: true,
      implement: false,
      planning: "discuss",
      reports: "detailed",
      workspace: "worktree",
      individualApprovals: false,
    });
    for (const role of ["topic", "worker", "reviewer", "qa"] as const)
      assert.deepEqual(stored?.agentSettings?.[role], { auto: true, model: null, effort: "high" });
    yield* sql`CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT,project_id TEXT,deleted_at TEXT,payload_json TEXT)`;
    yield* sql`CREATE TABLE orchestration_v2_projection_subagents(thread_id TEXT,status TEXT,payload_json TEXT)`;
    yield* sql`CREATE TABLE orchestration_v2_projection_runs(thread_id TEXT,status TEXT,payload_json TEXT)`;
    yield* checkCapacity(sql, registration);
    yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES('busy',${home},NULL,'{}')`;
    yield* sql`INSERT INTO orchestration_v2_projection_runs VALUES('busy','running','{}')`;
    yield* checkCapacity(sql, registration);
    for (const worker of ["second", "third", "fourth"]) {
      yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES(${worker},${home},NULL,'{}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_runs VALUES(${worker},'running','{}')`;
    }
    assert.match((yield* Effect.flip(checkCapacity(sql, registration))).message, /workload limit/);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect(
  "applies the project default at topic creation without exceeding the current coordinator",
  () =>
    Effect.gen(function* () {
      const sql = yield* setup;
      yield* sql`CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT PRIMARY KEY,project_id TEXT,payload_json TEXT,runtime_mode TEXT,deleted_at TEXT,archived_at TEXT)`;
      const service = makeProjectOwnership(sql, registry, directory());
      const { logicalId } = yield* service.change(register);
      const state = yield* service.activate(
        { ...activateInput, logicalId },
        Effect.succeed([provider]),
        () => Effect.void,
      );

      const parent = state.coordinator!.threadId;
      yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES(${parent},${home},'{}','auto',NULL,NULL)`;
      const actor = { actor: "owner", device: "pc" };
      const never = () => Effect.die("unexpected dispatch");
      const base = { projectId: home, registry, logicalId };
      let saved = yield* service.plan(
        {
          ...base,
          revision: state.revision,
          operation: { type: "permissionDefaults", initial: "auto-accept-edits", maximum: "auto" },
        },
        never,
        never,
        actor,
      );
      for (const mode of ["auto", "approval-required"] as const) {
        const proposal = yield* service.plan(
          {
            ...base,
            revision: saved.revision,
            operation: {
              type: "propose",
              draft: { title: mode, objective: "Test permissions", kind: "task", priority: 3 },
            },
          },
          never,
        );
        const id = proposal.plans!.at(-1)!.id;
        const approved = yield* service.plan(
          { ...base, revision: proposal.revision, operation: { type: "approve", id } },
          never,
          never,
          actor,
        );
        yield* sql`UPDATE orchestration_v2_projection_threads SET runtime_mode=${mode} WHERE thread_id=${parent}`;
        const expected = mode === "auto" ? "auto-accept-edits" : "approval-required";
        saved = yield* service.plan(
          { ...base, revision: approved.revision, operation: { type: "create", id } },
          (command) => {
            assert.equal(command.runtimeMode, expected);
            return sql`INSERT INTO orchestration_v2_projection_threads VALUES(${id},${home},'{}',${command.runtimeMode},NULL,NULL)`;
          },
        );
        assert.equal(saved.plans?.at(-1)?.initialMode, expected);
      }
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
