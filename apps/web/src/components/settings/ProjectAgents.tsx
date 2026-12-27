import { useState } from "react";
import { useAtomValue } from "@effect/atom-react";
import {
  type ProjectAgentSettings,
  type ProjectOwnership,
  type ModelSelection,
  type ProjectId,
  type EnvironmentId,
} from "@t3tools/contracts";
import {
  agentPreset,
  agentRoles,
  coordinatorReasoning,
  eligibleCoordinatorProviders,
} from "@t3tools/shared/projectCoordinator";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { Button } from "../ui/button";
import { CheckIcon } from "lucide-react";
import { T, useGT } from "gt-react";
type Choice = ProjectAgentSettings["worker"];
const levels = ["inherit", "low", "medium", "high"] as const;

export function AgentPicker({
  label,
  environmentId,
  projectId = null,
  parent,
  value,
  change,
  summary = false,
  disabled = false,
}: {
  label: string;
  environmentId: EnvironmentId;
  projectId?: ProjectId | null;
  parent?: ModelSelection | undefined;
  value: Choice;
  change: (choice: Choice) => void;
  summary?: boolean;
  disabled?: boolean;
}) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const providers = eligibleCoordinatorProviders(
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? [],
  ).filter((p) => !summary || p.driver === "claudeAgent" || p.driver === "codex");
  const selected = value.model ?? parent;
  const provider = selected
    ? providers.find((p) => p.instanceId === selected.instanceId)
    : providers[0];
  const active =
    selected ??
    (provider?.models[0]
      ? { instanceId: provider.instanceId, model: provider.models[0].slug }
      : undefined);
  const entries = providerInstanceEntriesFor(providers, settings, projectId);
  const models = getCustomModelOptionsByInstance(
    settings,
    providers,
    active?.instanceId,
    active?.model,
  );
  const model = provider?.models.find((m) => m.slug === active?.model);
  const control = provider && model ? coordinatorReasoning(provider, model) : undefined;
  const names = {
    inherit: value.model || value.auto ? gt`Default` : gt`Inherit`,
    low: gt`Low`,
    medium: gt`Medium`,
    high: gt`High`,
  };
  const inherit = gt`Inherit from parent`;
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
      {active && entries.length ? (
        <ProviderModelPicker
          environmentId={environmentId}
          disabled={disabled}
          activeInstanceId={active.instanceId}
          model={active.model}
          lockedProvider={null}
          instanceEntries={entries}
          modelOptionsByInstance={models}
          triggerAriaLabel={label}
          {...(!value.model
            ? { triggerLabel: value.auto ? gt`Auto` : inherit }
            : !model
              ? { triggerLabel: gt`Unavailable` }
              : {})}
          triggerSuffix={
            <span className="text-xs text-muted-foreground">{names[value.effort]}</span>
          }
          getModelDisabledReason={(id, slug) =>
            providers.some((p) => p.instanceId === id && p.models.some((m) => m.slug === slug))
              ? null
              : gt`Unavailable on this host`
          }
          onInstanceModelChange={(instanceId, slug) => {
            const p = providers.find((x) => x.instanceId === instanceId);
            const m = p?.models.find((x) => x.slug === slug);
            const descriptor = p && m ? coordinatorReasoning(p, m) : undefined;
            const effort = descriptor?.options.some((o) => o.id === value.effort)
              ? value.effort
              : descriptor?.options.some((o) => o.id === "medium")
                ? "medium"
                : "inherit";
            change({ model: { instanceId, model: slug }, effort });
          }}
          effortColumn={
            <div className="min-w-36 p-2">
              <div className="px-2 py-2 text-xs font-medium text-muted-foreground">
                <T>Reasoning</T>
              </div>
              {levels.map((level) => (
                <button
                  type="button"
                  role="menuitemradio"
                  key={level}
                  aria-checked={value.effort === level}
                  data-effort-level={level}
                  disabled={
                    level !== "inherit" &&
                    ((summary && !value.model) ||
                      (!value.auto && !control?.options.some((o) => o.id === level)))
                  }
                  className="flex w-full items-center justify-between rounded-md px-2 py-2 text-sm hover:bg-muted disabled:opacity-40"
                  onClick={() => change({ ...value, effort: level })}
                >
                  {names[level]}
                  {level === value.effort && <CheckIcon className="size-3.5" />}
                </button>
              ))}
            </div>
          }
          footer={
            <div className="flex flex-wrap items-center gap-2">
              {!summary && (
                <Button
                  type="button"
                  size="sm"
                  variant={value.auto ? "default" : "ghost"}
                  onClick={() => change({ auto: true, model: null, effort: "inherit" })}
                >
                  <T>Auto</T>
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => change({ model: null, effort: "inherit" })}
              >
                {inherit}
              </Button>
              {!summary && (
                <span className="text-xs text-muted-foreground">
                  <T>Auto selects a model for each task based on available capabilities.</T>
                </span>
              )}
            </div>
          }
        />
      ) : (
        <span className="text-xs text-muted-foreground">{gt`No available models`}</span>
      )}
      {(value.model || value.auto) && (
        <Button
          disabled={disabled}
          variant="ghost-muted"
          size="xs"
          onClick={() => change({ model: null, effort: "inherit" })}
        >
          {inherit}
        </Button>
      )}
    </div>
  );
}

export function ProjectAgents({ state, writable }: { state: ProjectOwnership; writable: boolean }) {
  const gt = useGT();
  const [draft, set] = useState<ProjectAgentSettings | null>(null);
  const [pending, busy] = useState(false);
  const [error, fail] = useState("");
  const save = useAtomCommand(serverEnvironment.projectPlan, { reportFailure: false });
  const a = draft ?? state.agentSettings ?? agentPreset("balanced");
  const locked = pending || !writable;
  const patch = (changes: Partial<ProjectAgentSettings>) =>
    set({ ...a, ...changes, profile: "custom" });
  const roles = {
    topic: gt`Topic agents`,
    worker: gt`Subagents`,
    reviewer: gt`Reviewers`,
    qa: gt`Quality assurance`,
  };
  const profiles = {
    balanced: gt`Balanced`,
    performance: gt`Performance`,
    quality: gt`Quality`,
    economy: gt`Economy`,
    custom: gt`Custom`,
  };
  const switches = {
    individualApprovals: gt`Approve each topic separately`,
    grouping: gt`Suggest topic groups`,
    subagents: gt`Allow subagent creation`,
    parallel: gt`Parallel assignments`,
    independentReview: gt`Request independent reviews`,
    visuals: gt`Include visual evidence when useful`,
    implement: gt`Allow orchestrator implementation`,
  };
  const choices = {
    planning: { discuss: gt`Discuss before proposing`, propose: gt`Propose directly for approval` },
    workspace: {
      auto: gt`Choose per task`,
      shared: gt`Shared folder`,
      worktree: gt`Separate worktrees`,
    },
    reports: {
      milestones: gt`Milestones`,
      detailed: gt`Each reviewed result`,
      completion: gt`Completion and decisions`,
    },
  };
  const titles = {
    planning: gt`Planning`,
    workspace: gt`Worker checkout`,
    reports: gt`Progress reports`,
  };
  async function submit() {
    busy(true);
    fail("");
    try {
      const result = await save({
        environmentId: state.registry,
        input: {
          projectId: state.owner,
          registry: state.registry,
          revision: state.revision,
          logicalId: state.logicalId,
          operation: { type: "agentSettings", settings: a },
        },
      });
      if (result._tag === "Failure")
        throw new Error(gt`Could not save. Check model availability and refresh the project.`);
      set(null);
    } catch (e) {
      fail(e instanceof Error ? e.message : gt`Could not save settings.`);
    } finally {
      busy(false);
    }
  }
  return (
    <section className="mt-5 space-y-3 border-t pt-4">
      <h3 className="font-semibold">
        <T>Agent configuration</T>
      </h3>
      <p className="text-xs text-muted-foreground">
        <T>
          Choose the orchestrator in chat. These defaults apply to new plans and local delegated
          tasks. Existing threads keep their models and permissions.
        </T>
      </p>
      <fieldset disabled={locked} className="min-w-0 space-y-3">
        <div className="space-y-1">
          <h4 className="text-sm font-medium">
            <T>Development quality</T>
          </h4>
          <div className="flex flex-wrap gap-1">
            {(["rapid", "balanced", "production"] as const).map((delivery) => (
              <Button
                key={delivery}
                size="sm"
                variant={(a.delivery ?? "balanced") === delivery ? "default" : "ghost"}
                aria-pressed={(a.delivery ?? "balanced") === delivery}
                onClick={() => set({ ...a, delivery })}
              >
                {
                  {
                    rapid: gt`Rapid prototype`,
                    balanced: gt`Balanced`,
                    production: gt`Production`,
                  }[delivery]
                }
              </Button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            {
              {
                rapid: gt`Smoke tests and self-review. Independent review for blockers only.`,
                balanced: gt`Targeted tests and one independent review per milestone. Repeat only for significant defects.`,
                production: gt`Full verification and up to two independent reviews per milestone before release checks.`,
              }[a.delivery ?? "balanced"]
            }
          </p>
        </div>
        <h4 className="text-sm font-medium">
          <T>Model and agent presets</T>
        </h4>
        <div className="flex flex-wrap gap-1">
          {(Object.keys(profiles) as Array<keyof typeof profiles>).map((key) => (
            <Button
              key={key}
              size="sm"
              variant={key === a.profile ? "default" : "ghost"}
              aria-pressed={key === a.profile}
              onClick={() => {
                const preset = agentPreset(key);
                if (key === "custom") {
                  patch({});
                  return;
                }
                set({
                  ...preset,
                  delivery: a.delivery ?? "balanced",
                  individualApprovals: a.individualApprovals ?? false,
                  ...Object.fromEntries(
                    agentRoles.map((role) => [
                      role,
                      {
                        ...preset[role],
                        model: a[role].model,
                        ...(a[role].auto ? { auto: true } : {}),
                      },
                    ]),
                  ),
                });
              }}
            >
              {profiles[key]}
            </Button>
          ))}
        </div>
        {!state.agentSettings && !draft && (
          <p className="text-xs text-muted-foreground">
            <T>
              Save to apply these role defaults. Until then, new agents inherit their parent’s model
              and reasoning.
            </T>
          </p>
        )}
        <div className="divide-y rounded-md border px-3">
          {agentRoles.map((role) => (
            <div key={role} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>{roles[role]}</span>
              <AgentPicker
                label={roles[role]}
                environmentId={state.registry}
                projectId={state.owner}
                parent={
                  role === "topic"
                    ? state.coordinator?.modelSelection
                    : (a.topic.model ?? state.coordinator?.modelSelection)
                }
                value={a[role]}
                disabled={locked}
                change={(choice) => patch({ [role]: choice })}
              />
            </div>
          ))}
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          {(Object.keys(switches) as Array<keyof typeof switches>).map((key) => (
            <label className="flex items-center gap-2" key={key}>
              <input
                type="checkbox"
                checked={a[key] ?? false}
                onChange={(e) => patch({ [key]: e.target.checked })}
              />
              {switches[key]}
            </label>
          ))}
        </div>
        {(Object.keys(choices) as Array<keyof typeof choices>).map((key) => (
          <label key={key} className="flex flex-wrap items-center justify-between gap-2">
            {titles[key]}
            <select
              className="rounded-md border bg-background px-2 py-1"
              value={a[key]}
              onChange={(e) => patch({ [key]: e.target.value })}
            >
              {Object.entries(choices[key]).map(([v, name]) => (
                <option key={v} value={v}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        ))}
        <p className="text-xs text-muted-foreground">
          <T>
            Delegation mode and permission limits still apply. Turning off parallel assignments
            limits new project work to one slot. Plans always require approval.
          </T>
        </p>
        {error && <p role="alert">{error}</p>}
        <div className="flex justify-end gap-2">
          {draft && (
            <Button variant="ghost" size="sm" onClick={() => set(null)}>
              <T>Cancel</T>
            </Button>
          )}
          <Button
            size="sm"
            disabled={!draft && !!state.agentSettings}
            onClick={() => void submit()}
          >
            <T>Save agent settings</T>
          </Button>
        </div>
      </fieldset>
    </section>
  );
}
