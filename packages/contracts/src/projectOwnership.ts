import * as Schema from "effect/Schema";
import {
  EnvironmentId,
  ThreadId,
  ProjectId,
  NonNegativeInt,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { RuntimeMode } from "./providerPolicy.ts";
import { ModelSelection } from "./modelSelection.ts";
export const ProjectKnowledgeRefresh = Schema.Struct({
  projectId: ProjectId,
  threadId: ThreadId,
  revision: NonNegativeInt,
  automatic: Schema.Boolean,
  instanceId: Schema.NullOr(ProviderInstanceId),
  model: Schema.optionalKey(TrimmedNonEmptyString),
  effort: Schema.optionalKey(Schema.Literals(["low", "medium", "high"])),
});
export type ProjectKnowledgeRefresh = typeof ProjectKnowledgeRefresh.Type;
export const ProjectKnowledgeRevision = Schema.Struct({
  version: NonNegativeInt,
  generatedAt: Schema.String,
  decisionHead: Schema.optionalKey(Schema.String),
  sourceSequence: NonNegativeInt,
  threadId: ThreadId,
  modelSelection: ModelSelection,
  sourceIds: Schema.Array(Schema.String),
  summary: TrimmedNonEmptyString,
  direction: Schema.String,
  decisions: Schema.String,
  questions: Schema.String,
  plan: Schema.String,
});
export type ProjectKnowledgeRevision = typeof ProjectKnowledgeRevision.Type;
export const ProjectCoordinatorSetup = Schema.Struct({
  registry: EnvironmentId,
  projectId: ProjectId,
  logicalId: TrimmedNonEmptyString,
  revision: NonNegativeInt,
  instanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString,
  effort: Schema.NullOr(TrimmedNonEmptyString),
  runtimeMode: Schema.optionalKey(RuntimeMode),
  automaticSummary: Schema.Boolean,
});
export type ProjectCoordinatorSetup = typeof ProjectCoordinatorSetup.Type;
export const ProjectCoordinator = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  modelSelection: ModelSelection,
  automaticSummary: Schema.Boolean,
  ready: Schema.Boolean,
  // Launch preference only. The live thread owns subsequent mode changes.
  runtimeMode: RuntimeMode,
});
export type ProjectCoordinator = typeof ProjectCoordinator.Type;
export const PROJECT_COORDINATOR_PREFIX = "project-coordinator:";
const IntegrationTips = Schema.Struct({
  target: TrimmedNonEmptyString,
  head: TrimmedNonEmptyString,
  incoming: TrimmedNonEmptyString,
});
export const ProjectIndependent = Schema.Struct({
  integration: Schema.optionalKey(
    Schema.Struct({ threadId: ThreadId, approve: Schema.NullOr(IntegrationTips) }),
  ),
  registry: EnvironmentId,
  projectId: ProjectId,
  requestId: TrimmedNonEmptyString,
  revision: NonNegativeInt,
  logicalId: Schema.NullOr(TrimmedNonEmptyString),
  start: Schema.NullOr(
    Schema.Struct({
      baseCommit: TrimmedNonEmptyString,
      source: TrimmedNonEmptyString,
      instanceId: ProviderInstanceId,
      model: TrimmedNonEmptyString,
    }),
  ),
});
export type ProjectIndependent = typeof ProjectIndependent.Type;
export const ProjectIndependentResult = Schema.Struct({
  integration: Schema.optionalKey(
    Schema.Struct({
      ...IntegrationTips.fields,
      branch: TrimmedNonEmptyString,
      changed: Schema.Array(Schema.String),
      overlap: Schema.Array(Schema.String),
      localChanges: Schema.optionalKey(Schema.Array(Schema.String)),
      conflicts: Schema.optionalKey(Schema.Array(Schema.String)),
      diff: Schema.String,
      status: Schema.Literals([
        "fast-forward",
        "diverged",
        "overlap",
        "merged",
        "dirty",
        "integrated",
      ]),
    }),
  ),
  baseCommit: TrimmedNonEmptyString,
  source: TrimmedNonEmptyString,
  threadId: Schema.NullOr(ThreadId),
  checkout: Schema.NullOr(TrimmedNonEmptyString),
});
export const ProjectOwnershipRead = Schema.Struct({ projectId: ProjectId });
const TopicPriority = Schema.Literals([2, 3, 4, 5]);
const TopicKind = Schema.Literals(["persistent", "task"]);
const TopicRow = Schema.Struct({
  id: ThreadId,
  kind: Schema.NullOr(TopicKind),
  priority: TopicPriority,
  parent: Schema.NullOr(ThreadId),
  supervisor: Schema.NullOr(ThreadId),
  references: Schema.Array(ThreadId),
  dependsOn: Schema.Array(ThreadId),
});
export type TopicRow = typeof TopicRow.Type;
export const TopicEdit = Schema.Union([
  Schema.Struct({ type: Schema.Literal("clear"), id: ThreadId }),
  Schema.Struct({
    type: Schema.Literal("define"),
    id: ThreadId,
    kind: Schema.NullOr(TopicKind),
    priority: TopicPriority,
  }),
  Schema.Struct({
    type: Schema.Literal("move"),
    ids: Schema.Array(ThreadId).check(Schema.isMaxLength(512)),
    parent: Schema.NullOr(ThreadId),
    choice: Schema.Literals(["keep", "transfer"]),
  }),
  Schema.Struct({
    type: Schema.Literal("links"),
    id: ThreadId,
    references: Schema.Array(ThreadId),
    dependsOn: Schema.Array(ThreadId),
  }),
  Schema.Struct({ type: Schema.Literal("undo") }),
]);
export type TopicEdit = typeof TopicEdit.Type;
export const SupervisionHandoff = Schema.Struct({
  threadId: ThreadId,
  origin: Schema.NullOr(ThreadId),
  previous: Schema.NullOr(ThreadId),
  next: Schema.NullOr(ThreadId),
  previousGroup: Schema.NullOr(ThreadId),
  nextGroup: Schema.NullOr(ThreadId),
});
export type SupervisionHandoff = typeof SupervisionHandoff.Type;
export const TopicBoard = Schema.Struct({
  version: Schema.Literal(1),
  rows: Schema.Array(TopicRow),
  undo: Schema.NullOr(Schema.Array(TopicRow)),
  journal: Schema.Array(
    Schema.Struct({
      at: Schema.String,
      requestId: TrimmedNonEmptyString,
      revision: NonNegativeInt,
      edit: TopicEdit,
      actor: Schema.optionalKey(Schema.String),
      device: Schema.optionalKey(Schema.String),
      handoffs: Schema.optionalKey(Schema.Array(SupervisionHandoff)),
    }),
  ),
});
export type TopicBoard = typeof TopicBoard.Type;
const DecisionInput = Schema.Struct({
  source: ThreadId,
  statement: TrimmedNonEmptyString.check(Schema.isMaxLength(320)),
  rationale: TrimmedNonEmptyString.check(Schema.isMaxLength(600)),
  supersedes: Schema.NullOr(TrimmedNonEmptyString),
  question: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(160))),
});
export const ProjectDecision = Schema.Struct({
  ...DecisionInput.fields,
  answerId: Schema.optionalKey(Schema.String),
  id: TrimmedNonEmptyString,
  at: Schema.String,
  actor: Schema.String,
  device: Schema.String,
});
export type ProjectDecision = typeof ProjectDecision.Type;
export function activeDecisions(entries: readonly ProjectDecision[] = []) {
  const old = new Set(entries.map((d) => d.supersedes));
  return entries.filter((d) => !old.has(d.id));
}
const PlanDraft = Schema.Struct({
  dependsOn: Schema.optionalKey(Schema.Array(ThreadId).check(Schema.isMaxLength(16))),
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  objective: TrimmedNonEmptyString.check(Schema.isMaxLength(4000)),
  priority: TopicPriority,
  kind: TopicKind,
});
export const ProjectPermissionDefaults = Schema.Struct({
  initial: Schema.Union([RuntimeMode, Schema.Literal("inherit")]),
  maximum: RuntimeMode,
});
export const ProjectPlan = Schema.Struct({
  initialMode: Schema.optionalKey(RuntimeMode),
  brief: Schema.optionalKey(
    Schema.Struct({
      id: Schema.String,
      digest: Schema.String,
      preview: Schema.optionalKey(Schema.String),
      names: Schema.Array(Schema.String),
    }),
  ),
  assignment: Schema.optionalKey(
    Schema.Struct({
      host: EnvironmentId,
      project: ProjectId,
      command: TrimmedNonEmptyString,
      attempted: Schema.optionalKey(Schema.Boolean),
      dispatcher: Schema.optionalKey(
        Schema.Struct({ actor: Schema.String, device: Schema.String, at: Schema.String }),
      ),
      actor: Schema.String,
      device: Schema.String,
      at: Schema.String,
      revision: NonNegativeInt,
    }),
  ),

  submission: Schema.optionalKey(
    Schema.Struct({
      reconciledBy: Schema.optionalKey(
        Schema.Struct({ actor: Schema.String, device: Schema.String, at: Schema.String }),
      ),
      prerequisitesAccepted: Schema.optionalKey(Schema.Literal(true)),
      actor: Schema.String,
      device: Schema.String,
      at: Schema.String,
      revision: NonNegativeInt,
    }),
  ),
  approval: Schema.optionalKey(
    Schema.Struct({
      maximumMode: Schema.optionalKey(RuntimeMode),
      actor: Schema.String,
      device: Schema.String,
      at: Schema.String,
      revision: NonNegativeInt,
    }),
  ),
  advisory: Schema.optionalKey(Schema.Array(ThreadId)),
  milestones: Schema.optionalKey(Schema.Array(ThreadId)),
  ...PlanDraft.fields,
  id: ThreadId,
  coordinator: ThreadId,
  modelReason: Schema.optionalKey(Schema.String),
  modelSelection: ModelSelection,
  status: Schema.Literals(["proposed", "approved", "created", "submitted"]),
  version: Schema.Literal(1),
});
export type ProjectPlan = typeof ProjectPlan.Type;
const FailureReview = Schema.Struct({
  id: ThreadId,
  run: TrimmedNonEmptyString,
  source: TrimmedNonEmptyString,
  outcome: Schema.Literals(["failed", "interrupted", "cancelled", "unavailable"]),
  reason: TrimmedNonEmptyString.check(Schema.isMaxLength(400)),
});
export const ProjectAutoTarget = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  reason: TrimmedNonEmptyString.check(Schema.isMaxLength(320)),
});
export const ProjectOutline = Schema.Struct({
  title: PlanDraft.fields.title,
  sections: Schema.Array(
    Schema.Struct({
      title: PlanDraft.fields.title,
      objective: PlanDraft.fields.objective,
      softAfter: Schema.optionalKey(Schema.Array(NonNegativeInt).check(Schema.isMaxLength(16))),
      milestoneAfter: Schema.optionalKey(
        Schema.Array(NonNegativeInt).check(Schema.isMaxLength(16)),
      ),
      after: Schema.optionalKey(Schema.Array(NonNegativeInt).check(Schema.isMaxLength(16))),
      dependsOn: PlanDraft.fields.dependsOn,
      priority: Schema.optionalKey(TopicPriority),
      kind: Schema.optionalKey(TopicKind),
      autoTarget: Schema.optionalKey(ProjectAutoTarget),
    }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(50)),
});
const AgentChoice = Schema.Struct({
  auto: Schema.optionalKey(Schema.Boolean),
  model: Schema.NullOr(ModelSelection),
  effort: Schema.Literals(["inherit", "low", "medium", "high"]),
});
export const ProjectAgentSettings = Schema.Struct({
  delivery: Schema.optionalKey(Schema.Literals(["rapid", "balanced", "production"])),
  profile: Schema.Literals(["balanced", "performance", "quality", "economy", "custom"]),
  topic: AgentChoice,
  worker: AgentChoice,
  reviewer: AgentChoice,
  qa: AgentChoice,
  grouping: Schema.Boolean,
  subagents: Schema.Boolean,
  parallel: Schema.Boolean,
  independentReview: Schema.Boolean,
  visuals: Schema.Boolean,
  implement: Schema.Boolean,
  reports: Schema.Literals(["milestones", "detailed", "completion"]),
  workspace: Schema.Literals(["auto", "shared", "worktree"]),
  individualApprovals: Schema.optionalKey(Schema.Boolean),
  planning: Schema.Literals(["discuss", "propose"]),
});
export type ProjectAgentSettings = typeof ProjectAgentSettings.Type;
export const ProjectPlanRequest = Schema.Struct({
  projectId: ProjectId,
  registry: EnvironmentId,
  logicalId: TrimmedNonEmptyString,
  revision: NonNegativeInt,
  operation: Schema.Union([
    Schema.Struct({ type: Schema.Literal("agentSettings"), settings: ProjectAgentSettings }),
    Schema.Struct({ type: Schema.Literal("reconcile"), key: TrimmedNonEmptyString }),
    Schema.Struct({ type: Schema.Literal("outline"), outline: ProjectOutline }),
    Schema.Struct({
      type: Schema.Literal("approveOutline"),
      version: NonNegativeInt,
    }),
    Schema.Struct({
      type: Schema.Literal("discardOutline"),
      version: NonNegativeInt,
    }),
    Schema.Struct({ type: Schema.Literal("approveSet"), ids: Schema.Array(ThreadId) }),
    Schema.Struct({ type: Schema.Literal("notifyApproval"), id: ThreadId }),
    Schema.Struct({ type: Schema.Literal("withdrawReview"), revision: NonNegativeInt }),
    Schema.Struct({ type: Schema.Literal("resolveFailure"), ...FailureReview.fields }),
    Schema.Struct({
      type: Schema.Literal("propose"),
      draft: PlanDraft,
      autoTarget: Schema.optionalKey(ProjectAutoTarget),
      includeBrief: Schema.optionalKey(Schema.Boolean),
    }),
    Schema.Struct({
      type: Schema.Literal("permissionDefaults"),
      ...ProjectPermissionDefaults.fields,
    }),
    Schema.Struct({
      type: Schema.Literal("capacity"),
      limit: Schema.Literals([0, 1, 2, 4, 8]),
      agents: Schema.Literals(["off", "coordinator", "topics"]),
      manual: Schema.optionalKey(Schema.Boolean),
      contextBudget: Schema.optionalKey(Schema.Literals([6000, 12000, 24000])),
    }),
    Schema.Struct({
      type: Schema.Literals(["accept", "reopen"]),
      id: ThreadId,
      run: TrimmedNonEmptyString,
    }),
    Schema.Struct({
      type: Schema.Literals([
        "approve",
        "discard",
        "create",
        "submit",
        "reserve",
        "releaseSlot",
        "cancelStart",
      ]),
      prerequisitesAccepted: Schema.optionalKey(Schema.Literal(true)),
      id: ThreadId,
    }),
  ]),
});
export type ProjectPlanRequest = typeof ProjectPlanRequest.Type;
export const ProjectOwnership = Schema.Struct({
  history: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        at: Schema.String,
        revision: NonNegativeInt,
        actor: Schema.String,
        device: Schema.String,
        action: Schema.String,
        subject: Schema.String,
      }),
    ),
  ),
  failureReviews: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        ...FailureReview.fields,
        withdrawn: Schema.optionalKey(Schema.Boolean),
        actor: Schema.String,
        device: Schema.String,
        at: Schema.String,
        revision: NonNegativeInt,
      }),
    ),
  ),
  agentSettings: Schema.optionalKey(ProjectAgentSettings),
  permissionDefaults: Schema.optionalKey(
    Schema.Struct({
      ...ProjectPermissionDefaults.fields,
      actor: Schema.String,
      device: Schema.String,
      at: Schema.String,
      revision: Schema.Number,
    }),
  ),
  capacity: Schema.optionalKey(
    Schema.Struct({
      limit: Schema.Literals([0, 1, 2, 4, 8]),
      agents: Schema.Literals(["off", "coordinator", "topics"]),
      manual: Schema.optionalKey(Schema.Boolean),
      contextBudget: Schema.optionalKey(Schema.Literals([6000, 12000, 24000])),
      actor: Schema.String,
      device: Schema.String,
      at: Schema.String,
      revision: NonNegativeInt,
    }),
  ),
  objectives: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: ThreadId,
        run: TrimmedNonEmptyString,
        actor: Schema.String,
        device: Schema.String,
        at: Schema.String,
        revision: NonNegativeInt,
        accepted: Schema.Boolean,
        dependencies: Schema.Array(ThreadId),
      }),
    ),
  ),
  outline: Schema.optionalKey(
    Schema.Struct({ ...ProjectOutline.fields, coordinator: ThreadId, version: NonNegativeInt }),
  ),
  plans: Schema.optionalKey(Schema.Array(ProjectPlan)),
  decisionLog: Schema.optionalKey(Schema.Array(ProjectDecision)),
  agingMinutes: Schema.optionalKey(Schema.Literals([1, 5, 15, 30])),
  topics: Schema.optionalKey(TopicBoard),
  version: Schema.Literal(1),
  registry: EnvironmentId,
  logicalId: TrimmedNonEmptyString,
  home: ProjectId,
  members: Schema.Array(ProjectId),
  owner: ProjectId,
  coordinator: Schema.optionalKey(ProjectCoordinator),
  knowledge: Schema.optionalKey(Schema.Array(ProjectKnowledgeRevision)),
  reservations: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        workspace: ProjectId,
        branch: TrimmedNonEmptyString,
        start: Schema.optionalKey(
          Schema.Struct({
            baseCommit: TrimmedNonEmptyString,
            source: TrimmedNonEmptyString,
            instanceId: ProviderInstanceId,
            model: TrimmedNonEmptyString,
          }),
        ),
        threadId: Schema.optionalKey(ThreadId),
      }),
    ),
  ),
  pending: Schema.NullOr(ProjectId),
  revision: NonNegativeInt,
});
export type ProjectOwnership = typeof ProjectOwnership.Type;
export const ProjectOwnershipChange = Schema.Struct({
  requestId: TrimmedNonEmptyString,
  projectId: ProjectId,
  registry: EnvironmentId,
  action: Schema.Literals([
    "decision",
    "aging",
    "topics",
    "register",
    "prepare",
    "confirm",
    "cancel",
    "reserve",
    "membership",
    "initialize",
    "release",
  ]),
  logicalId: Schema.NullOr(TrimmedNonEmptyString),
  revision: NonNegativeInt,
  destination: Schema.NullOr(ProjectId),
  directoryRevision: NonNegativeInt,
  independent: Schema.optionalKey(ProjectIndependent.fields.start),
  agingMinutes: Schema.optionalKey(Schema.Literals([1, 5, 15, 30])),
  edit: Schema.optionalKey(TopicEdit),
  decision: Schema.optionalKey(DecisionInput),
});
export type ProjectOwnershipChange = typeof ProjectOwnershipChange.Type;
export class ProjectOwnershipError extends Schema.TaggedError<ProjectOwnershipError>()(
  "ProjectOwnershipError",
  { message: TrimmedNonEmptyString },
) {}
