import { admission } from "./ProjectCapacity.ts";
import { makePlan } from "./ProjectPlan.ts";
import { makeProjectQueue } from "./ProjectQueue.ts";
import { makeProjectSafety } from "./ProjectSafety.ts";
import { makeProjectPermissions } from "./ProjectPermissions.ts";
import { projectCandidates, makeProjectJournal, makeProjectExchanges } from "./ProjectJournal.ts";
import { editTopics } from "./ProjectTopics.ts";
import * as DateTime from "effect/DateTime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import {
  CommandId,
  ThreadId,
  PROJECT_COORDINATOR_PREFIX,
  type ProjectCoordinatorSetup,
  type OrchestrationV2ServerCommand,
  type ServerProvider,
  type ModelSelection,
  type EnvironmentId,
  type ProjectId,
  type DashboardDirectory,
  ProjectOwnership,
  ProjectOwnershipChange,
  ProjectOwnershipError,
} from "@t3tools/contracts";
import {
  coordinatorReasoning,
  pilotAgentDefaults,
  eligibleCoordinatorProviders,
} from "@t3tools/shared/projectCoordinator";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

const isOwnershipError = Schema.is(ProjectOwnershipError);
const encodeChange = Schema.encodeEffect(Schema.fromJsonString(ProjectOwnershipChange));
const encodeState = Schema.encodeEffect(Schema.fromJsonString(ProjectOwnership));
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(ProjectOwnership));
const reject = (message: string) => new ProjectOwnershipError({ message });
const failure = (error: unknown) =>
  isOwnershipError(error)
    ? error
    : reject("Ownership could not be verified. Refresh before retrying.");

// One database is shared by independent authenticated WebSocket sessions.
type Listener = (affected: readonly ProjectId[]) => Effect.Effect<void>;
const listenersByDatabase = new WeakMap<SqlClient.SqlClient, Set<Listener>>();
export function makeProjectOwnership<E>(
  sql: SqlClient.SqlClient,
  registry: EnvironmentId,
  settings: Effect.Effect<{ readonly dashboardDirectory?: DashboardDirectory }, E>,
  isScratch?: (id: ProjectId) => Effect.Effect<boolean>,
  pilot = false,
) {
  const listeners = listenersByDatabase.get(sql) ?? new Set<Listener>();
  listenersByDatabase.set(sql, listeners);
  const read = Effect.fn("ProjectOwnership.read")(function* (projectId: ProjectId) {
    const [row] = yield* sql<{
      record: string;
    }>`SELECT o.record FROM project_ownership o JOIN project_ownership_members m USING(logical_id) WHERE m.project_id=${projectId}`;
    if (!row) return null;
    const state = yield* decode(row.record);
    if (state.registry !== registry)
      return yield* reject("This device is not the issuing registry.");
    return state;
  }, Effect.mapError(failure));

  const watch = (projectId: ProjectId) =>
    Stream.callback<void>(
      (queue) =>
        Effect.gen(function* () {
          const listener: Listener = (ids) =>
            ids.includes(projectId)
              ? Queue.offer(queue, undefined).pipe(Effect.asVoid)
              : Effect.void;
          yield* Effect.acquireRelease(
            Effect.sync(() => listeners.add(listener)),
            () => Effect.sync(() => listeners.delete(listener)),
          );
          yield* Queue.offer(queue, undefined);
        }),
      { bufferSize: 1, strategy: "sliding" },
    ).pipe(Stream.mapEffect(() => read(projectId)));
  const change = Effect.fn("ProjectOwnership.change")(
    function* (input: ProjectOwnershipChange, identity?: { actor: string; device: string }) {
      const { requestId, projectId, action, destination } = input;
      if (input.registry !== registry) return yield* reject("Registry mismatch.");
      const payload = yield* encodeChange(input);
      const [receipt] = yield* sql<{
        payload: string;
        result: string;
      }>`SELECT payload,result FROM project_ownership_requests WHERE request_id=${requestId}`;
      if (receipt) {
        if (receipt.payload !== payload) return yield* reject("Request ID already used.");
        const [restored] = yield* sql<{
          result: string;
          count: number | null;
        }>`SELECT json_extract(result,'$.decisionCount') AS count, CASE WHEN json_extract(result,'$.decisionCount') IS NULL THEN result ELSE json_set(json_remove(result,'$.decisionCount'),'$.decisionLog',json((SELECT json_group_array(json(record)) FROM (SELECT record FROM project_decision_entries WHERE logical_id=json_extract(r.result,'$.logicalId') AND ordinal<json_extract(r.result,'$.decisionCount') ORDER BY ordinal)))) END AS result FROM project_ownership_requests r WHERE request_id=${requestId}`;
        const state = yield* decode(restored!.result);
        if (restored!.count !== null && restored!.count !== state.decisionLog?.length)
          return yield* reject("Incomplete decision receipt.");
        return { state, affected: [] };
      }
      const current = yield* read(projectId);
      if (
        input.logicalId !== (current?.logicalId ?? null) ||
        input.revision !== (current?.revision ?? 0)
      )
        return yield* reject("Ownership changed. Refresh to continue.");
      const home = current?.home ?? projectId;
      const defaults =
        !current && pilot
          ? {
              agentSettings: pilotAgentDefaults(),
              permissionDefaults: {
                initial: "inherit" as const,
                maximum: "auto" as const,
                actor: identity?.actor ?? "pilot",
                device: identity?.device ?? registry,
                at: DateTime.formatIso(yield* DateTime.now),
                revision: 1,
              },
              capacity: {
                limit: 4 as const,
                agents: "topics" as const,
                actor: identity?.actor ?? "pilot",
                device: identity?.device ?? registry,
                at: DateTime.formatIso(yield* DateTime.now),
                revision: 1,
              },
            }
          : {};
      let next: ProjectOwnership;
      if (current?.coordinator && action === "prepare")
        return yield* reject("A bound coordinator requires a managed handoff.");
      if (action === "decision") {
        const inputDecision = input.decision;
        if (
          !current ||
          !inputDecision ||
          !identity ||
          current.owner !== projectId ||
          current.pending ||
          destination !== null ||
          requestId.length > 160
        )
          return yield* reject("Use the current owner to record a decision.");
        const log = current.decisionLog ?? [];
        const prior = log.find((d) => d.id === inputDecision.supersedes);
        const item = {
          ...inputDecision,
          question: inputDecision.question ?? prior?.question ?? null,
        };
        let answerId: string | undefined;
        if (
          log.some(
            (d) =>
              d.source === item.source &&
              d.statement === item.statement &&
              d.rationale === item.rationale &&
              d.question === item.question &&
              d.supersedes === item.supersedes &&
              !log.some((other) => other.supersedes === d.id),
          )
        )
          return yield* reject("This decision is already current. Review the register.");
        if (log.length >= 250)
          return yield* reject("This sandbox register has reached its history limit.");
        if (
          item.supersedes &&
          (!log.some((d) => d.id === item.supersedes) ||
            log.some((d) => d.supersedes === item.supersedes))
        )
          return yield* reject("Select a current decision.");
        if (
          !(yield* projectCandidates(sql, current)).some(
            (t) => t.id === item.source && !t.restricted,
          )
        )
          return yield* reject("Source thread unavailable.");
        if (item.question) {
          const [answer] = yield* sql<{
            id: string;
          }>`SELECT json_extract(record,'$.id') AS id FROM project_questions WHERE logical_id=${current.logicalId} AND message_id=${item.question} AND json_extract(record,'$.kind')='answer' AND json_extract(record,'$.sender')=${item.source} LIMIT 1`;
          if (
            !answer ||
            (prior?.question !== item.question && log.some((d) => d.question === item.question))
          )
            return yield* reject(
              "Select the original asking thread and an answered question not linked elsewhere.",
            );
          answerId = answer.id;
        }
        next = {
          ...current,
          revision: current.revision + 1,
          decisionLog: [
            ...log,
            {
              ...item,
              ...(answerId ? { answerId } : {}),
              ...identity,
              id: requestId,
              at: DateTime.formatIso(yield* DateTime.now),
            },
          ],
        };
      } else if (action === "aging") {
        if (
          !current ||
          current.pending ||
          current.owner !== projectId ||
          destination !== null ||
          !input.agingMinutes
        )
          return yield* reject("Open the owner workspace to change the queue interval.");
        next = { ...current, agingMinutes: input.agingMinutes, revision: current.revision + 1 };
      } else if (action === "topics") {
        if (
          !current ||
          current.pending ||
          current.owner !== projectId ||
          destination !== null ||
          !input.edit
        )
          return yield* reject("Open the registered owner workspace to organize threads.");
        const candidates = yield* projectCandidates(sql, current);
        const result = editTopics(
          current.topics,
          input.edit,
          candidates,
          current.coordinator?.ready ? current.coordinator.threadId : null,
          {
            ...identity,
            at: DateTime.formatIso(yield* DateTime.now),
            requestId,
            revision: current.revision + 1,
          },
        );
        if ("error" in result) return yield* reject(result.error);
        next = { ...current, topics: result.board, revision: current.revision + 1 };
      } else if (action === "release") {
        if (
          !current ||
          current.home !== projectId ||
          current.members.length !== 1 ||
          current.pending ||
          current.coordinator ||
          current.reservations?.length ||
          current.topics?.rows.length ||
          current.decisionLog?.length ||
          destination !== null
        )
          return yield* reject("Only an unused, standalone workspace can be released.");
        if (
          (yield* sql`SELECT 1 FROM project_journal WHERE logical_id=${current.logicalId} AND request_id LIKE 'note/%' UNION ALL SELECT 1 FROM project_questions WHERE logical_id=${current.logicalId} LIMIT 1`)
            .length
        )
          return yield* reject("Keep the project registered to retain access to its journal.");
        yield* sql`DELETE FROM project_ownership_members WHERE logical_id=${current.logicalId}`;
        next = { ...current, members: [], revision: current.revision + 1 };
      } else if (action === "reserve" || action === "initialize") {
        if (isScratch && (yield* isScratch(projectId)))
          return yield* reject("Promote Quick work before registering a project.");
        if (current?.pending)
          return yield* reject("Complete or cancel the transfer before reserving work.");
        if (!current && input.independent) {
          const directory = (yield* settings).dashboardDirectory;
          if (
            directory?.projects.some(
              (p) =>
                p.homeProjectId !== projectId &&
                p.members.some((m) => m.environmentId === registry && m.projectId === projectId),
            )
          )
            return yield* reject("Register the saved project group from its home workspace first.");
        }
        if (action === "initialize" && current) return yield* reject("Already registered.");
        if (destination !== null) return yield* reject("Choose a local workspace.");
        const available =
          yield* sql`SELECT project_id FROM projection_projects WHERE deleted_at IS NULL AND archived_at IS NULL AND project_id=${projectId}`;
        if (!available.length) return yield* reject("Workspace unavailable.");
        const branch = yield* Effect.sync(() => `t3/orchestration-${SecureRandom.uuidV4Unsafe()}`);
        const base: ProjectOwnership = current ?? {
          version: 1,
          registry,
          logicalId: yield* Effect.sync(() => SecureRandom.uuidV4Unsafe()),
          home,
          members: [home],
          owner: home,
          pending: null,
          ...defaults,
          revision: 0,
        };
        next =
          action === "initialize"
            ? { ...base, revision: 1 }
            : {
                ...base,
                revision: base.revision + 1,
                reservations: [
                  ...(base.reservations ?? []),
                  {
                    workspace: projectId,
                    branch,
                    ...(input.independent
                      ? {
                          start: input.independent,
                          threadId: ThreadId.make("independent:" + branch),
                        }
                      : {}),
                  },
                ],
              };
      } else if (action === "cancel") {
        if (!current?.pending || current.owner !== projectId || destination !== null)
          return yield* reject("Only the owner can cancel a pending transfer.");
        next = { ...current, pending: null, revision: current.revision + 1 };
      } else {
        const directory = (yield* settings).dashboardDirectory;
        const entry = directory?.projects.find((p) => p.homeProjectId === home);
        if (!entry || directory?.revision !== input.directoryRevision)
          return yield* reject("Save or refresh the project workspace list first.");
        if (action === "register" && entry.members.some((m) => m.environmentId !== registry))
          return yield* reject("Cross-device registration requires a verified destination.");
        const members = [
          home,
          ...entry.members.filter((m) => m.environmentId === registry).map((m) => m.projectId),
        ];
        if (
          new Set(members).size !== members.length ||
          directory.projects.some(
            (p) =>
              p.homeProjectId !== home &&
              (members.includes(p.homeProjectId) ||
                p.members.some(
                  (m) => m.environmentId === registry && members.includes(m.projectId),
                )),
          )
        )
          return yield* reject("Overlapping workspace membership.");
        const available =
          yield* sql`SELECT project_id FROM projection_projects WHERE deleted_at IS NULL AND archived_at IS NULL AND ${sql.in("project_id", members)}`;
        if (isScratch)
          for (const id of members)
            if (yield* isScratch(id))
              return yield* reject("Promote Quick work before registering a project.");
        if (available.length !== members.length)
          return yield* reject("A workspace is unavailable.");
        if (!current) {
          if (action !== "register" || destination !== null)
            return yield* reject("Register the home workspace first.");
          next = {
            version: 1,
            registry,
            logicalId: yield* Effect.sync(() => SecureRandom.uuidV4Unsafe()),
            home,
            members,
            owner: home,
            pending: null,
            ...defaults,
            revision: 1,
          };
        } else if (action === "membership") {
          if (
            projectId !== current.owner ||
            current.pending ||
            destination !== null ||
            !members.includes(current.owner)
          )
            return yield* reject("Resolve the owner and pending transfers first.");
          const removed = current.members.filter((id) => !members.includes(id));
          if ((current.topics?.rows.length || current.decisionLog?.length) && removed.length) {
            const gone = new Set(
              (yield* sql<{
                thread_id: string;
              }>`SELECT thread_id FROM orchestration_v2_projection_threads WHERE ${sql.in("project_id", removed)}`).map(
                (r) => r.thread_id,
              ),
            );
            if (
              current.decisionLog?.some((d) => gone.has(d.source)) ||
              current.topics?.rows.some((r) =>
                [r.id, r.parent, r.supervisor, ...r.references, ...r.dependsOn].some(
                  (id) => id && gone.has(id),
                ),
              )
            )
              return yield* reject(
                "Workspace referenced by project decisions, assignments or links. Keep its source available.",
              );
          }
          for (const id of current.members) {
            if (!members.includes(id))
              yield* sql`DELETE FROM project_ownership_members WHERE logical_id=${current.logicalId} AND project_id=${id}`;
          }
          for (const id of members) {
            if (!current.members.includes(id))
              yield* sql`INSERT INTO project_ownership_members(project_id,logical_id) VALUES(${id},${current.logicalId})`;
          }
          next = {
            ...current,
            ...(removed.length && current.topics
              ? { topics: { ...current.topics, undo: null } }
              : {}),
            members,
            revision: current.revision + 1,
          };
        } else {
          if (
            current.members.length !== members.length ||
            members.some((id) => !current.members.includes(id))
          )
            return yield* reject("Restore the registered workspace list before transferring.");
          if (
            action === "prepare" &&
            projectId === current.owner &&
            !current.pending &&
            destination &&
            destination !== projectId &&
            members.includes(destination)
          ) {
            next = { ...current, pending: destination, revision: current.revision + 1 };
          } else if (
            action === "confirm" &&
            current.pending === projectId &&
            destination === null
          ) {
            next = { ...current, owner: projectId, pending: null, revision: current.revision + 1 };
          } else return yield* reject("This workspace cannot perform that ownership change.");
        }
      }
      next = {
        ...next,
        history: [
          ...(current?.history ?? []),
          {
            at: DateTime.formatIso(yield* DateTime.now),
            revision: next.revision,
            actor: identity?.actor ?? "system",
            device: identity?.device ?? registry,
            action,
            subject: destination ?? projectId,
          },
        ].slice(-100),
      };
      const result = yield* encodeState(next);
      if (!current) {
        yield* sql`INSERT INTO project_ownership(logical_id,revision,record) VALUES(${next.logicalId},1,${result})`;
        for (const id of next.members)
          yield* sql`INSERT INTO project_ownership_members(project_id,logical_id) VALUES(${id},${next.logicalId})`;
      } else {
        const rows =
          yield* sql`UPDATE project_ownership SET revision=${next.revision},record=${result} WHERE logical_id=${current.logicalId} AND revision=${current.revision} RETURNING revision`;
        if (rows.length !== 1)
          return yield* reject("Concurrent ownership change. Refresh to continue.");
      }
      if (next.decisionLog?.length)
        yield* sql`INSERT OR IGNORE INTO project_decision_entries SELECT ${next.logicalId},d.key,d.value FROM json_each(${result},'$.decisionLog') d`;
      yield* sql`INSERT INTO project_ownership_requests(request_id,payload,result) VALUES(${requestId},${payload},CASE WHEN ${next.decisionLog?.length ?? 0}>0 THEN json_set(json_remove(${result},'$.decisionLog'),'$.decisionCount',${next.decisionLog?.length ?? 0}) ELSE ${result} END)`;
      return { state: next, affected: [...(current?.members ?? []), ...next.members] };
    },
    sql.withTransaction,
    admission(sql),
    Effect.tap(({ affected }) =>
      Effect.forEach([...listeners], (listener) => listener(affected), { discard: true }),
    ),
    Effect.map(({ state }) => state),
    Effect.mapError(failure),
  );
  const saveBinding = Effect.fn("ProjectOwnership.saveBinding")(function* (
    current: ProjectOwnership,
    next: ProjectOwnership,
  ) {
    const record = yield* encodeState(next);
    const changed =
      yield* sql`UPDATE project_ownership SET record=${record},revision=${next.revision} WHERE logical_id=${current.logicalId} AND revision=${current.revision} RETURNING revision`;
    if (changed.length !== 1) return yield* reject("Registration changed. Refresh and retry.");
    return next;
  });
  // Reserve a stable thread ID before dispatch. A lost reply reuses the same command receipt.
  const activate = Effect.fn("ProjectOwnership.activate")(function* <P, D>(
    input: ProjectCoordinatorSetup,
    catalog: Effect.Effect<readonly ServerProvider[], P>,
    dispatch: (
      command: Extract<OrchestrationV2ServerCommand, { type: "thread.create" }>,
    ) => Effect.Effect<unknown, D>,
  ) {
    const { projectId } = input;
    if (input.registry !== registry) return yield* reject("Registry mismatch.");
    const runtimeMode = input.runtimeMode ?? (pilot ? "auto" : "approval-required");
    const provider = eligibleCoordinatorProviders(yield* catalog, runtimeMode).find(
      (p) => p.instanceId === input.instanceId,
    );
    const model = provider?.models.find((m) => m.slug === input.model);
    if (!provider || !model)
      return yield* reject(
        "Choose an authenticated provider and available model supporting the selected permission mode.",
      );
    const control = coordinatorReasoning(provider, model);
    if (input.effort !== null && (!control || !control.options.some((o) => o.id === input.effort)))
      return yield* reject("Unsupported reasoning level.");
    if (provider.driver === "claudeAgent" && !input.effort)
      return yield* reject("Select low, medium or high reasoning.");
    const options = [
      ...(control && input.effort ? [{ id: control.id, value: input.effort }] : []),
      ...(provider.driver === "claudeAgent"
        ? [
            { id: "fastMode", value: false },
            { id: "ultracode", value: false },
          ]
        : []),
    ];
    const selection: ModelSelection = {
      instanceId: provider.instanceId,
      model: model.slug,
      ...(options.length ? { options } : {}),
    };
    const reserved = yield* sql.withTransaction(
      Effect.gen(function* () {
        const current = yield* read(projectId);
        if (
          !current ||
          current.logicalId !== input.logicalId ||
          current.owner !== projectId ||
          current.pending
        )
          return yield* reject("Confirm ownership on the project owner before setup.");
        const rows =
          yield* sql`SELECT project_id FROM projection_projects WHERE project_id=${projectId} AND deleted_at IS NULL AND archived_at IS NULL`;
        if (!rows.length) return yield* reject("Project unavailable.");
        if (current.coordinator) {
          const binding = current.coordinator;
          if (
            binding.runtimeMode !== runtimeMode ||
            binding.automaticSummary !== input.automaticSummary ||
            binding.modelSelection.instanceId !== input.instanceId ||
            binding.modelSelection.model !== input.model ||
            (binding.modelSelection.options?.find((o) => o.id === control?.id)?.value ?? null) !==
              input.effort
          )
            return yield* reject("Another setup was saved. Refresh the project.");
          return current;
        }
        if (current.revision !== input.revision)
          return yield* reject("Registration changed. Review setup again.");
        const threadId = ThreadId.make(
          PROJECT_COORDINATOR_PREFIX + (yield* Effect.sync(() => SecureRandom.uuidV4Unsafe())),
        );
        return yield* saveBinding(current, {
          ...current,
          revision: current.revision + 1,
          coordinator: {
            threadId,
            projectId,
            modelSelection: selection,
            automaticSummary: input.automaticSummary,
            runtimeMode,
            ready: false,
          },
        });
      }),
    );
    const binding = reserved.coordinator;
    if (!binding) return yield* reject("No coordinator reserved.");
    if (binding.ready) return reserved;
    yield* Effect.forEach([...listeners], (fn) => fn(reserved.members), { discard: true });
    yield* dispatch({
      type: "thread.create",
      commandId: CommandId.make(binding.threadId),
      threadId: binding.threadId,
      projectId,
      title: "Project orchestrator",
      titleRenamed: true,
      modelSelection: binding.modelSelection,
      runtimeMode: binding.runtimeMode,
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    const ready = yield* sql.withTransaction(
      Effect.gen(function* () {
        const current = yield* read(projectId);
        if (current?.coordinator?.threadId !== binding.threadId)
          return yield* reject("Binding changed.");
        if (current.coordinator.ready) return current;
        return yield* saveBinding(current, {
          ...current,
          revision: current.revision + 1,
          coordinator: { ...binding, ready: true },
        });
      }),
    );
    yield* Effect.forEach([...listeners], (fn) => fn(ready.members), { discard: true });
    return ready;
  }, Effect.mapError(failure));
  const publish = Effect.fn("ProjectOwnership.publish")(function* (
    snapshot: ProjectOwnership,
    entry: import("@t3tools/contracts").ProjectKnowledgeRevision,
  ) {
    const current = yield* read(snapshot.owner);
    if (
      !current ||
      current.logicalId !== snapshot.logicalId ||
      current.decisionLog?.at(-1)?.id !== snapshot.decisionLog?.at(-1)?.id ||
      current.owner !== snapshot.owner ||
      current.members.length !== snapshot.members.length ||
      current.members.some((id, i) => id !== snapshot.members[i]) ||
      !current.coordinator?.ready ||
      current.pending ||
      entry.threadId !== current.coordinator.threadId ||
      entry.version !== (current.knowledge?.at(-1)?.version ?? 0) + 1
    )
      return yield* reject("Project or revision changed.");
    const next = yield* saveBinding(current, {
      ...current,
      revision: current.revision + 1,
      knowledge: [...(current.knowledge ?? []).slice(-19), entry],
    });
    yield* Effect.forEach([...listeners], (fn) => fn(next.members), { discard: true });
    return next;
  }, Effect.mapError(failure));
  return {
    integrationAudit: Effect.fn("project.integrationAudit")(
      function* (
        project: ProjectId,
        logical: string,
        revision: number,
        identity: { actor: string; device: string },
        requestId: string,
        thread: string,
        tips: { target: string; head: string; incoming: string },
      ) {
        const live = yield* read(project);
        if (!live || live.logicalId !== logical || live.revision !== revision || live.pending)
          return yield* reject("Registration changed. Inspect Git before continuing.");
        const key = "integration:" + requestId;
        const rows = yield* sql<{
          sequence: number;
        }>`INSERT INTO project_safety(logical_id,request_id,category,peer,payload,actor,device) VALUES(${logical},${key},'integration',${thread},json_object('workspace',${project},'target',${tips.target},'head',${tips.head},'incoming',${tips.incoming},'revision',${revision}),${identity.actor},${identity.device}) ON CONFLICT DO NOTHING RETURNING sequence`;
        if (!rows[0]) return yield* reject("Approval already recorded. Refresh the comparison.");
        return rows[0].sequence;
      },
      sql.withTransaction,
      Effect.mapError(failure),
    ),
    integrationResult: Effect.fn("project.integrationResult")(function* (
      sequence: number,
      outcome: "verified" | "unconfirmed" | "observed",
    ) {
      const result =
        yield* sql`INSERT INTO project_batch_observation(sequence,closed,outcomes) SELECT sequence,1,json_object('result',${outcome},'at',CURRENT_TIMESTAMP) FROM project_safety WHERE category='integration' AND sequence=${sequence} ON CONFLICT DO NOTHING RETURNING sequence`;
      if (!result.length) return yield* reject("Integration outcome already recorded or missing.");
    }, Effect.mapError(failure)),
    integrationPending: Effect.fn("project.integrationPending")(function* (
      logical: string,
      thread: string,
      project: ProjectId,
      target: string,
      head: string,
    ) {
      return yield* sql<{
        sequence: number;
      }>`SELECT s.sequence FROM project_safety s LEFT JOIN project_batch_observation b ON b.sequence=s.sequence WHERE b.sequence IS NULL AND s.logical_id=${logical} AND s.category='integration' AND s.peer=${thread} AND json_extract(s.payload,'$.workspace')=${project} AND json_extract(s.payload,'$.target')=${target} AND json_extract(s.payload,'$.incoming')=${head}`;
    }, Effect.mapError(failure)),
    plan: makePlan(
      sql,
      registry,
      read,
      saveBinding,
      (affected) => Effect.forEach([...listeners], (fn) => fn(affected), { discard: true }),
      pilot,
    ),
    read,
    change,
    watch,
    activate,
    publish,
    journal: makeProjectJournal(sql, read),
    queue: makeProjectQueue(sql, read),
    safety: makeProjectSafety(sql, read),
    permissions: makeProjectPermissions(sql, read),
    exchanges: makeProjectExchanges(sql, read),
  };
}
