import {
  type ProjectOwnership,
  type ProjectPlan,
  type ProjectPlanRequest,
  type ThreadId,
} from "@t3tools/contracts";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { T, useGT, useMessages } from "gt-react";
import { ChevronRightIcon, TriangleAlertIcon } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { cn } from "../lib/utils";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { runtimeModeConfig } from "./chat/runtimeModeConfig";
import { PaneEmpty, PaneError, PaneFacts, PaneStack, useRecordedTime } from "./ProjectPane";
import { Alert, AlertDescription } from "./ui/alert";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "./ui/collapsible";

type PlanStage = "proposed" | "unconfirmed" | "approved" | "created" | "reserved" | "submitted";

function planStage(plan: ProjectPlan): PlanStage {
  if (plan.status !== "created" || !plan.assignment) return plan.status;
  return plan.assignment.attempted ? "unconfirmed" : "reserved";
}

// Whatever waits on a person comes first, and finished plans sink.
const stageOrder: Record<PlanStage, number> = {
  proposed: 0,
  unconfirmed: 1,
  approved: 2,
  created: 2,
  reserved: 2,
  submitted: 3,
};

/** The first sentence that says something the title does not. */
function planBlurb({ title, objective }: ProjectPlan) {
  const lines = objective
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .map((line) =>
      line
        .replace(/^\s*(?:>|[-*+]|\d+[.)])\s+/, "")
        .replace(/\*\*|`/g, "")
        .trim(),
    )
    .filter(Boolean);
  const line =
    lines.find((text) => !text.endsWith(":") && text !== title) ?? lines[0] ?? objective.trim();
  return /^.{24,}?[.!?](?=\s+\p{Lu})/u.exec(line)?.[0] ?? line;
}

function PlanItem({
  plan,
  state,
  importance,
  titles,
  label,
  busy,
  error,
  submit,
  open,
}: {
  plan: ProjectPlan;
  state: ProjectOwnership;
  importance?: ((id: ThreadId) => ProjectPlan["priority"] | null | undefined) | undefined;
  titles: ReadonlyMap<ThreadId, { title: string }>;
  label: string;
  busy: boolean;
  error: string | undefined;
  submit: (operation: ProjectPlanRequest["operation"]) => void;
  open: (id: ThreadId) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const recorded = useRecordedTime();
  const [expanded, expand] = useState(plan.status === "proposed");
  const { id, assignment, brief } = plan;
  const current = importance?.(id);
  const stage = planStage(plan);
  const status = {
    proposed: { variant: "warning", text: gt`Needs approval` },
    unconfirmed: { variant: "warning", text: gt`Delivery unconfirmed` },
    approved: { variant: "info", text: gt`Approved` },
    created: { variant: "info", text: gt`Topic created` },
    reserved: { variant: "info", text: gt`Worker reserved` },
    submitted: { variant: "success", text: gt`Submitted` },
  } as const;
  const hints: Partial<Record<PlanStage, string>> = {
    proposed:
      state.capacity?.manual || plan.brief
        ? gt`Create this topic manually after approval.`
        : gt`Approval lets the orchestrator create this topic and schedule work when prerequisites are met.`,
    approved:
      state.capacity?.manual || plan.brief
        ? gt`Create the topic before starting work.`
        : gt`The orchestrator handles scheduling. Retry only if notification failed.`,
    created: gt`Discarding removes the plan only. The topic stays.`,
    unconfirmed: gt`Check the topic before retrying. A retry reuses this assignment, and only sends it if no receipt exists.`,
  };
  const preference =
    stage === "proposed" || stage === "approved"
      ? state.permissionDefaults?.initial
      : plan.initialMode;
  const mode =
    preference === "inherit"
      ? gt`Inherit from parent`
      : messages(runtimeModeConfig[preference ?? "approval-required"].label);
  const signed = (entry: { actor: string; at: string } | undefined) =>
    entry && `${recorded(entry.at)} · ${entry.actor}`;
  const act = (
    type: "approve" | "discard" | "create" | "reserve" | "releaseSlot" | "cancelStart",
    text: ReactNode,
    variant: "default" | "outline" | "ghost-destructive",
  ) => (
    <Button size="xs" variant={variant} disabled={busy} onClick={() => submit({ type, id })}>
      {text}
    </Button>
  );
  const start = () =>
    submit({
      type: "submit",
      id,
      ...(plan.dependsOn?.length ? { prerequisitesAccepted: true as const } : {}),
    });

  return (
    <li className="py-1">
      <Collapsible open={expanded} onOpenChange={expand}>
        <CollapsibleTrigger className="-mx-2 flex w-[calc(100%+1rem)] items-start gap-2 rounded-md px-2 py-2 text-left outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
          <ChevronRightIcon
            aria-hidden
            className={cn(
              "mt-0.75 size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none",
              expanded && "rotate-90",
            )}
          />
          <span className="grid min-w-0 flex-1 gap-0.5">
            <span className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
              <span className="min-w-0 grow basis-40 text-sm leading-5 font-medium wrap-anywhere">
                {plan.title}
              </span>
              <Badge variant={status[stage].variant}>{status[stage].text}</Badge>
            </span>
            {!expanded && (
              <span className="line-clamp-2 text-xs leading-normal text-muted-foreground wrap-anywhere">
                {planBlurb(plan)}
              </span>
            )}
          </span>
        </CollapsibleTrigger>
        <CollapsiblePanel animate={false}>
          <div className="grid gap-3 pt-0.5 pb-3 pl-5.5">
            <p className="max-w-prose text-xs leading-relaxed whitespace-pre-wrap text-foreground/85 wrap-anywhere">
              {plan.objective}
            </p>
            {plan.advisory?.length ? (
              <p className="text-xs">
                <T>Can run alongside</T> ·{" "}
                {plan.advisory
                  .map((id) => state.plans?.find((p) => p.id === id)?.title ?? id)
                  .join(", ")}
              </p>
            ) : null}
            {plan.milestones?.length ? (
              <p className="text-xs">
                <T>After first accepted milestone</T> ·{" "}
                {plan.milestones
                  .map((id) => state.plans?.find((p) => p.id === id)?.title ?? id)
                  .join(", ")}
              </p>
            ) : null}
            <PaneFacts
              facts={[
                [
                  gt`Type`,
                  `${plan.kind === "persistent" ? gt`Persistent topic` : gt`Task`} · ${current === null ? gt`Complete` : { 2: gt`Critical`, 3: gt`High`, 4: gt`Normal`, 5: gt`Low` }[current ?? plan.priority]}`,
                ],
                [
                  gt`Prerequisites`,
                  plan.dependsOn
                    ?.map(
                      (dependency) =>
                        titles.get(dependency)?.title ??
                        state.plans?.find((other) => other.id === dependency)?.title ??
                        dependency,
                    )
                    .join(", "),
                ],
                [gt`Host`, label],
                [gt`Model`, `${plan.modelSelection.instanceId} / ${plan.modelSelection.model}`],
                [gt`Model choice`, plan.modelReason],
                [gt`Permissions`, mode],
                [
                  gt`Shares`,
                  brief && (
                    <>
                      <T>The first direct prompt and its attachments</T>
                      {brief.preview && (
                        <span className="block text-muted-foreground">{brief.preview}</span>
                      )}
                      {brief.names.length > 0 && (
                        <span className="block text-muted-foreground">
                          {brief.names.join(", ")}
                        </span>
                      )}
                      <code className="block text-muted-foreground">
                        {brief.id} · {brief.digest.slice(0, 10)}
                      </code>
                    </>
                  ),
                ],
                [gt`Approved`, signed(plan.approval)],
                [gt`Reserved`, signed(assignment)],
                [gt`Submitted`, signed(plan.submission)],
                [gt`Assignment`, assignment && <code>{assignment.command}</code>],
              ]}
            />
            {hints[stage] && (
              <p className="max-w-prose text-xs leading-normal text-pretty text-muted-foreground">
                {hints[stage]}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-1.5">
              {stage === "proposed" && (
                <>
                  {plan.brief || state.capacity?.manual
                    ? act("approve", <T>Approve plan</T>, "default")
                    : state.agentSettings?.individualApprovals && (
                        <Button
                          size="xs"
                          disabled={busy}
                          onClick={() => submit({ type: "approveSet", ids: [id] })}
                        >
                          <T>Approve topic</T>
                        </Button>
                      )}
                  {act("discard", <T>Discard</T>, "ghost-destructive")}
                </>
              )}
              {stage === "approved" && (
                <>
                  {!state.capacity?.manual && !plan.brief && (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy}
                      onClick={() => submit({ type: "notifyApproval", id })}
                    >
                      <T>Retry notification</T>
                    </Button>
                  )}
                  {act("create", <T>Create topic</T>, "default")}
                  {act("discard", <T>Discard plan</T>, "ghost-destructive")}
                </>
              )}
              {stage === "created" && act("reserve", <T>Reserve worker</T>, "default")}
              {stage === "reserved" && (
                <Button size="xs" disabled={busy} onClick={start}>
                  {plan.dependsOn?.length ? (
                    <T>Confirm prerequisites met and start</T>
                  ) : (
                    <T>Start task</T>
                  )}
                </Button>
              )}
              {stage !== "proposed" && stage !== "approved" && (
                <Button
                  size="xs"
                  variant={stage === "unconfirmed" ? "default" : "outline"}
                  onClick={() => open(id)}
                >
                  <T>Open topic</T>
                </Button>
              )}
              {stage === "unconfirmed" && (
                <>
                  <Button size="xs" variant="outline" disabled={busy} onClick={start}>
                    <T>Check receipt, retry if missing</T>
                  </Button>
                  {act("cancelStart", <T>Cancel if undelivered</T>, "ghost-destructive")}
                  {act("releaseSlot", <T>Release rejected slot</T>, "ghost-destructive")}
                </>
              )}
              {stage === "created" && act("discard", <T>Discard plan</T>, "ghost-destructive")}
              {stage === "reserved" &&
                act("releaseSlot", <T>Release unused slot</T>, "ghost-destructive")}
            </div>
          </div>
        </CollapsiblePanel>
      </Collapsible>
      {error && (
        <div className="pb-2 pl-5.5">
          <PaneError>{error}</PaneError>
        </div>
      )}
    </li>
  );
}

export function ProjectPlanPanel({
  review = false,
  state,
  importance,
  titles,
  label,
  unverified,
  open,
}: {
  state: ProjectOwnership;
  importance?: ((id: ThreadId) => ProjectPlan["priority"] | null | undefined) | undefined;
  titles: ReadonlyMap<ThreadId, { title: string }>;
  label: string;
  review?: boolean;
  /** Some assignments have no receipt, or were refused and still hold a slot. */
  unverified: boolean;
  open: (id: ThreadId) => void;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [failure, setFailure] = useState<{ id: ThreadId; message: string } | null>(null);
  const change = useAtomCommand(serverEnvironment.projectPlan, { reportFailure: false });
  async function submit(id: ThreadId, operation: ProjectPlanRequest["operation"]) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setFailure(null);
    try {
      const result = await change({
        environmentId: state.registry,
        input: {
          registry: state.registry,
          projectId: state.owner,
          logicalId: state.logicalId,
          revision: state.revision,
          operation,
        },
      });
      if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      if (operation.type === "create") open(id);
    } catch (cause) {
      setFailure({
        id,
        message:
          cause instanceof Error ? cause.message : gt`Refresh the project to check the plan.`,
      });
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const plans = (state.plans ?? [])
    .filter((p) =>
      review
        ? p.status === "proposed" && p.coordinator === state.coordinator?.threadId
        : p.status !== "proposed",
    )
    .toSorted((a, b) => stageOrder[planStage(a)] - stageOrder[planStage(b)]);
  if (review) {
    const outline =
      state.outline?.coordinator === state.coordinator?.threadId ? state.outline : undefined;
    const batch = plans.filter((p) => !p.brief);
    const first = batch[0];
    const target = outline?.coordinator ?? first?.id;
    if (!plans.length && !outline) return null;
    return (
      <section
        aria-label={gt`Proposed project plan`}
        className="mb-2 rounded-xl border bg-background text-sm shadow-sm"
      >
        <details key={outline?.version ?? "legacy"}>
          <summary className="cursor-pointer px-4 py-2 font-medium">
            {outline?.title ?? gt`Review project plan`} · {outline?.sections.length ?? plans.length}
          </summary>
          <ol className="max-h-[35dvh] divide-y overflow-y-auto overscroll-contain px-4 pb-2">
            {outline
              ? outline.sections.map((part, i) => (
                  <li className="py-2" key={part.title}>
                    <strong>
                      {i + 1}. {part.title}
                    </strong>
                    <p className="whitespace-pre-wrap text-sm leading-relaxed wrap-anywhere">
                      {part.objective}
                    </p>
                    {!!part.softAfter?.length && (
                      <p className="text-xs text-muted-foreground">
                        <T>Can run alongside</T> ·{" "}
                        {part.softAfter.map((n) => outline.sections[n - 1]?.title).join(", ")}
                      </p>
                    )}
                    {!!part.milestoneAfter?.length && (
                      <p className="text-xs text-muted-foreground">
                        <T>After first accepted milestone</T> ·{" "}
                        {part.milestoneAfter.map((n) => outline.sections[n - 1]?.title).join(", ")}
                      </p>
                    )}
                    {!!part.after?.length && (
                      <p className="text-xs text-muted-foreground">
                        <T>After</T> ·{" "}
                        {part.after.map((n) => outline.sections[n - 1]?.title).join(", ")}
                      </p>
                    )}
                    {!!part.dependsOn?.length && (
                      <p className="text-xs text-muted-foreground">
                        <T>Prerequisites</T> ·{" "}
                        {part.dependsOn.map((id) => titles.get(id)?.title ?? id).join(", ")}
                      </p>
                    )}
                  </li>
                ))
              : plans.map((plan) => (
                  <PlanItem
                    importance={importance}
                    key={plan.id}
                    plan={plan}
                    state={state}
                    titles={titles}
                    label={label}
                    busy={busy}
                    error={undefined}
                    submit={(operation) => void submit(plan.id, operation)}
                    open={open}
                  />
                ))}
          </ol>
        </details>
        {failure && <PaneError>{failure.message}</PaneError>}
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 pb-3">
          <span className="text-xs text-muted-foreground">
            <T>Ask for changes in chat before approving.</T>
          </span>
          {outline && (
            <Button
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() =>
                void submit(outline.coordinator, {
                  type: "discardOutline",
                  version: outline.version,
                })
              }
            >
              <T>Discard draft</T>
            </Button>
          )}
          {target && !state.agentSettings?.individualApprovals && !state.capacity?.manual && (
            <Button
              size="sm"
              disabled={busy}
              onClick={() =>
                void submit(
                  target,
                  outline
                    ? { type: "approveOutline", version: outline.version }
                    : { type: "approveSet", ids: batch.map((p) => p.id) },
                )
              }
            >
              <T>Approve project plan</T>
            </Button>
          )}
        </div>
      </section>
    );
  }
  return (
    <PaneStack className="gap-3">
      {unverified && (
        <Alert variant="warning" size="compact">
          <TriangleAlertIcon />
          <AlertDescription>
            <T>
              Check the original assignment receipt before retrying. Release only unused or rejected
              slots. Do not send a second request.
            </T>
          </AlertDescription>
        </Alert>
      )}
      {failure && <PaneError>{failure.message}</PaneError>}
      {plans.length ? (
        <ul aria-label={gt`Plans`} className="divide-y divide-border/60">
          {plans.map((plan) => (
            <PlanItem
              importance={importance}
              key={plan.id}
              plan={plan}
              state={state}
              titles={titles}
              label={label}
              busy={busy}
              error={failure?.id === plan.id ? failure.message : undefined}
              submit={(operation) => void submit(plan.id, operation)}
              open={open}
            />
          ))}
        </ul>
      ) : (
        <PaneEmpty
          title={gt`No approved plans yet`}
          description={gt`Review the plan in orchestrator chat. Approved sections appear here.`}
        />
      )}
    </PaneStack>
  );
}
