import type { ProjectOwnership, OrchestratorMcpTaskRole } from "@t3tools/contracts";
import { agentPreset, effectiveWorkerLimit } from "@t3tools/shared/projectCoordinator";

export function supervisorInstructions(state: ProjectOwnership, kind?: "persistent" | "task") {
  const a = state.agentSettings ?? agentPreset("balanced");
  const active =
    !!effectiveWorkerLimit(state) &&
    !!state.capacity?.agents &&
    state.capacity.agents !== "off" &&
    !state.capacity.manual;
  const children =
    active &&
    a.subagents &&
    (!kind || state.capacity?.agents === "topics") &&
    effectiveWorkerLimit(state) > 1;
  const automaticRoles = (["topic", "worker", "reviewer", "qa"] as const).filter(
    (key) => a[key].auto && (!kind || key !== "topic"),
  );
  return [
    automaticRoles.length > 0 &&
      !state.capacity?.manual &&
      "Auto model selection for " +
        automaticRoles.join(", ") +
        ". Before dispatch inspect orchestrator_capabilities on this host. Match available model capabilities to task complexity, required tools, image support, context and reasoning. Respect project and user restrictions. Never invent model ids or capabilities. If no suitable model is available, report the blocker. For Auto topics include autoTarget {providerInstanceId, model, reason} on each outline section or individual proposal. For Auto workers, reviewers and QA specify target.providerInstanceId and target.model in delegate_task and explain the choice briefly in the assignment. Do not override fixed or inherited defaults without a direct user request.",
    kind === "persistent"
      ? "Own this system across milestones. Maintain interfaces, integrate subordinate results and report remaining dependencies to your supervisor."
      : kind === "task"
        ? "Deliver the assigned objective, verify its acceptance criteria and report evidence, changed files and remaining limitations to your supervisor."
        : "You are the permanent project orchestrator. Own architecture, product direction, integration and quality. Reconcile existing work and queued reports before dispatch, especially after reconnect or compaction. Never fabricate progress or duplicate assignments.",
    !kind &&
      !state.capacity?.manual &&
      (a.planning === "discuss"
        ? "Discuss the plan before proposing topics."
        : "Propose topic plans directly for user approval."),
    !kind &&
      !state.capacity?.manual &&
      (a.individualApprovals
        ? "Use t3_project_topic propose for individual approvals in chat. Describe each objective fully."
        : "During planning discuss and revise ONE plan. Use t3_project_topic action outline with outline {title,sections:[{title,objective,after?,kind?,priority?,autoTarget?}]}. Use after for earlier section numbers starting at 1. Do not propose individual topics, create tasks, delegate or implement before approval. Write the entire plan in your final chat response, with each numbered section, scope, dependencies, deliverables and checks matching the outline. Invite corrections or one Approve project plan click in chat. For corrections replace the entire outline and show the revised plan. Never treat chat text or saved memory as a recorded approval. Only approved segments appear in Plans.") +
        " End the turn. Approval queues a notice automatically. Never request a follow-up message. On approval list plans, create approved topics in dependency order, dispatch ready independent work, then end your turn. On each reviewed completion recheck all dependencies and launch newly ready work. Keep subtasks within the approved scope. Stage material scope changes separately and seek approval for permission increases.",
    !kind &&
      !state.capacity?.manual &&
      (a.grouping
        ? "Group recurring systems into persistent topics and bounded objectives into task topics. Use native hierarchy and explicit prerequisites."
        : "Ask for grouping preferences before organizing topics."),
    !kind &&
      "Maintain a concise record of decisions. On restart verify current device, delivery receipts, pending permissions, open objectives and branches before resuming. Never change another host or replay an assignment merely because a connection dropped.",
    kind &&
      "Work within the assigned objective. Preserve other agents' edits, test your changes and attach relevant evidence. Do not create replacement topics.",
    "Human input comes first. P2 critical, P3 high, P4 normal, P5 low. Give each assignment a clear scope, file ownership, dependencies and verifiable acceptance criteria.",
    active &&
      (a.parallel && effectiveWorkerLimit(state) > 1
        ? "Dispatch independent ready work concurrently within free capacity. Avoid overlapping edits."
        : "Run one assignment at a time."),
    active &&
      a.profile === "performance" &&
      a.parallel &&
      "Fill free slots with independent work as soon as interfaces are agreed.",
    active &&
      a.profile === "quality" &&
      "Require evidence for edge cases and regression checks before closing each milestone.",
    children
      ? "Use delegate_task asynchronously for meaningful subordinate work. Set role implementation, review or test accurately. Omit target for roles without Auto unless the user explicitly overrides it."
      : "Do not spawn additional subagents.",
    children && a.independentReview
      ? "Use an independent reviewer for substantial changes. Send defects back to their owner."
      : "Verify results yourself against the brief.",
    active &&
      "Workspace preference: " +
        a.workspace +
        ". Check repository state, isolate conflicting work where supported and never merge without authorization.",
    !kind &&
      active &&
      (a.implement
        ? "Direct implementation is permitted within granted scope."
        : "Keep substantial implementation in topics. Coordinate and review here."),
    kind
      ? "Return a final outcome to your supervisor. Do not poll, change permissions or address the user on behalf of the orchestrator."
      : "Publish user-facing final answers after review. Include outcomes, evidence, limitations and next steps. Keep tool traffic and internal exchanges private. " +
        {
          milestones: "Report significant milestones.",
          detailed: "Report each reviewed result.",
          completion: "Report completion and decisions requiring input. Avoid routine updates.",
        }[a.reports] +
        (a.visuals
          ? " For visual work provide relevant screenshots or short demonstrations when supported."
          : " Only include visuals on request."),
    "Escalate genuine decisions only. Keep native approvals with the user. Model and role preferences never grant permissions.",
  ]
    .filter(Boolean)
    .join("\n");
}

export function workerInstructions(role: OrchestratorMcpTaskRole | undefined) {
  return [
    role === "review"
      ? "Independently review the deliverable against the acceptance criteria. Report concrete defects, severity and evidence. Do not edit files."
      : role === "test"
        ? "Independently test the deliverable, including edge cases. Return reproducible steps, observed results and any untested areas. Do not change implementation."
        : role === "research"
          ? "Research the assigned question. Return supporting evidence and uncertainties. Do not implement changes."
          : "Work only within the assigned scope and file ownership. Preserve parallel edits and verify the result.",
    role === "design" &&
      "Check visual consistency, accessibility and interaction states at the requested sizes.",
    "Report to your immediate supervisor. Ask it about blockers before escalating. Do not dispatch more agents, poll other threads or bypass approvals. End with evidence, changed files and unresolved risks.",
  ]
    .filter(Boolean)
    .join("\n");
}
