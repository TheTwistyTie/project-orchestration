import type { EnvironmentId } from "@t3tools/contracts";

export type WorkerChoices = NonNullable<
  import("@t3tools/contracts").OrchestratorMcpCapabilitiesResult["linkedWorkers"]
>;

export function workerTargets(
  providers: import("@t3tools/contracts").OrchestratorMcpCapabilitiesResult["providers"],
  model?: string,
) {
  return providers
    .filter((p) => p.canRunChildTask)
    .map((p) => ({
      providerInstanceId: p.providerInstanceId,
      models: p.models
        .filter((m) => !model || m.id === model)
        .slice(0, 6)
        .map((m) => m.id),
    }))
    .filter((p) => p.models.length);
}

export function needsPlacement(
  input: import("@t3tools/contracts").OrchestratorMcpDelegateTaskInput,
  auto: boolean,
) {
  return (
    auto &&
    (input.role === "review" || input.role === "test") &&
    input.useLinkedWorker === undefined &&
    !input.target?.environmentId &&
    !input.target?.projectId &&
    !input.workerPlatform
  );
}

export interface WorkerHost {
  environmentId: EnvironmentId;
  platform: string;
  providers: readonly string[];
  cpu: number | null;
  memory: number;
  pressure: readonly string[];
}

// Exclude saturated machines. Prefer low pressure, then CPU headroom and available memory.
// Stable final ordering makes tied recommendations independent of probe completion order.
export function rankWorkers<T extends WorkerHost>(hosts: readonly T[], os?: string) {
  const pressure = (host: WorkerHost) =>
    host.pressure.filter((level) => level === "elevated").length;
  return hosts
    .filter(
      (host) =>
        (!os || os === host.platform) &&
        host.providers.length > 0 &&
        !host.pressure.includes("severe"),
    )
    .sort(
      (a, b) =>
        pressure(a) - pressure(b) ||
        (a.cpu ?? 101) - (b.cpu ?? 101) ||
        b.memory - a.memory ||
        a.environmentId.localeCompare(b.environmentId),
    );
}
