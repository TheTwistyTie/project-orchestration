import { isRuntimeModeAbove, type ProjectOwnership, type RuntimeMode } from "@t3tools/contracts";
import { useState } from "react";
import { T, useGT, useMessages } from "gt-react";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { runtimeModeConfig, runtimeModeOptions } from "./chat/runtimeModeConfig";
import { PaneRow } from "./ProjectPane";
import { Button } from "./ui/button";

export function ProjectPermissionDefaults({ state }: { state: ProjectOwnership }) {
  const gt = useGT();
  const m = useMessages();
  const current = state.permissionDefaults;
  const [maximum, setMaximum] = useState<RuntimeMode>(current?.maximum ?? "approval-required");
  const [initial, setInitial] = useState<RuntimeMode | "inherit">(
    current?.initial ?? "approval-required",
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const save = useAtomCommand(serverEnvironment.projectPlan, { reportFailure: false });
  const dirty =
    initial !== (current?.initial ?? "approval-required") ||
    maximum !== (current?.maximum ?? "approval-required");
  async function apply() {
    setBusy(true);
    setError(false);
    try {
      const result = await save({
        environmentId: state.registry,
        input: {
          projectId: state.owner,
          registry: state.registry,
          logicalId: state.logicalId,
          revision: state.revision,
          operation: { type: "permissionDefaults", initial, maximum },
        },
      });
      setError(result._tag === "Failure");
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  const select = (
    title: string,
    value: RuntimeMode | "inherit",
    change: (mode: RuntimeMode) => void,
    ceiling?: RuntimeMode,
  ) => (
    <label className="flex min-w-0 flex-col gap-1.5 text-xs text-muted-foreground">
      {title}
      <select
        disabled={busy}
        className="h-8 w-full min-w-0 rounded-md border bg-background px-2 text-foreground"
        value={value}
        onChange={(e) => {
          if (ceiling && e.target.value === "inherit") setInitial("inherit");
          else change(e.target.value as RuntimeMode);
          setError(false);
        }}
      >
        {ceiling && <option value="inherit">{gt`Inherit from parent`}</option>}
        {runtimeModeOptions.map((mode) => (
          <option key={mode} value={mode} disabled={isRuntimeModeAbove(mode, ceiling)}>
            {m(runtimeModeConfig[mode].label)}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <PaneRow
      title={gt`New thread permissions`}
      description={gt`Applies to new topics and delegated tasks. Agents can’t grant more access than they have. Existing threads keep their current mode.`}
    >
      <div className="mt-3 grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,10rem),1fr))]">
        {select(gt`Delegation limit`, maximum, (mode) => {
          setMaximum(mode);
          if (initial !== "inherit" && isRuntimeModeAbove(initial, mode)) setInitial(mode);
        })}
        {select(gt`Default mode`, initial, setInitial, maximum)}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        {initial === "inherit"
          ? gt`Each worker starts with its parent’s current mode, capped by the delegation limit. Lowering a parent’s permissions also restricts its workers. Raising them never upgrades existing workers.`
          : m(runtimeModeConfig[initial].description)}
      </p>
      {dirty && (
        <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
          {isRuntimeModeAbove(maximum, current?.maximum ?? "approval-required") && (
            <p className="w-full text-xs text-warning">
              {gt`Agents may request up to ${{ mode: m(runtimeModeConfig[maximum].label) }}.`}{" "}
              {m(runtimeModeConfig[maximum].description)}
            </p>
          )}
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setInitial(current?.initial ?? "approval-required");
              setMaximum(current?.maximum ?? "approval-required");
              setError(false);
            }}
          >
            <T>Cancel</T>
          </Button>
          <Button size="sm" disabled={busy} onClick={() => void apply()}>
            <T>Save permissions</T>
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="mt-2 text-xs text-destructive">
          <T>Couldn’t save permissions. Check the current project settings and try again.</T>
        </p>
      )}
    </PaneRow>
  );
}
