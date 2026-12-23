import { type ProjectOwnership, type ProjectPlanRequest, type ThreadId } from "@t3tools/contracts";
import { useRef, useState } from "react";
import { runtimeModeConfig } from "./chat/runtimeModeConfig";
import { T, useGT, useMessages } from "gt-react";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { Button } from "./ui/button";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
export function ProjectPlanPanel({
  state,
  titles,
  label,
  unverified,
  open,
}: {
  state: ProjectOwnership;
  titles: ReadonlyMap<ThreadId, { title: string }>;
  label: string;
  /** Some assignments have no receipt, or were refused and still hold a slot. */
  unverified: boolean;
  open: (id: ThreadId) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [title, setTitle] = useState("");
  const [objective, setObjective] = useState("");
  const [priority, setPriority] = useState<2 | 3 | 4 | 5>(3);
  const [dependencies, setDependencies] = useState<ThreadId[]>([]);
  const [includeBrief, share] = useState(false);
  const [persistent, setPersistent] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState("");
  const change = useAtomCommand(serverEnvironment.projectPlan, { reportFailure: false });
  async function submit(operation: ProjectPlanRequest["operation"]) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const r = await change({
        environmentId: state.registry,
        input: {
          registry: state.registry,
          projectId: state.owner,
          logicalId: state.logicalId,
          revision: state.revision,
          operation,
        },
      });
      if (r._tag === "Failure") throw squashAtomCommandFailure(r);
      if (operation.type === "propose") {
        setDependencies([]);
        share(false);
        setObjective("");
        setTitle("");
      }
      if (operation.type === "create") open(operation.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : gt`Refresh the project to check the plan.`);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  // Decisions first: an approval should not wait below finished plans.
  const plans = (state.plans ?? []).toSorted(
    (a, b) => Number(b.status === "proposed") - Number(a.status === "proposed"),
  );
  return (
    <div>
      {unverified && (
        <p role="status" className="mb-3 rounded-md bg-warning-surface p-2">
          <T>
            Check the original assignment receipt before retrying. Release only unused or rejected
            slots. Do not send a second request.
          </T>
        </p>
      )}
      <fieldset disabled={busy} className="grid gap-2">
        {!plans.length && (
          <p className="text-muted-foreground">
            <T>No plans yet. Propose one below, or ask the orchestrator to.</T>
          </p>
        )}
        {plans.map((p) => (
          <div key={p.id} className="grid gap-1 border-b pb-3">
            {p.dependsOn?.length ? (
              <p>
                <T>Prerequisites</T> ·{" "}
                {p.dependsOn
                  .map(
                    (id) =>
                      titles.get(id)?.title ??
                      state.plans?.find((plan) => plan.id === id)?.title ??
                      id,
                  )
                  .join(", ")}
              </p>
            ) : null}
            <strong>
              {p.title} · P{p.priority} · {p.kind}
            </strong>
            <p className="whitespace-pre-wrap break-words">{p.objective}</p>
            {p.brief && (
              <p>
                <T>Includes the first direct prompt and its attachments</T> · {label} · {p.brief.id}{" "}
                · {p.brief.digest.slice(0, 10)}
                <br />
                {p.brief.preview} · {p.brief.names.join(", ")}
              </p>
            )}
            <span>
              {label} · {p.modelSelection.instanceId} / {p.modelSelection.model} ·{" "}
              {p.status === "created"
                ? messages(runtimeModeConfig[p.initialMode ?? "approval-required"].label)
                : gt`Default: ${{ mode: messages(runtimeModeConfig[state.permissionDefaults?.initial ?? "approval-required"].label) }}`}
            </span>
            <div className="flex flex-wrap items-center gap-3 text-primary">
              {p.status === "proposed" ? (
                <>
                  <Button
                    type="button"
                    size="xs"
                    onClick={() => void submit({ type: "approve", id: p.id })}
                  >
                    <T>Approve plan</T>
                  </Button>
                  <button onClick={() => void submit({ type: "discard", id: p.id })}>
                    <T>Discard</T>
                  </button>
                </>
              ) : p.status === "approved" ? (
                <>
                  <button onClick={() => void submit({ type: "discard", id: p.id })}>
                    <T>Discard plan and keep any existing thread</T>
                  </button>
                  <button onClick={() => void submit({ type: "create", id: p.id })}>
                    <T>Create approved topic</T>
                  </button>
                </>
              ) : (
                <>
                  {p.status === "created" ? (
                    <>
                      {!p.assignment ? (
                        <>
                          <button onClick={() => void submit({ type: "discard", id: p.id })}>
                            <T>Discard plan only</T>
                          </button>
                          <button onClick={() => void submit({ type: "reserve", id: p.id })}>
                            <T>Reserve worker</T> · {label}
                          </button>
                        </>
                      ) : (
                        <>
                          <span>
                            {p.assignment.attempted ? (
                              <T>Delivery unconfirmed · check the topic before retrying</T>
                            ) : (
                              <T>Reserved</T>
                            )}{" "}
                            · {label} · {p.assignment.actor} · {p.assignment.at}
                          </span>
                          {p.assignment.attempted && (
                            <button onClick={() => void submit({ type: "cancelStart", id: p.id })}>
                              <T>Cancel only if undelivered</T>
                            </button>
                          )}
                          <button onClick={() => void submit({ type: "releaseSlot", id: p.id })}>
                            <T>Release unused or rejected slot</T>
                          </button>
                          <button
                            onClick={() =>
                              void submit({
                                type: "submit",
                                id: p.id,
                                ...(p.dependsOn?.length
                                  ? { prerequisitesAccepted: true as const }
                                  : {}),
                              })
                            }
                          >
                            {p.assignment.attempted ? (
                              <T>Check receipt and retry same assignment if missing</T>
                            ) : p.dependsOn?.length ? (
                              <T>Confirm prerequisites are met and start task</T>
                            ) : (
                              <T>Start task</T>
                            )}
                          </button>
                        </>
                      )}
                    </>
                  ) : (
                    <span>
                      <T>Submitted</T> · {label} · {p.submission?.at}{" "}
                      {p.assignment && <code className="break-all">{p.assignment.command}</code>}
                    </span>
                  )}
                  <button onClick={() => open(p.id)}>
                    <T>Open topic</T>
                  </button>
                </>
              )}
            </div>
          </div>
        ))}
        <h3 className="pt-2 font-medium">
          <T>Propose a plan</T>
        </h3>
        <p className="text-muted-foreground">
          <T>
            Approve one plan at a time. You or the coordinator can then create the topic. Starting
            work is separate. Tasks share this project checkout. Filesystem permissions stay
            separate.
          </T>
        </p>
        <input
          className="rounded border p-2"
          placeholder={gt`Topic title`}
          value={title}
          maxLength={120}
          onChange={(e) => setTitle(e.target.value)}
        />
        {dependencies.length > 0 && (
          <button onClick={() => setDependencies([])}>
            <T>Clear prerequisites</T>
          </button>
        )}
        {state.topics?.rows.some((r) => r.kind) && (
          <details>
            <summary>
              <T>Prerequisites</T> ({dependencies.length})
            </summary>
            {state.topics.rows
              .filter((r) => r.kind)
              .map((r) => (
                <label key={r.id} className="flex gap-2 py-1">
                  <input
                    type="checkbox"
                    disabled={
                      !dependencies.includes(r.id) &&
                      (dependencies.length >= 16 || !titles.has(r.id))
                    }
                    checked={dependencies.includes(r.id)}
                    onChange={(e) =>
                      setDependencies(
                        e.target.checked
                          ? [...dependencies, r.id]
                          : dependencies.filter((id) => id !== r.id),
                      )
                    }
                  />
                  {titles.get(r.id)?.title ??
                    state.plans?.find((p) => p.id === r.id)?.title ??
                    r.id}
                </label>
              ))}
          </details>
        )}
        <label>
          <input type="checkbox" checked={includeBrief} onChange={(e) => share(e.target.checked)} />{" "}
          <T>Share the original project prompt and attachments with this topic</T>
        </label>
        {state.knowledge?.at(-1) && (
          <button
            type="button"
            className="project-action"
            disabled={!!title || !!objective}
            onClick={() => {
              const k = state.knowledge?.at(-1);
              if (k) {
                setTitle((k.direction || k.summary).slice(0, 120));
                setObjective((k.plan || k.direction || k.summary).slice(0, 4000));
              }
            }}
          >
            <T>Draft plan from current summary</T>
          </button>
        )}
        <textarea
          className="rounded border p-2"
          placeholder={gt`Agreed objective and acceptance criteria`}
          value={objective}
          maxLength={4000}
          onChange={(e) => setObjective(e.target.value)}
        />
        <div className="flex gap-3">
          <select
            aria-label={gt`Priority`}
            value={priority}
            onChange={(e) => setPriority(Number(e.target.value) as 2 | 3 | 4 | 5)}
          >
            {[2, 3, 4, 5].map((n) => (
              <option key={n} value={n}>
                P{n}
              </option>
            ))}
          </select>
          <label>
            <input
              type="checkbox"
              checked={persistent}
              onChange={(e) => setPersistent(e.target.checked)}
            />{" "}
            <T>Persistent topic</T>
          </label>
          <button
            className="ml-auto disabled:opacity-40"
            disabled={!title.trim() || !objective.trim()}
            onClick={() =>
              void submit({
                type: "propose",
                includeBrief,
                draft: {
                  dependsOn: dependencies,
                  title: title.trim(),
                  objective: objective.trim(),
                  priority,
                  kind: persistent ? "persistent" : "task",
                },
              })
            }
          >
            <T>Propose plan</T>
          </button>
        </div>
      </fieldset>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
