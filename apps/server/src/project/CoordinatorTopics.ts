import {
  ThreadId,
  ProjectOwnershipError,
  type ProjectId,
  type EnvironmentId,
  type OrchestrationV2ServerCommand,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import { makeProjectOwnership } from "./ProjectOwnership.ts";

export const TopicInput = Schema.Struct({
  action: Schema.Literals(["list", "propose", "create"]),
  title: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(120))),
  objective: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(4000))),
  priority: Schema.optionalKey(Schema.Literals([2, 3, 4, 5])),
  kind: Schema.optionalKey(Schema.Literals(["persistent", "task"])),
  id: Schema.optionalKey(ThreadId),
  dependsOn: Schema.optionalKey(Schema.Array(ThreadId).check(Schema.isMaxLength(16))),
});
export const TopicOutput = Schema.Struct({
  plans: Schema.Array(
    Schema.Struct({
      id: ThreadId,
      title: Schema.String,
      kind: Schema.String,
      status: Schema.String,
      priority: Schema.Number,
      dependsOn: Schema.Array(ThreadId),
    }),
  ),
  next: Schema.String,
});
const deny = (message: string) => new ProjectOwnershipError({ message });
export const coordinatorTopics = Effect.fn("coordinatorTopics")(function* <E>(
  sql: SqlClient.SqlClient,
  registry: EnvironmentId,
  projectId: ProjectId,
  caller: ThreadId,
  input: typeof TopicInput.Type,
  dispatch: (
    command: Extract<OrchestrationV2ServerCommand, { type: "thread.create" }>,
  ) => Effect.Effect<unknown, E>,
) {
  const service = makeProjectOwnership(sql, registry, Effect.succeed({}));
  const state = yield* service.read(projectId);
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
  const summarize = ({
    id,
    title,
    kind,
    status,
    priority,
    dependsOn,
  }: NonNullable<typeof state.plans>[number]) => ({
    id,
    title,
    kind,
    status,
    priority,
    dependsOn: dependsOn ?? [],
  });
  if (input.action === "list")
    return {
      plans: plans.map(summarize),
      next: "Use propose for a new plan. Only operator-approved plans can be created.",
    };
  if (input.action === "propose") {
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
        return yield* deny("A different plan has this title. Review it in Topic plans.");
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
    );
    const item = result.plans?.at(-1);
    if (!item) return yield* deny("Refresh Topic plans before retrying.");
    return {
      plans: [summarize(item)],
      next: "Ask the user to approve in Topic plans. Chat alone does not mark a plan approved.",
    };
  }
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
    return yield* deny("The user must approve this plan in Topic plans first.");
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
