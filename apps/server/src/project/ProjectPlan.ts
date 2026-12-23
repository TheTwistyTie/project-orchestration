import type { initialBrief } from "./ProjectKnowledge.ts";
import { RuntimeMode, isRuntimeModeAbove } from "@t3tools/contracts";
import { admission, checkCapacity, initialMode } from "./ProjectCapacity.ts";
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
const isMode = Schema.is(RuntimeMode);
import type * as SqlClient from "effect/sql/SqlClient";
import { editTopics } from "@t3tools/shared/projectTopics";
import { projectCandidates } from "./ProjectJournal.ts";
type Create = Extract<OrchestrationV2ServerCommand, { type: "thread.create" }>;
const fail = (message: string) => new ProjectOwnershipError({ message });
const known = Schema.is(ProjectOwnershipError);
export function makePlan<E>(
  sql: SqlClient.SqlClient,
  registry: EnvironmentId,
  read: (id: ProjectId) => Effect.Effect<ProjectOwnership | null, ProjectOwnershipError>,
  save: (current: ProjectOwnership, next: ProjectOwnership) => Effect.Effect<ProjectOwnership, E>,
  notify: (members: readonly ProjectId[]) => Effect.Effect<void>,
) {
  return Effect.fn("project.plan")(
    function* <D>(
      request: ProjectPlanRequest,
      dispatch: (command: Create) => Effect.Effect<unknown, D>,
      send?: (command: PlanMessage) => Effect.Effect<unknown, D>,
      identity?: { actor: string; device: string },
      loadBrief?: (id: ThreadId) => Effect.Effect<ReturnType<typeof initialBrief>, never>,
      copyBrief?: import("./ProjectBrief.ts").CopyBrief,
      cancelStart?: import("../orchestration-v2/EventSink.ts").EventSinkV2Shape["commitRejectedCommand"],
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
      const getBrief = Effect.gen(function* () {
        const value = loadBrief ? yield* loadBrief(coordinator.threadId) : null;
        if (!value) return yield* fail("Original brief unavailable. Review the conversation.");
        return value;
      });
      const revision = state.revision + 1;
      const next = { ...state, revision };
      if (op.type === "withdrawReview") {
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
      } else if (op.type === "permissionDefaults") {
        if (!identity || isRuntimeModeAbove(op.initial, op.maximum))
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
          dependencies.some((id) => !state.topics?.rows.some((row) => row.id === id && row.kind))
        )
          return yield* fail("Choose distinct existing topics as prerequisites.");
        const active = plans.filter((p) => p.status !== "submitted");
        if (active.length >= 100) return yield* fail("Project plan limit reached.");
        if (active.some((p) => p.title === op.draft.title && p.objective === op.draft.objective))
          return yield* fail("This proposal already exists.");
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
            modelSelection: coordinator.modelSelection,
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
        } else if (op.type === "discard" && !item.assignment && item.status !== "submitted")
          next.plans = plans.filter((p) => p !== item);
        else if (op.type === "approve" && item.status === "proposed" && identity) {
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
