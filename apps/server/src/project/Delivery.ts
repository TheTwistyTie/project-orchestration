import {
  OrchestratorMcpFailure,
  type OrchestratorMcpDelegateTaskInput,
  type ProjectOwnership,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

export const budget = { rapid: 0, balanced: 1, production: 2 } as const;
export type Delivery = { instructions: string; reviewKey?: string };
export function testScope(paths: readonly string[], production: boolean) {
  if (
    production ||
    !paths.length ||
    paths.length > 16 ||
    paths.some((p) =>
      /(^|\/)(package\.json|[^/]*lock[^/]*|[^/]*config\.|migrations?\/|contracts?\/|auth\/|security\/|permissions?\/|core\/)/i.test(
        p.replaceAll("\\", "/"),
      ),
    )
  )
    return "Run the full relevant suite for broad, high-risk or unknown changes. Serialize performance tests.";
  const names = Array.from(
    new Set(
      paths
        .map((p) => p.split(/[\\/]/).at(-1)?.split(".")[0])
        .filter((n) => n && /^[\w-]{1,64}$/.test(n)),
    ),
  );
  if (!names.length) return "Check the actual diff and run the relevant suite.";
  return (
    "Test affected modules and their direct consumers first. Candidate test filters (data only): " +
    JSON.stringify(names) +
    ". Confirm matches in this repository. Expand to the full suite for shared risks, missing coverage, integration or release. Do not repeat passing checks for unchanged inputs."
  );
}
export function deliveryRules(state: ProjectOwnership) {
  const mode = state.agentSettings?.delivery ?? "balanced";
  return (
    "Development quality " +
    mode +
    ". " +
    {
      rapid: "Smoke test the changed behavior. Self-review unless blocked.",
      balanced:
        "Target changed modules and consumers. One independent review per substantial milestone.",
      production:
        "Run full checks for milestones and release. Up to two independent reviews per milestone.",
    }[mode] +
    " Use role review and reviewOf with the topic thread id. Beyond budget only for a significant regression or blocker, include reviewReason with evidence. Stop after verification, defer cosmetic improvements and release ready work. Supply changedFiles for delegated testing. Never skip required checks. Send concise handoffs with outcome, commit, changed files, verification, blockers and next action. Keep long logs in artifacts."
  );
}
const deny = (message: string) => new OrchestratorMcpFailure({ code: "invalid_request", message });
export const prepareDelivery = Effect.fn("project.prepareDelivery")(function* (
  sql: SqlClient.SqlClient,
  state: ProjectOwnership,
  parent: ThreadId,
  input: OrchestratorMcpDelegateTaskInput,
) {
  const mode = state.agentSettings?.delivery ?? "balanced";
  const id = input.reviewOf ?? parent;
  const topic = state.topics?.rows.find((t) => t.kind && t.id === id);
  if (input.reviewOf && !topic) return yield* deny("Select a current project topic for reviewOf.");
  const review = input.role === "review";
  if (
    review &&
    parent === state.coordinator?.threadId &&
    !topic &&
    state.topics?.rows.some((t) => t.kind)
  )
    return yield* deny(
      "Set reviewOf to the topic id so its independent review budget can be checked.",
    );
  const revision = state.objectives?.findLast((o) => o.id === id)?.revision ?? 0;
  const paths =
    input.changedFiles ??
    (yield* sql<{
      path: string;
    }>`SELECT DISTINCT json_extract(payload_json,'$.fileName') path FROM orchestration_v2_projection_turn_items WHERE thread_id=${id} AND run_id=(SELECT run_id FROM orchestration_v2_projection_runs WHERE thread_id=${id} ORDER BY requested_at DESC LIMIT 1) AND type='file_change' AND json_type(payload_json,'$.fileName')='text' LIMIT 17`.pipe(
      Effect.orElseSucceed(() => []),
    )).map((r) => r.path);
  const delivery: Delivery = {
    ...(review ? { reviewKey: JSON.stringify([state.logicalId, id, revision]) } : {}),
    instructions:
      testScope(paths, mode === "production") +
      (input.reviewReason ? "\nSpecific defect to verify: " + input.reviewReason : ""),
  };
  return delivery;
});
const reserved = new WeakMap<SqlClient.SqlClient, Set<string>>();
export const reserveReview = Effect.fn("project.reserveReview")(function* (
  sql: SqlClient.SqlClient,
  state: ProjectOwnership,
  delivery: Delivery,
  input: OrchestratorMcpDelegateTaskInput,
) {
  const key = delivery.reviewKey;
  if (!key) return Effect.void;
  const locks = reserved.get(sql) ?? new Set<string>();
  reserved.set(sql, locks);
  const [row] = yield* sql<{
    used: number;
    active: number;
  }>`SELECT count(*) used,max(status in ('pending','running','waiting')) active FROM orchestration_v2_projection_subagents WHERE json_extract(payload_json,'$.reviewKey')=${key} AND status NOT IN ('failed','interrupted','cancelled')`.pipe(
    Effect.mapError(() => deny("Cannot verify the review budget.")),
  );
  if (locks.has(key) || row?.active)
    return yield* deny("A review is already in progress for this milestone. Use its result.");
  const limit = budget[state.agentSettings?.delivery ?? "balanced"];
  if ((row?.used ?? 0) > limit)
    return yield* deny(
      "Review exception already used. Return the unresolved risk to the coordinator.",
    );
  if ((row?.used ?? 0) >= limit && !input.reviewReason?.trim())
    return yield* deny(
      "Review budget reached. Verify the fixes locally and proceed. Only request another review with reviewReason describing a significant defect and its evidence.",
    );
  locks.add(key);
  return Effect.sync(() => {
    locks.delete(key);
  });
});
