import {
  agentRoles,
  agentSelection,
  coordinatorReasoning,
  eligibleCoordinatorProviders,
} from "@t3tools/shared/projectCoordinator";
import type { ServerProvider } from "@t3tools/contracts";
import type { initialBrief } from "./ProjectKnowledge.ts";
import { ModelSelection, RuntimeMode, isRuntimeModeAbove } from "@t3tools/contracts";
import { admission, checkCapacity, initialMode } from "./ProjectCapacity.ts";
import { projectHealth } from "./ProjectHealth.ts";
import * as Clock from "effect/Clock";
import { MessageId } from "@t3tools/contracts";
import { evaluateObjectives } from "./ProjectObjectives.ts";
import { oversight } from "./ProjectOversight.ts";
import { delegatePlan, type PlanMessage } from "./PlanDelegation.ts";
import {
  CommandId,
  ThreadId,
  ProjectOwnershipError,
  type ProjectPlanRequest,
  type EnvironmentId,
  type ProjectId,
  type ProjectOwnership,
  type OrchestrationV2ServerCommand,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
const decodeLiveModel = Schema.decodeEffect(Schema.fromJsonString(ModelSelection));
const isMode = Schema.is(RuntimeMode);
import type * as SqlClient from "effect/sql/SqlClient";
import { editTopics } from "@t3tools/shared/projectTopics";
import { projectCandidates } from "./ProjectJournal.ts";
type Create = Extract<OrchestrationV2ServerCommand, { type: "thread.create" }>;
const fail = (message: string) => new ProjectOwnershipError({ message });
const known = Schema.is(ProjectOwnershipError);
const validateChoice = Effect.fn("project.validateAgentChoice")(function* (
  available: readonly ServerProvider[],
  choice: import("@t3tools/contracts").ProjectAgentSettings["topic"],
  selected: ModelSelection,
  role: string,
) {
  const provider = available.find((p) => p.instanceId === selected.instanceId);
  const model = provider?.models.find((m) => m.slug === selected.model);
  if (!provider || !model) return yield* fail("Select an available model for " + role + ".");
  const control = coordinatorReasoning(provider, model);
  const effort =
    choice.effort === "inherit"
      ? provider.driver === "claudeAgent"
        ? "medium"
        : null
      : choice.effort;
  if (effort && !control?.options.some((o) => o.id === effort))
    return yield* fail("Unsupported reasoning level for " + role + ".");
  return {
    ...choice,
    model: {
      instanceId: provider.instanceId,
      model: model.slug,
      options: [
        ...(control && effort ? [{ id: control.id, value: effort }] : []),
        ...(provider.driver === "claudeAgent"
          ? [
              { id: "fastMode", value: false },
              { id: "ultracode", value: false },
            ]
          : []),
      ],
    },
  };
});
export function makePlan<E>(
  sql: SqlClient.SqlClient,
  registry: EnvironmentId,
  read: (id: ProjectId) => Effect.Effect<ProjectOwnership | null, ProjectOwnershipError>,
  save: (current: ProjectOwnership, next: ProjectOwnership) => Effect.Effect<ProjectOwnership, E>,
  notify: (members: readonly ProjectId[]) => Effect.Effect<void>,
  pilot = false,
) {
  return Effect.fn("project.plan")(
    function* <D, P = never>(
      request: ProjectPlanRequest,
      dispatch: (command: Create) => Effect.Effect<unknown, D>,
      send?: (command: PlanMessage) => Effect.Effect<unknown, D>,
      identity?: { actor: string; device: string },
      loadBrief?: (id: ThreadId) => Effect.Effect<ReturnType<typeof initialBrief>, never>,
      copyBrief?: import("./ProjectBrief.ts").CopyBrief,
      cancelStart?: import("../orchestration-v2/EventSink.ts").EventSinkV2Shape["commitRejectedCommand"],
      catalog?: Effect.Effect<readonly ServerProvider[], P>,
    ) {
      const { operation: op, projectId } = request;
      const state = yield* read(projectId);
      if (
        !state ||
        registry !== request.registry ||
        state.owner !== projectId ||
        state.pending ||
        state.logicalId !== request.logicalId ||
        !state.coordinator?.ready ||
        state.revision !== request.revision
      )
        return yield* fail("Refresh the owner dashboard before changing this plan.");
      if (
        !(yield* sql`SELECT project_id FROM projection_projects WHERE project_id=${projectId} AND deleted_at IS NULL AND archived_at IS NULL`)
          .length
      )
        return yield* fail("The plan workspace is unavailable.");
      let base = state;
      const plans = state.plans ?? [];
      const coordinator = state.coordinator;
      if (op.type === "reconcile") {
        if (!pilot || !identity || !send) return yield* fail("Local Pilot only.");
        const health = yield* projectHealth(
          sql,
          state,
          yield* oversight(sql, state),
          yield* Clock.currentTimeMillis,
        );
        if (!health?.recover || health.alert !== op.key) return state;
        yield* send({
          type: "message.dispatch",
          commandId: CommandId.make(op.key),
          messageId: MessageId.make(op.key),
          threadId: coordinator.threadId,
          text: op.key.includes(":stale:")
            ? "A worker has shown no progress for twenty minutes. Check current activity and background commands. Do not interrupt, restart, or duplicate work. If intervention is needed, tell the user which topic is affected and why. Otherwise end the turn."
            : "The approved project became idle. Reconcile current goals, latest review results and delivery receipts. Verify completed work before accepting it. Only queue ready approved work with no prior delivery. Respect stops, holds, limits and approvals. Do not retry blocked assignments or poll. Tell the user what resumed or exactly why progress stopped.",
          attachments: [],
          createdBy: "agent",
          creationSource: "server",
          explicitQueue: true,
          dispatchMode: { type: "queue_after_active" },
          notification: {
            source: { kind: "system" },
            summary: "Project recovery",
            outcome: "unknown",
          },
        });
        return state;
      }
      const getBrief = Effect.gen(function* () {
        const value = loadBrief ? yield* loadBrief(coordinator.threadId) : null;
        if (!value) return yield* fail("Original brief unavailable. Review the conversation.");
        return value;
      });
      const revision = state.revision + 1;
      const next = { ...state, revision };
      const permissionCeiling = Effect.gen(function* () {
        let maximumMode: RuntimeMode = "approval-required";
        if (state.permissionDefaults) {
          const [parent] = yield* sql<{
            runtime_mode: string;
          }>`SELECT runtime_mode FROM orchestration_v2_projection_threads WHERE thread_id=${coordinator.threadId} AND project_id=${projectId} AND deleted_at IS NULL AND archived_at IS NULL AND json_extract(payload_json,'$.pendingRestriction') IS NULL`;
          if (!isMode(parent?.runtime_mode))
            return yield* fail("Check orchestrator permissions before approval.");
          maximumMode = initialMode(state, parent.runtime_mode);
        }
        return maximumMode;
      });
      const resolveModel = Effect.fn("project.resolvePlanModel")(function* (
        autoTarget?: typeof import("@t3tools/contracts").ProjectAutoTarget.Type,
      ) {
        // The binding describes first launch. A later composer change belongs to the live thread.
        let inherited = coordinator.modelSelection;
        let topicChoice = state.agentSettings?.topic;
        if (topicChoice?.auto) {
          if (!autoTarget || !catalog)
            return yield* fail(
              "Auto needs a capability-based provider, model and reason from the orchestrator.",
            );
          const available = eligibleCoordinatorProviders(
            yield* catalog.pipe(Effect.mapError(() => fail("Provider catalog unavailable."))),
            initialMode(state, coordinator.runtimeMode),
          );
          topicChoice = yield* validateChoice(
            available,
            topicChoice,
            { instanceId: autoTarget.providerInstanceId, model: autoTarget.model },
            "topic",
          );
        } else if (autoTarget)
          return yield* fail("This project has a fixed or inherited topic model.");
        if (topicChoice && !topicChoice.model) {
          const [live] = yield* sql<{
            model: string | null;
          }>`SELECT json_extract(payload_json,'$.modelSelection') model FROM orchestration_v2_projection_threads WHERE thread_id=${coordinator.threadId} AND project_id=${state.owner}`;
          if (live?.model)
            inherited = yield* decodeLiveModel(live.model).pipe(
              Effect.mapError(() => fail("Cannot verify the current orchestrator model.")),
            );
        }
        return agentSelection(inherited, topicChoice);
      });
      if (op.type === "outline") {
        if (!identity || state.agentSettings?.individualApprovals || state.capacity?.manual)
          return yield* fail("This project uses individual topic proposals.");
        const names = new Set(
          plans.filter((p) => p.status !== "proposed").map((p) => p.title.trim().toLowerCase()),
        );
        for (const [index, section] of op.outline.sections.entries()) {
          const name = section.title.trim().toLowerCase();
          const after = [
            ...(section.after ?? []),
            ...(section.softAfter ?? []),
            ...(section.milestoneAfter ?? []),
          ];
          const existing = section.dependsOn ?? [];
          if (
            names.has(name) ||
            new Set(after).size !== after.length ||
            after.some((n) => n < 1 || n > index) ||
            new Set(existing).size !== existing.length ||
            after.length + existing.length > 16 ||
            existing.some((id) => !state.topics?.rows.some((t) => t.id === id && t.kind))
          )
            return yield* fail(
              "Use distinct section names and reference only earlier section numbers (starting at 1) or existing topics.",
            );
          names.add(name);
          yield* resolveModel(section.autoTarget);
        }
        next.outline = { ...op.outline, coordinator: coordinator.threadId, version: revision };
      } else if (op.type === "discardOutline" || op.type === "approveOutline") {
        const outline = state.outline;
        if (
          !identity ||
          !outline ||
          outline.version !== op.version ||
          outline.coordinator !== coordinator.threadId
        )
          return yield* fail("Review the latest outline in chat.");
        delete next.outline;
        if (op.type === "approveOutline") {
          if (state.capacity?.manual || state.agentSettings?.individualApprovals)
            return yield* fail("Review the changed approval settings.");
          const retained = plans.filter(
            (p) => p.status !== "proposed" || p.coordinator !== coordinator.threadId || p.brief,
          );
          if (
            retained.filter((p) => p.status !== "submitted").length + outline.sections.length >
            100
          )
            return yield* fail("Project plan limit reached.");
          const maximumMode = yield* permissionCeiling;
          const approval = {
            ...identity,
            maximumMode,
            at: DateTime.formatIso(yield* DateTime.now),
            revision,
          };
          const ids: ThreadId[] = [];
          for (const section of outline.sections) {
            const dependsOn = [
              ...(section.dependsOn ?? []),
              ...(section.after ?? []).map((n) => ids[n - 1]!),
              ...(section.milestoneAfter ?? []).map((n) => ids[n - 1]!),
            ];
            if (
              section.dependsOn?.some(
                (id) => !state.topics?.rows.some((t) => t.id === id && t.kind),
              ) ||
              retained.some(
                (p) => p.title.trim().toLowerCase() === section.title.trim().toLowerCase(),
              )
            )
              return yield* fail("The project changed. Revise the outline in chat.");
            const id = ThreadId.make(
              "planned-" + (yield* Effect.sync(() => SecureRandom.uuidV4Unsafe())),
            );
            retained.push({
              id,
              coordinator: coordinator.threadId,
              version: 1,
              status: "approved",
              approval,
              title: section.title,
              objective: section.objective,
              priority: section.priority ?? 4,
              kind: section.kind ?? "task",
              dependsOn,
              ...(section.softAfter?.length
                ? { advisory: section.softAfter.map((n) => ids[n - 1]!) }
                : {}),
              ...(section.milestoneAfter?.length
                ? { milestones: section.milestoneAfter.map((n) => ids[n - 1]!) }
                : {}),
              modelSelection: yield* resolveModel(section.autoTarget),
              ...(section.autoTarget ? { modelReason: section.autoTarget.reason } : {}),
            });
            ids.push(id);
          }
          next.plans = retained;
        }
      } else if (op.type === "notifyApproval") {
        if (
          !identity ||
          !plans.some(
            (p) =>
              p.id === op.id &&
              p.coordinator === coordinator.threadId &&
              p.status === "approved" &&
              p.approval,
          )
        )
          return yield* fail("Refresh the approved plan.");
        return state;
      } else if (op.type === "approveSet") {
        const ids = new Set(op.ids);
        const selected = plans.filter((p) => ids.has(p.id));
        if (
          !identity ||
          !ids.size ||
          selected.length !== op.ids.length ||
          (state.agentSettings?.individualApprovals && ids.size !== 1) ||
          selected.some(
            (p) => p.coordinator !== coordinator.threadId || p.status !== "proposed" || p.brief,
          )
        )
          return yield* fail("Review the current topic proposals before approving.");
        for (const p of selected) {
          if (
            p.dependsOn?.some(
              (id) =>
                !ids.has(id) &&
                !state.topics?.rows.some((t) => t.kind && t.id === id) &&
                !plans.some(
                  (other) =>
                    other.id === id &&
                    other.coordinator === coordinator.threadId &&
                    other.status === "approved",
                ),
            )
          )
            return yield* fail("Approve prerequisite topics first or include them in this plan.");
        }
        const maximumMode = yield* permissionCeiling;
        const approval = {
          ...identity,
          maximumMode,
          at: DateTime.formatIso(yield* DateTime.now),
          revision,
        };
        next.plans = plans.map((p) => (ids.has(p.id) ? { ...p, status: "approved", approval } : p));
      } else if (op.type === "withdrawReview") {
        const entry = state.failureReviews?.find((r) => r.revision === op.revision);
        if (
          !identity ||
          !entry ||
          entry.withdrawn ||
          state.failureReviews?.some(
            (r) =>
              r.revision > entry.revision &&
              r.source === entry.source &&
              r.id === entry.id &&
              r.run === entry.run &&
              r.outcome === entry.outcome,
          )
        )
          return yield* fail("Review changed.");
        next.failureReviews = [
          ...(state.failureReviews ?? []),
          {
            ...entry,
            ...identity,
            at: DateTime.formatIso(yield* DateTime.now),
            revision,
            withdrawn: true,
          },
        ];
      } else if (op.type === "resolveFailure") {
        const row = (yield* oversight(sql, state)).find((r) => r.id === op.id);
        if (
          !identity ||
          !row ||
          row.run !== op.run ||
          !row.failures.some((f) => f.source === op.source && f.outcome === op.outcome) ||
          !op.reason.trim()
        )
          return yield* fail("Outcome changed. Review the current run.");
        const { type: _, ...record } = op;
        next.failureReviews = [
          ...(state.failureReviews ?? []),
          { ...record, ...identity, revision, at: DateTime.formatIso(yield* DateTime.now) },
        ];
      } else if (op.type === "agentSettings") {
        if (!identity || !catalog) return yield* fail("Project settings access required.");
        const available = eligibleCoordinatorProviders(
          yield* catalog.pipe(Effect.mapError(() => fail("Provider catalog unavailable."))),
          initialMode(state, coordinator.runtimeMode),
        );
        const settings = { ...op.settings };
        for (const role of agentRoles) {
          const choice = settings[role];
          const selected = choice.model;
          if (!selected) continue;
          if (choice.auto) return yield* fail("Choose either Auto or a fixed model.");
          settings[role] = yield* validateChoice(available, choice, selected, role);
        }
        next.agentSettings = settings;
      } else if (op.type === "permissionDefaults") {
        if (!identity || (op.initial !== "inherit" && isRuntimeModeAbove(op.initial, op.maximum)))
          return yield* fail("Choose a default within the delegation limit.");
        next.permissionDefaults = {
          initial: op.initial,
          maximum: op.maximum,
          ...identity,
          at: DateTime.formatIso(yield* DateTime.now),
          revision,
        };
      } else if (op.type === "capacity") {
        if (!identity) return yield* fail("Operator identity required.");
        next.capacity = {
          limit: op.limit,
          agents: op.agents,
          manual: op.agents === "off" && (op.manual ?? state.capacity?.manual ?? false),
          contextBudget: op.contextBudget ?? state.capacity?.contextBudget ?? 12000,
          ...identity,
          at: DateTime.formatIso(yield* DateTime.now),
          revision,
        };
      } else if (op.type === "accept" || op.type === "reopen") {
        if (!identity) return yield* fail("Operator identity required.");
        const signals = yield* oversight(sql, state);
        const topic = state.topics?.rows.find((t) => t.id === op.id && t.kind);
        const objective = evaluateObjectives(state, signals).find((t) => t.id === op.id);
        if (
          !topic ||
          !objective ||
          signals.find((s) => s.id === op.id)?.run !== op.run ||
          !(op.type === "accept"
            ? objective.canAccept
            : state.objectives?.findLast((a) => a.id === op.id)?.accepted)
        )
          return yield* fail("Review the current run, unresolved work and dependencies first.");
        next.objectives = [
          ...(state.objectives ?? []),
          {
            ...identity,
            id: op.id,
            run: op.run,
            at: DateTime.formatIso(yield* DateTime.now),
            revision,
            accepted: op.type === "accept",
            dependencies: topic.dependsOn,
          },
        ];
      } else if (op.type === "propose") {
        const dependencies = op.draft.dependsOn ?? [];
        if (
          new Set(dependencies).size !== dependencies.length ||
          dependencies.some(
            (id) =>
              !state.topics?.rows.some((row) => row.id === id && row.kind) &&
              !plans.some(
                (p) =>
                  p.id === id &&
                  p.coordinator === coordinator.threadId &&
                  !p.brief &&
                  (p.status === "proposed" || p.status === "approved"),
              ),
          )
        )
          return yield* fail(
            "Choose distinct existing topics or earlier proposals as prerequisites.",
          );
        const active = plans.filter((p) => p.status !== "submitted");
        if (active.length >= 100) return yield* fail("Project plan limit reached.");
        if (active.some((p) => p.title === op.draft.title && p.objective === op.draft.objective))
          return yield* fail("This proposal already exists.");
        const modelSelection = yield* resolveModel(op.autoTarget);
        next.plans = [
          ...plans.filter((p) => p.status === "submitted"),
          ...active,
          {
            ...op.draft,
            ...(op.includeBrief ? { brief: (yield* getBrief).reference } : {}),
            id: ThreadId.make("planned-" + (yield* Effect.sync(() => SecureRandom.uuidV4Unsafe()))),
            coordinator: coordinator.threadId,
            version: 1,
            status: "proposed",
            modelSelection,
            ...(op.autoTarget ? { modelReason: op.autoTarget.reason } : {}),
          },
        ];
      } else {
        const item = plans.find((p) => p.id === op.id);
        if (!item || item.coordinator !== coordinator.threadId)
          return yield* fail("Review the current coordinator and plan.");
        if (
          item.assignment &&
          (item.assignment.host !== registry || item.assignment.project !== projectId)
        )
          return yield* fail("Review this assignment on its original host.");
        if (
          item.brief &&
          ["approve", "create", "reserve"].includes(op.type) &&
          (yield* getBrief).reference.digest !== item.brief.digest
        )
          return yield* fail("Brief changed. Discard the obsolete plan and review a new proposal.");
        if (op.type === "reserve" && item.status === "created" && !item.assignment && identity) {
          yield* checkCapacity(sql, state);
          yield* delegatePlan(sql, state, item);
          const previous =
            yield* sql`SELECT status FROM orchestration_command_receipts WHERE command_id=${"plan-start:" + item.id} AND status='accepted' AND aggregate_id=${item.id} AND command_type='message.dispatch'`;
          const assignment = {
            host: registry,
            project: projectId,
            command: previous.length
              ? "plan-start:" + item.id
              : "plan-start:" + item.id + ":" + SecureRandom.uuidV4Unsafe(),
            ...identity,
            revision,
            at: DateTime.formatIso(yield* DateTime.now),
          };
          next.plans = plans.map((p) => (p === item ? { ...p, assignment } : p));
        } else if (
          (op.type === "releaseSlot" || op.type === "cancelStart") &&
          item.assignment &&
          item.status === "created" &&
          identity
        ) {
          if (op.type === "cancelStart") {
            if (!cancelStart || !item.assignment.attempted)
              return yield* fail("No attempted start to cancel.");
            const receipt = yield* cancelStart({
              commandId: CommandId.make(item.assignment.command),
              threadId: item.id,
              commandType: "message.dispatch",
              error: "Cancelled by operator before delivery.",
              rejectedAt: yield* DateTime.now,
            });
            if (
              receipt.status !== "rejected" ||
              receipt.threadId !== item.id ||
              receipt.commandType !== "message.dispatch"
            )
              return yield* fail("Delivery already recorded. Check the topic and reconcile.");
          }
          const delivered = yield* sql<{
            status: string;
          }>`SELECT status FROM orchestration_command_receipts WHERE command_id=${item.assignment.command}`;
          if (item.assignment.attempted && delivered[0]?.status !== "rejected")
            return yield* fail(
              "A start may have reached this host. Check the original command before releasing.",
            );
          if (delivered[0]?.status === "accepted")
            return yield* fail("This assignment was delivered. Reconcile it before continuing.");
          const { assignment: _, ...rest } = item;
          next.plans = plans.map((p) => (p === item ? rest : p));
        } else if (op.type === "discard" && !item.assignment && item.status !== "submitted") {
          if (item.status !== "created" && plans.some((p) => p.dependsOn?.includes(item.id)))
            return yield* fail("Discard dependent proposals first.");
          next.plans = plans.filter((p) => p !== item);
        } else if (op.type === "approve" && item.status === "proposed" && identity) {
          const approval = { ...identity, at: DateTime.formatIso(yield* DateTime.now), revision };
          next.plans = plans.map((p) => (p === item ? { ...p, status: "approved", approval } : p));
        } else if (op.type === "create" && item.status === "approved" && item.approval) {
          if (item.dependsOn?.length) {
            const live = yield* projectCandidates(sql, state);
            if (
              item.dependsOn.some(
                (id) =>
                  !state.topics?.rows.some((r) => r.id === id && r.kind) ||
                  !live.some((t) => t.id === id && !t.restricted && t.eligible),
              )
            )
              return yield* fail(
                "A prerequisite is unavailable. Review it before creating a topic.",
              );
          }
          let runtimeMode: RuntimeMode = "approval-required";
          if (state.permissionDefaults) {
            const [parent] = yield* sql<{
              runtime_mode: string;
            }>`SELECT runtime_mode FROM orchestration_v2_projection_threads WHERE thread_id=${coordinator.threadId} AND project_id=${projectId} AND deleted_at IS NULL AND archived_at IS NULL AND json_extract(payload_json,'$.pendingRestriction') IS NULL`;
            if (!isMode(parent?.runtime_mode))
              return yield* fail("Check the coordinator’s permissions before creating this topic.");
            runtimeMode = initialMode(state, parent.runtime_mode);
          }
          if (
            item.approval.maximumMode &&
            isRuntimeModeAbove(runtimeMode, item.approval.maximumMode)
          )
            return yield* fail(
              "Permissions increased since approval. Restore the original permissions or review a new proposal.",
            );
          yield* dispatch({
            type: "thread.create",
            commandId: CommandId.make("plan-create:" + item.id),
            threadId: item.id,
            projectId,
            title: item.title,
            titleRenamed: true,
            modelSelection: item.modelSelection,
            runtimeMode,
            interactionMode: "default",
            worktreePath: null,
            branch: null,
            createdBy: "user",
            creationSource: "web",
          });
          const result = editTopics(
            state.topics,
            { type: "define", id: item.id, priority: item.priority, kind: item.kind },
            yield* projectCandidates(sql, state),
            coordinator.threadId,
            {
              ...identity,
              requestId: "plan:" + item.id,
              at: DateTime.formatIso(yield* DateTime.now),
              revision,
            },
          );
          if ("error" in result) return yield* fail(result.error);
          next.topics = result.board;
          if (item.dependsOn?.length) {
            const linked = editTopics(
              result.board,
              { type: "links", id: item.id, dependsOn: item.dependsOn, references: [] },
              yield* projectCandidates(sql, state),
              coordinator.threadId,
              {
                ...identity,
                requestId: "links:" + item.id,
                at: DateTime.formatIso(yield* DateTime.now),
                revision,
              },
            );
            if ("error" in linked) return yield* fail(linked.error);
            next.topics = linked.board;
          }
          next.plans = plans.map((p) =>
            p === item ? { ...p, status: "created", initialMode: runtimeMode } : p,
          );
        } else if (
          op.type === "submit" &&
          item.assignment &&
          send &&
          identity &&
          item.status === "created" &&
          item.approval
        ) {
          if (item.dependsOn?.length && !op.prerequisitesAccepted)
            return yield* fail("Confirm that prerequisite objectives have been met.");
          const [receipt] = yield* sql<{
            status: string;
          }>`SELECT status FROM orchestration_command_receipts WHERE command_id=${item.assignment.command} AND aggregate_id=${item.id} AND command_type='message.dispatch'`;
          if (receipt?.status === "rejected")
            return yield* fail(
              "The host rejected the previous request. Release and reserve a fresh slot after review.",
            );
          // A committed start can outlive a lost reply or failed owner-record write.
          // Reconcile the receipt without re-dispatching or needing another free slot.
          const dispatcher = item.assignment.dispatcher ?? {
            ...identity,
            at: DateTime.formatIso(yield* DateTime.now),
          };
          if (!receipt) {
            yield* checkCapacity(sql, state, item.id);
            const original = item.brief ? yield* getBrief : null;
            if (item.brief && original?.reference.digest !== item.brief.digest)
              return yield* fail("Original brief changed. Review a new plan.");
            if (original && !copyBrief) return yield* fail("Brief sharing unavailable.");
            const command = yield* delegatePlan(
              sql,
              state,
              item,
              original && copyBrief
                ? yield* copyBrief(item.coordinator, item.id, item.assignment.command, original)
                : null,
            );
            if (!item.assignment.attempted) {
              base = yield* save(state, {
                ...state,
                revision,
                history: [
                  ...(state.history ?? []),
                  {
                    ...identity,
                    revision,
                    at: dispatcher.at,
                    action: "submit-attempted",
                    subject: item.id,
                  },
                ].slice(-100),
                plans: plans.map((p) =>
                  p === item
                    ? { ...item, assignment: { ...item.assignment!, attempted: true, dispatcher } }
                    : p,
                ),
              });
              yield* notify(state.members);
              next.revision = base.revision + 1;
            }
            yield* send(command).pipe(
              Effect.mapError(() =>
                fail(
                  "Check the topic for delivery before retrying. The workspace, model and permissions must still match the approved plan.",
                ),
              ),
            );
          }
          const submission = {
            ...dispatcher,
            ...(receipt
              ? { reconciledBy: { ...identity, at: DateTime.formatIso(yield* DateTime.now) } }
              : {}),
            ...(op.prerequisitesAccepted ? { prerequisitesAccepted: true as const } : {}),
            revision: next.revision,
          };
          next.plans = plans.map((p) =>
            p === item
              ? {
                  ...p,
                  assignment: { ...item.assignment!, attempted: true, dispatcher },
                  status: "submitted",
                  submission,
                }
              : p,
          );
        } else return yield* fail("This plan has already changed.");
      }
      if (identity)
        next.history = [
          ...(base.history ?? []),
          {
            ...identity,
            at: DateTime.formatIso(yield* DateTime.now),
            revision: next.revision,
            action:
              op.type === "submit" &&
              next.plans?.find((p) => p.id === op.id)?.submission?.reconciledBy
                ? "submit-reconciled"
                : op.type,
            subject: "id" in op ? op.id : op.type === "propose" ? op.draft.title : projectId,
          },
        ].slice(-100);
      return yield* save(base, next).pipe(
        Effect.mapError((e) =>
          op.type === "create"
            ? fail("A thread may already exist. Refresh before retrying or discarding this plan.")
            : op.type === "submit"
              ? fail("The task may already be submitted. Check its thread before retrying.")
              : e,
        ),
      );
    },
    admission(sql),
    Effect.tap((state) => notify(state.members)),
    Effect.mapError((e) =>
      known(e)
        ? e
        : fail("Check the plan status before retrying. Creation retries reuse the same thread."),
    ),
  );
}
