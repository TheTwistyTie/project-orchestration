import { RuntimeMode } from "./providerPolicy.ts";
import { SupervisionHandoff } from "./projectOwnership.ts";
import * as Schema from "effect/Schema";
import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  NonNegativeInt,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

const Key = TrimmedNonEmptyString.check(Schema.isMaxLength(160));
export const ProjectJournalRequest = Schema.Struct({
  registry: EnvironmentId,
  projectId: ProjectId,
  logicalId: TrimmedNonEmptyString,
  operation: Schema.Union([
    Schema.Struct({
      type: Schema.Literal("withdraw"),
      id: Key,
      messageId: Key,
      expected: NonNegativeInt,
      reason: TrimmedNonEmptyString.check(Schema.isMaxLength(300)),
    }),
    Schema.Struct({
      type: Schema.Literal("list"),
      before: Schema.optionalKey(NonNegativeInt),
      questions: Schema.optionalKey(Schema.Boolean),
    }),
    Schema.Struct({
      type: Schema.Literal("inbox"),
      human: Schema.Boolean,
      before: Schema.optionalKey(NonNegativeInt),
    }),
    Schema.Struct({
      type: Schema.Literal("ask"),
      id: Key,
      threadId: ThreadId,
      revision: NonNegativeInt,
      text: TrimmedNonEmptyString.check(Schema.isMaxLength(4000)),
    }),
    Schema.Struct({
      type: Schema.Literals(["sendToHuman", "escalate", "answer", "dismiss"]),
      id: Key,
      messageId: Key,
      expected: NonNegativeInt,
      reason: TrimmedNonEmptyString.check(Schema.isMaxLength(1200)),
    }),
    Schema.Struct({
      type: Schema.Literal("post"),
      id: Key,
      threadId: ThreadId,
      revision: NonNegativeInt,
      text: TrimmedNonEmptyString.check(Schema.isMaxLength(4000)),
    }),
    Schema.Struct({
      type: Schema.Literals(["acknowledge", "complete"]),
      id: Key,
      messageId: Key,
      expected: NonNegativeInt,
    }),
  ]),
});
export type ProjectJournalRequest = typeof ProjectJournalRequest.Type;
export const JournalRecord = Schema.Struct({
  version: Schema.Literal(1),
  origin: Schema.Literals(["host", "operator"]),
  handoff: Schema.optionalKey(SupervisionHandoff),
  reason: Schema.optionalKey(Schema.String),
  sequence: NonNegativeInt,
  id: Schema.String,
  messageId: Schema.String,
  at: Schema.String,
  path: Schema.optionalKey(Schema.Array(ThreadId)),
  kind: Schema.Literals([
    "ask",
    "escalate",
    "answer",
    "dismiss",
    "post",
    "acknowledge",
    "complete",
    "withdraw",
    "handoff",
    "activation",
  ]),
  sender: Schema.NullOr(ThreadId),
  recipient: Schema.NullOr(ThreadId),
  revision: NonNegativeInt,
  permissionRevision: NonNegativeInt,
  recipientRevision: NonNegativeInt,
  route: Schema.NullOr(Schema.String),
  actor: Schema.String,
  device: Schema.String,
  priority: NonNegativeInt,
  text: Schema.String,
});
export type JournalRecord = typeof JournalRecord.Type;
export const JournalPage = Schema.Array(JournalRecord);

export const ProjectExchangeRequest = Schema.Struct({
  registry: EnvironmentId,
  projectId: ProjectId,
  logicalId: TrimmedNonEmptyString,
  before: Schema.optionalKey(Schema.Struct({ at: Schema.String, id: Schema.String })),
});
export type ProjectExchangeRequest = typeof ProjectExchangeRequest.Type;
export const ProjectExchanges = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    at: Schema.String,
    sender: ThreadId,
    recipient: ThreadId,
    run: Schema.NullOr(Schema.String),
    status: Schema.NullOr(Schema.String),
    permissionRevision: Schema.NullOr(NonNegativeInt),
    attempts: NonNegativeInt,
    providerTurnRecorded: Schema.Boolean,
  }),
);
export type ProjectExchanges = typeof ProjectExchanges.Type;

export const ProjectPermissionRequest = Schema.Struct({
  registry: EnvironmentId,
  projectId: ProjectId,
  logicalId: TrimmedNonEmptyString,
  revision: NonNegativeInt,
});
export type ProjectPermissionRequest = typeof ProjectPermissionRequest.Type;
export const ProjectPermissionRows = Schema.Array(
  Schema.Struct({
    id: ThreadId,
    title: Schema.String,
    mode: RuntimeMode,
    revision: NonNegativeInt,
    parent: Schema.NullOr(ThreadId),
    supervisor: Schema.NullOr(ThreadId),
    held: Schema.Boolean,
    queueRevision: NonNegativeInt,
    restricted: Schema.Boolean,
    managed: Schema.Boolean,
    archived: Schema.Boolean,
    provider: Schema.Boolean,
  }),
);
export type ProjectPermissionRows = typeof ProjectPermissionRows.Type;

const Marker = Schema.Struct({
  registry: EnvironmentId,
  logicalId: Key,
  revision: NonNegativeInt,
  activity: NonNegativeInt,
  questions: NonNegativeInt,
});
const Batch = Schema.Struct({
  root: ThreadId,
  ceiling: RuntimeMode,
  pause: Schema.Boolean,
  targets: Schema.Array(
    Schema.Struct({
      id: ThreadId,
      revision: NonNegativeInt,
      queueRevision: NonNegativeInt,
      mode: RuntimeMode,
    }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(10000)),
});
export const ProjectSafetyRequest = Schema.Struct({
  ...ProjectPermissionRequest.fields,
  operation: Schema.Union([
    Schema.Struct({ type: Schema.Literal("recent") }),
    Schema.Struct({ type: Schema.Literal("prepare"), id: Key, batch: Batch }),
    Schema.Struct({ type: Schema.Literal("checkpoint"), id: Key, here: Marker, there: Marker }),
    Schema.Struct({ type: Schema.Literal("compare"), peer: EnvironmentId, project: Key }),
  ]),
});
export type ProjectSafetyRequest = typeof ProjectSafetyRequest.Type;
export const ProjectSafetyResult = Schema.Struct({
  marker: Marker,
  open: Schema.optionalKey(Schema.Array(Schema.Struct({ id: Key, batch: Batch }))),
  checkpoints: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: Key, here: Marker, there: Marker })),
  ),
  id: Schema.optionalKey(Key),
});
export type ProjectSafetyResult = typeof ProjectSafetyResult.Type;

export const ProjectQueueSnapshot = Schema.Struct({
  remoteWorkers: Schema.optional(
    Schema.Array(
      Schema.Struct({
        parent: ThreadId,
        topic: Schema.NullOr(ThreadId),
        environmentId: EnvironmentId,
        threadId: ThreadId,
        label: Schema.String,
        title: Schema.String,
        status: Schema.String,
        updatedAt: Schema.String,
      }),
    ),
  ),
  metrics: Schema.optionalKey(
    Schema.Struct({
      runs: NonNegativeInt,
      agentMinutes: NonNegativeInt,
      workers: NonNegativeInt,
      remote: NonNegativeInt,
      reviews: NonNegativeInt,
      compactions: NonNegativeInt,
    }),
  ),
  health: Schema.optionalKey(
    Schema.Struct({
      status: Schema.Literals([
        "Working",
        "Waiting for review",
        "Waiting for you",
        "Blocked",
        "Paused",
        "Complete",
      ]),
      alert: Schema.optionalKey(Schema.String),
      recover: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  integrations: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        actor: Schema.String,
        device: Schema.String,
        at: Schema.String,
        target: Schema.String,
        head: Schema.String,
        incoming: Schema.String,
        outcome: Schema.String,
      }),
    ),
  ),
  workload: Schema.optionalKey(
    Schema.Struct({
      busy: NonNegativeInt,
      rejected: Schema.optionalKey(NonNegativeInt),
      reserved: NonNegativeInt,
      unconfirmed: NonNegativeInt,
      native: NonNegativeInt,
      remote: NonNegativeInt,
    }),
  ),
  objectives: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: ThreadId,
        accepted: Schema.Boolean,
        ready: Schema.Boolean,
        canAccept: Schema.Boolean,
        blockers: Schema.Array(ThreadId),
      }),
    ),
  ),
  oversight: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: ThreadId,
        title: Schema.String,
        failures: Schema.optionalKey(
          Schema.Array(
            Schema.Struct({
              source: Schema.String,
              outcome: Schema.Literals(["failed", "interrupted", "cancelled", "unavailable"]),
            }),
          ),
        ),
        importance: Schema.optionalKey(Schema.NullOr(Schema.Literals([2, 3, 4, 5]))),
        firstStartedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
        childBlocked: Schema.Boolean,
        archived: Schema.Boolean,
        issues: Schema.Array(Schema.String),
        run: Schema.NullOr(Schema.String),
        status: Schema.NullOr(Schema.String),
      }),
    ),
  ),
  receipts: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: ThreadId, message: Schema.String, status: Schema.String })),
  ),
  at: NonNegativeInt,
  rows: Schema.Array(
    Schema.Struct({
      id: ThreadId,
      count: NonNegativeInt,
      held: NonNegativeInt,
      human: NonNegativeInt,
      oldestMs: NonNegativeInt,
      heldMs: NonNegativeInt,
      starved: NonNegativeInt,
      legacy: NonNegativeInt,
    }),
  ),
});
export type ProjectQueueSnapshot = typeof ProjectQueueSnapshot.Type;
