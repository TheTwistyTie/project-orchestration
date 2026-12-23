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
