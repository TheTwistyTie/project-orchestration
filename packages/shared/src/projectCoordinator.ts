import type { RuntimeMode, ServerProvider, ServerProviderModel } from "@t3tools/contracts";
export function eligibleCoordinatorProviders(
  providers: readonly ServerProvider[],
  runtimeMode: RuntimeMode = "approval-required",
) {
  return providers.filter(
    (p) =>
      p.enabled &&
      p.installed &&
      p.auth.status === "authenticated" &&
      p.status !== "error" &&
      p.status !== "disabled" &&
      p.availability !== "unavailable" &&
      p.models.length > 0 &&
      (!p.supportedRuntimeModes?.length || p.supportedRuntimeModes.includes(runtimeMode)),
  );
}
export function coordinatorReasoning(provider: ServerProvider, model: ServerProviderModel) {
  const control = model.capabilities?.optionDescriptors?.find(
    (d) =>
      d.type === "select" &&
      (d.role === "reasoning" || d.id === "reasoningEffort" || d.id === "effort"),
  );
  if (!control || control.type !== "select") return undefined;
  return {
    ...control,
    options: control.options.filter(
      (o) => provider.driver !== "claudeAgent" || ["low", "medium", "high"].includes(o.id),
    ),
  };
}

import type { ProjectAgentSettings, ModelSelection } from "@t3tools/contracts";
export const agentRoles = ["topic", "worker", "reviewer", "qa"] as const;
export function agentPreset(profile: ProjectAgentSettings["profile"]): ProjectAgentSettings {
  const choice = (effort: ProjectAgentSettings["topic"]["effort"]) => ({ model: null, effort });
  const economy = profile === "economy",
    quality = profile === "quality",
    speed = profile === "performance";
  return {
    profile,
    topic: choice(economy ? "medium" : "high"),
    worker: choice(economy ? "low" : quality ? "high" : "medium"),
    reviewer: choice(economy ? "medium" : "high"),
    qa: choice(quality ? "high" : economy ? "low" : "medium"),
    grouping: true,
    subagents: true,
    parallel: !economy,
    independentReview: !economy,
    visuals: !economy,
    implement: false,
    reports: quality ? "detailed" : economy ? "completion" : "milestones",
    workspace: "auto",
    planning: speed ? "propose" : "discuss",
  };
}

export function pilotAgentDefaults(): ProjectAgentSettings {
  const settings = agentPreset("quality");
  const auto = (role: (typeof agentRoles)[number]) => ({ ...settings[role], auto: true });
  return {
    ...settings,
    workspace: "worktree",
    individualApprovals: false,
    topic: auto("topic"),
    worker: auto("worker"),
    reviewer: auto("reviewer"),
    qa: auto("qa"),
  };
}

export function pilotCoordinatorModel(
  providers: readonly ServerProvider[],
  preferred?: ModelSelection | null,
): ModelSelection | undefined {
  const eligible = eligibleCoordinatorProviders(providers, "auto").filter(
    (p) => p.driver === "claudeAgent",
  );
  eligible.sort(
    (a, b) =>
      Number(b.instanceId === preferred?.instanceId) -
      Number(a.instanceId === preferred?.instanceId),
  );
  for (const provider of eligible) {
    const model = provider.models.find((m) => !m.isLegacy && /^claude-opus-5[.-]6$/iu.test(m.slug));
    if (!model) continue;
    const reasoning = coordinatorReasoning(provider, model);
    if (!reasoning?.options.some((o) => o.id === "high")) continue;
    return {
      instanceId: provider.instanceId,
      model: model.slug,
      options: [
        { id: reasoning.id, value: "high" },
        { id: "fastMode", value: false },
        { id: "ultracode", value: false },
      ],
    };
  }
  return undefined;
}

export function agentSelection(
  parent: ModelSelection,
  choice: ProjectAgentSettings["worker"] | undefined,
): ModelSelection {
  if (!choice) return parent;
  const selection = choice.model ?? parent;
  if (choice.effort === "inherit") return selection;
  return {
    ...selection,
    options: (selection.options ?? []).map((option) =>
      ["effort", "reasoningEffort", "reasoning"].includes(option.id)
        ? { ...option, value: choice.effort }
        : option,
    ),
  };
}

export function effectiveWorkerLimit(state: import("@t3tools/contracts").ProjectOwnership) {
  const limit = state.capacity?.limit ?? 4;
  return state.agentSettings?.parallel === false ? Math.min(limit, 1) : limit;
}
