import type {
  ProjectOwnership,
  ServerProvider,
  ProjectId,
  DashboardDirectory,
  EnvironmentId,
} from "@t3tools/contracts";
import {
  eligibleCoordinatorProviders,
  coordinatorReasoning,
  pilotCoordinatorModel,
} from "@t3tools/shared/projectCoordinator";

// Imported native sessions retain their provider credentials and history. Only an
// existing host binding proves coordinator identity. Never retag a title match.
export function importAssignment(
  state: ProjectOwnership | null,
  projectId: ProjectId,
  registry: EnvironmentId,
  directory: DashboardDirectory | undefined,
  providers: readonly ServerProvider[],
  pilot = false,
) {
  if (state?.pending || (state && state.registry !== registry)) return null;
  if (state?.coordinator?.ready) return "keep";
  if (state && state.owner !== projectId) return null;
  if (
    !state &&
    directory?.projects.some(
      (p) =>
        p.homeProjectId === projectId ||
        p.members.some((m) => m.environmentId === registry && m.projectId === projectId),
    )
  )
    return null;
  const reserved = state?.coordinator;
  if (
    reserved &&
    reserved.runtimeMode !== "approval-required" &&
    !(pilot && reserved.runtimeMode === "auto")
  )
    return null;
  const runtimeMode = reserved?.runtimeMode ?? (pilot ? "auto" : "approval-required");
  if (pilot && !reserved) {
    const choice = pilotCoordinatorModel(providers);
    if (choice)
      return {
        instanceId: choice.instanceId,
        model: choice.model,
        effort: "high",
        runtimeMode,
      };
  }
  for (const provider of eligibleCoordinatorProviders(providers, runtimeMode)) {
    if (reserved && reserved.modelSelection.instanceId !== provider.instanceId) continue;
    for (const model of [...provider.models].sort(
      (a, b) => Number(!!b.isDefault) - Number(!!a.isDefault),
    )) {
      if (!reserved && model.isLegacy) continue;
      if (reserved && reserved.modelSelection.model !== model.slug) continue;
      const control = coordinatorReasoning(provider, model);
      const saved = reserved?.modelSelection.options?.find((o) => o.id === control?.id)?.value;
      const effort = reserved
        ? typeof saved === "string"
          ? saved
          : null
        : provider.driver === "claudeAgent"
          ? (["medium", "low", "high"].find((level) =>
              control?.options.some((o) => o.id === level),
            ) ?? null)
          : (control?.options.find((o) => o.id === "medium")?.id ??
            control?.options[0]?.id ??
            null);
      if (provider.driver === "claudeAgent" && !effort) continue;
      return {
        instanceId: provider.instanceId,
        model: model.slug,
        effort,
        runtimeMode,
      };
    }
  }
  return null;
}
