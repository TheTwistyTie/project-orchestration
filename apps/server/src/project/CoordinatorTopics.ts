import {
  NonNegativeInt,
  ThreadId,
  ProjectOwnershipError,
  ProjectAutoTarget,
  ProjectOutline,
  type ServerProvider,
  type ProjectId,
  type EnvironmentId,
  type OrchestrationV2ServerCommand,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import { makeProjectOwnership } from "./ProjectOwnership.ts";

import { oversight } from "./ProjectOversight.ts";
import { evaluateObjectives } from "./ProjectObjectives.ts";

export const GoalInput = Schema.Struct({
  action: Schema.Literals(["goals", "complete", "questions", "answer", "dismiss", "escalate"]),
  messageId: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(160))),
  expected: Schema.optionalKey(NonNegativeInt),
  before: Schema.optionalKey(NonNegativeInt),
  reason: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(1200))),
  id: Schema.optionalKey(ThreadId),
  run: Schema.optionalKey(TrimmedNonEmptyString),
});
export const GoalOutput = Schema.Struct({
  questions: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        messageId: Schema.String,
        expected: NonNegativeInt,
        sender: Schema.NullOr(ThreadId),
        text: Schema.String,
        reason: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
  nextBefore: Schema.optionalKey(NonNegativeInt),
  recorded: Schema.optionalKey(Schema.String),
  goals: Schema.Array(
    Schema.Struct({
      id: ThreadId,
      run: Schema.NullOr(Schema.String),
      objective: Schema.String,
      done: Schema.Boolean,
      reviewable: Schema.Boolean,
      blockers: Schema.Array(ThreadId),
    }),
  ),
});
export const TopicInput = Schema.Struct({
  autoTarget: Schema.optionalKey(ProjectAutoTarget),
  outline: Schema.optionalKey(ProjectOutline),
  action: Schema.Literals(["list", "outline", "propose", "create"]),
  title: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(120))),
  objective: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(4000))),
  priority: Schema.optionalKey(Schema.Literals([2, 3, 4, 5])),
  kind: Schema.optionalKey(Schema.Literals(["persistent", "task"])),
  id: Schema.optionalKey(ThreadId),
  dependsOn: Schema.optionalKey(Schema.Array(ThreadId).check(Schema.isMaxLength(16))),
});
export const TopicOutput = Schema.Struct({
  outline: Schema.optionalKey(ProjectOutline),
  plans: Schema.Array(
    Schema.Struct({
      id: ThreadId,
      title: Schema.String,
      objective: Schema.String,
      kind: Schema.String,
      status: Schema.String,
      priority: Schema.Number,
      dependsOn: Schema.Array(ThreadId),
    }),
  ),
  next: Schema.String,
});
const deny = (message: string) => new ProjectOwnershipError({ message });
export const coordinatorTopics = Effect.fn("coordinatorTopics")(function* <E, P = never>(
  sql: SqlClient.SqlClient,
  registry: EnvironmentId,
  projectId: ProjectId,
  caller: ThreadId,
  input: typeof TopicInput.Type | typeof GoalInput.Type,
  dispatch: (
    command: Extract<OrchestrationV2ServerCommand, { type: "thread.create" }>,
  ) => Effect.Effect<unknown, E>,
  catalog?: Effect.Effect<readonly ServerProvider[], P>,
) {
  const service = makeProjectOwnership(sql, registry, Effect.succeed({}));
  const state = yield* service.read(projectId);
  if (
    state &&
    state.registry === registry &&
    state.members.includes(projectId) &&
    state.coordinator?.ready &&
    !state.pending &&
    (input.action === "questions" ||
      input.action === "answer" ||
      input.action === "dismiss" ||
      input.action === "escalate")
  ) {
    const scope = { registry, projectId: state.owner, logicalId: state.logicalId };
    const actor = { actor: "agent:" + caller, device: registry };
    if (input.action === "questions") {
      const page = yield* service.journal(
        {
          ...scope,
          operation: {
            type: "inbox",
            human: false,
            ...(input.before === undefined ? {} : { before: input.before }),
          },
        },
        actor,
        undefined,
        caller,
      );
      return {
        goals: [],
        questions: page.map((q) => ({
          messageId: q.messageId,
          expected: q.sequence,
          sender: q.sender,
          text: q.text,
          ...(q.reason ? { reason: q.reason } : {}),
        })),
        ...(page.length === 10 ? { nextBefore: page[9]!.sequence } : {}),
      };
    }
    if (!input.messageId || !input.expected || !input.reason?.trim())
      return yield* deny("Supply messageId, expected and a reason from your review.");
    const [entry] = yield* service.journal(
      {
        ...scope,
        operation: {
          type: input.action,
          id: "supervisor-resolution-" + input.expected,
          messageId: input.messageId,
          expected: input.expected,
          reason: input.reason,
        },
      },
      actor,
      undefined,
      caller,
    );
    return { goals: [], recorded: entry!.kind };
  }
  if (
    !state ||
    state.owner !== projectId ||
    state.pending ||
    !state.coordinator?.ready ||
    state.coordinator.threadId !== caller
  )
    return yield* deny("Only the active coordinator on the project owner may manage topic plans.");
  const ref = { registry, logicalId: state.logicalId, projectId, revision: state.revision };
  const identity = { actor: "coordinator:" + caller, device: registry };
  const plans = (state.plans ?? []).filter((p) => p.coordinator === caller);
  if (input.action === "goals" || input.action === "complete") {
    const signals = yield* oversight(sql, state).pipe(
      Effect.mapError(() => deny("Cannot verify topic results.")),
    );
    const goals = evaluateObjectives(state, signals).map((g) => ({
      id: g.id,
      run: signals.find((s) => s.id === g.id)?.run ?? null,
      objective: state.plans?.find((p) => p.id === g.id)?.objective ?? "",
      done: g.accepted,
      reviewable: g.canAccept,
      blockers: g.blockers,
    }));
    if (input.action === "goals") return { goals };
    const goal = goals.find((g) => g.id === input.id);
    if (!goal || !input.run || goal.run !== input.run || (!goal.done && !goal.reviewable))
      return yield* deny("Review the latest successful topic result and clear blockers first.");
    if (!goal.done) {
      yield* service.plan(
        { ...ref, operation: { type: "accept", id: goal.id, run: input.run } },
        dispatch,
        undefined,
        identity,
      );
    }
    return { goals: [{ ...goal, done: true, reviewable: false }] };
  }
  if (
    input.action === "questions" ||
    input.action === "answer" ||
    input.action === "dismiss" ||
    input.action === "escalate"
  )
    return yield* deny("Unavailable supervisor.");
  const summarize = ({
    id,
    title,
    kind,
    status,
    priority,
    dependsOn,
    objective,
  }: NonNullable<typeof state.plans>[number]) => ({
    id,
    title,
    kind,
    status,
    priority,
    objective,
    dependsOn: dependsOn ?? [],
  });
  if (input.action === "outline") {
    if (!input.outline) return yield* deny("Provide one complete outline.");
    yield* service.plan(
      { ...ref, operation: { type: "outline", outline: input.outline } },
      dispatch,
      undefined,
      identity,
      undefined,
      undefined,
      undefined,
      catalog,
    );
    return {
      plans: [],
      next: "One draft saved. No topics created. Present the whole plan and each section in chat. Invite corrections or one approval in chat and end the turn.",
    };
  }
  if (input.action === "list")
    return {
      ...(state.outline?.coordinator === caller ? { outline: state.outline } : {}),
      plans: plans.map(summarize),
      next: "Use propose for a new plan. Only operator-approved plans can be created.",
    };
  if (input.action === "propose") {
    if (state.agentSettings && !state.agentSettings.individualApprovals && !state.capacity?.manual)
      return yield* deny(
        "Use action outline to draft or revise the whole plan in chat before tasking.",
      );
    if (state.outline)
      return yield* deny(
        "Revise the whole draft with action outline. Do not split it before approval.",
      );
    const { title, objective, kind, priority } = input;
    if (!title || !objective || !kind || !priority || input.id !== undefined)
      return yield* deny("Supply title, objective, kind and priority 2–5.");
    const match = plans.find(
      (p) =>
        p.title.trim().toLowerCase() === title.trim().toLowerCase() &&
        (p.status !== "submitted" || p.kind === "persistent"),
    );
    if (match) {
      if (
        match.kind !== kind ||
        match.objective !== objective ||
        match.priority !== priority ||
        (match.dependsOn?.length ?? 0) !== (input.dependsOn?.length ?? 0) ||
        match.dependsOn?.some((id, index) => input.dependsOn?.[index] !== id)
      )
        return yield* deny(
          "A different plan has this title. Review the draft in orchestrator chat.",
        );
      return {
        plans: [summarize(match)],
        next: "Existing plan returned. Do not create a substitute thread.",
      };
    }
    const existing = state.topics?.rows.filter((row) => row.kind).map((row) => row.id) ?? [];
    if (existing.length) {
      const titles = yield* sql<{
        title: string;
      }>`SELECT title FROM orchestration_v2_projection_threads WHERE ${sql.in("thread_id", existing)} AND ${sql.in("project_id", state.members)} AND deleted_at IS NULL`.pipe(
        Effect.mapError(() => deny("Unable to verify existing topics.")),
      );
      if (titles.some((row) => row.title.trim().toLowerCase() === title.trim().toLowerCase()))
        return yield* deny(
          "This topic already exists. Check the dashboard instead of creating another.",
        );
    }
    const result = yield* service.plan(
      {
        ...ref,
        operation: {
          type: "propose",
          ...(input.autoTarget ? { autoTarget: input.autoTarget } : {}),
          draft: {
            title,
            objective,
            kind,
            priority,
            ...(input.dependsOn ? { dependsOn: input.dependsOn } : {}),
          },
        },
      },
      dispatch,
      undefined,
      identity,
      undefined,
      undefined,
      undefined,
      catalog,
    );
    const item = result.plans?.at(-1);
    if (!item) return yield* deny("Refresh Topic plans before retrying.");
    return {
      plans: [summarize(item)],
      next: "Stage all remaining proposals now using returned IDs for dependencies. Then show all segments in full in chat and request approval there and end your turn. Approval queues a notice.",
    };
  }
  if (input.action !== "create") return yield* deny("Invalid topic action.");
  if (
    !input.id ||
    input.title ||
    input.objective ||
    input.kind ||
    input.priority ||
    input.dependsOn
  )
    return yield* deny("Create takes only an approved plan id.");
  const plan = plans.find((p) => p.id === input.id);
  if (!plan) return yield* deny("No matching plan for this coordinator.");
  if (plan.status === "proposed" || !plan.approval)
    return yield* deny("The user must approve this plan in orchestrator chat first.");
  if (plan.status !== "approved")
    return { plans: [summarize(plan)], next: "Already created. No new thread was started." };
  if (plan.brief)
    return yield* deny("Create this topic from the dashboard to revalidate its attachments.");
  const result = yield* service.plan(
    { ...ref, operation: { type: "create", id: plan.id } },
    (command) => dispatch({ ...command, createdBy: "agent", creationSource: "mcp" }),
    undefined,
    identity,
  );
  const created = result.plans?.find((p) => p.id === plan.id);
  if (created?.status !== "created") return yield* deny("Inspect Topic plans before retrying.");
  return { plans: [summarize(created)], next: "Topic created. No work was dispatched." };
});
