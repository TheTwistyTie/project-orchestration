import {
  activeDecisions,
  type ProjectDecision,
  type ProjectOwnership,
  type ThreadId,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { T, useGT } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useImperativeHandle, type Ref, useId, useState, useRef } from "react";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  PaneDisclosure,
  PaneEmpty,
  PaneError,
  PaneFacts,
  PaneGroup,
  PaneStack,
  useRecordedTime,
} from "./ProjectPane";
import { Button, InlineButton } from "./ui/button";
import { Input } from "./ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";
import { Textarea } from "./ui/textarea";

export type PromoteAnswer = (source: ThreadId, question: string, text: string) => void;
export function ProjectDecisions({
  promotion,
  state,
  writable,
  sources,
  name,
  open,
}: {
  promotion: Ref<PromoteAnswer>;
  state: ProjectOwnership;
  writable: boolean;
  sources: readonly { id: ThreadId; title: string }[];
  name: (id: ThreadId) => string;
  open: (id: ThreadId) => void;
}) {
  const gt = useGT();
  const recorded = useRecordedTime();
  const field = useId();
  const change = useAtomCommand(serverEnvironment.projectOwnershipChange, { reportFailure: false });
  const [composing, compose] = useState(false);
  const [query, search] = useState("");
  const [statement, write] = useState("");
  const [rationale, explain] = useState("");
  const [source, choose] = useState("");
  const [prior, replace] = useState("");
  const [question, link] = useState("");
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const drafting = !!(busy || statement || rationale || prior || question);
  useImperativeHandle(
    promotion,
    () => (id: ThreadId, q: string, answer: string) => {
      compose(true);
      if (drafting) {
        fail(gt`Save or cancel this draft before linking an answer.`);
        return;
      }
      choose(id);
      link(q);
      write(answer.slice(0, 320));
      fail(answer.length > 320 ? gt`Review the shortened answer before saving.` : "");
    },
    [drafting, gt],
  );
  const lock = useRef(false);
  const log = state.decisionLog ?? [];
  const current = activeDecisions(log);
  const thread = sources.find((t) => t.id === source);
  const ready =
    thread &&
    statement.trim() &&
    rationale.trim() &&
    (!prior || current.some((d) => d.id === prior));
  function clear() {
    write("");
    explain("");
    replace("");
    link("");
    fail("");
    compose(false);
  }
  function supersede(id: string) {
    replace(id);
    const old = current.find((d) => d.id === id);
    if (old) {
      choose(old.source);
      link(old.question ?? "");
    }
  }
  async function save() {
    if (!ready || !thread || lock.current || !writable) return;
    lock.current = true;
    wait(true);
    fail("");
    try {
      const result = await change({
        environmentId: state.registry,
        input: {
          action: "decision",
          registry: state.registry,
          projectId: state.owner,
          requestId: SecureRandom.uuidV4Unsafe(),
          logicalId: state.logicalId,
          directoryRevision: 0,
          revision: state.revision,
          destination: null,
          decision: {
            statement: statement.trim(),
            rationale: rationale.trim(),
            source: thread.id,
            supersedes: prior || null,
            question: question.trim() || null,
          },
        },
      });
      if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      clear();
    } catch (cause) {
      fail(cause instanceof Error ? cause.message : gt`Review the register before retrying.`);
    } finally {
      lock.current = false;
      wait(false);
    }
  }
  const needle = query.trim().toLowerCase();
  const matches = (d: ProjectDecision) =>
    [
      current.includes(d) ? gt`Current` : gt`Superseded`,
      d.id,
      d.statement,
      d.rationale,
      new Date(d.at).toLocaleString(),
      recorded(d.at),
      d.source,
      d.answerId,
      d.actor,
      d.device,
      name(d.source),
      d.question,
      d.at,
    ]
      .join(" ")
      .toLowerCase()
      .includes(needle);
  const found = log.toReversed().filter(matches);
  const active = found.filter((d) => current.includes(d));
  const superseded = found.filter((d) => !current.includes(d));
  const titles = sources.map((t) => t.title);
  // The id tells two threads apart only when their titles do not.
  const sourceLabel = (t: { id: ThreadId; title: string }) =>
    titles.indexOf(t.title) === titles.lastIndexOf(t.title)
      ? t.title
      : `${t.title} (${t.id.slice(-8)})`;
  const recordButton = writable && !composing && (
    <Button size="sm" variant="outline" onClick={() => compose(true)}>
      <PlusIcon />
      <T>Record decision</T>
    </Button>
  );
  function renderDecision(d: ProjectDecision) {
    const previous = log.find((x) => x.id === d.supersedes);
    return (
      <article key={d.id} className="grid gap-1 py-3 wrap-anywhere">
        <h4 className="text-sm leading-5 font-medium">{d.statement}</h4>
        <p className="max-w-prose text-xs leading-normal text-foreground/85">{d.rationale}</p>
        {previous && (
          <p className="text-xs leading-normal text-muted-foreground">
            <T>Replaces</T> <span className="line-through">{previous.statement}</span>
          </p>
        )}
        <p className="flex flex-wrap items-baseline gap-x-2 text-xs leading-normal text-muted-foreground">
          <InlineButton
            tone="muted"
            className="max-w-full wrap-anywhere [--inline-button-text-align:start] [--inline-button-white-space:normal]"
            aria-label={gt`Open source thread: ${{ title: name(d.source) }}`}
            disabled={!sources.some((t) => t.id === d.source)}
            onClick={() => open(d.source)}
          >
            {name(d.source)}
          </InlineButton>
          <time dateTime={d.at}>{recorded(d.at)}</time>
        </p>
        <div className="flex flex-wrap items-start justify-between gap-x-3">
          <PaneDisclosure label={gt`Details`}>
            <PaneFacts
              facts={[
                [gt`Credential`, d.actor],
                [gt`Session`, d.device],
                [gt`Source thread`, d.source],
                [gt`Question`, d.question],
                [gt`Decision`, d.id],
              ]}
            />
          </PaneDisclosure>
          {writable && current.includes(d) && (
            <Button
              size="xs"
              variant="ghost-muted"
              aria-label={gt`Replace decision: ${{ statement: d.statement }}`}
              onClick={() => {
                compose(true);
                if (drafting) fail(gt`Save or cancel this draft before replacing a decision.`);
                else supersede(d.id);
              }}
            >
              <T>Replace</T>
            </Button>
          )}
        </div>
      </article>
    );
  }
  return (
    <PaneStack className="gap-4">
      {log.length > 0 && (
        <div className="flex items-center gap-2">
          <Input
            type="search"
            size="compact"
            aria-label={gt`Search decisions`}
            placeholder={gt`Search decisions`}
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          {recordButton}
        </div>
      )}
      {writable && composing && (
        <form
          aria-label={gt`Record decision`}
          className="rounded-lg border bg-card p-3"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <fieldset disabled={busy} className="grid min-w-0 gap-3 text-xs">
            <div className="grid gap-1">
              <label htmlFor={`${field}-statement`} className="font-medium">
                <T>Decision</T>
              </label>
              <Textarea
                id={`${field}-statement`}
                size="sm"
                rows={2}
                autoFocus
                placeholder={gt`Use a separate worktree for each topic`}
                value={statement}
                maxLength={320}
                onChange={(e) => write(e.target.value)}
              />
            </div>
            <div className="grid gap-1">
              <label htmlFor={`${field}-rationale`} className="font-medium">
                <T>Rationale</T>
              </label>
              <Textarea
                id={`${field}-rationale`}
                size="sm"
                rows={2}
                placeholder={gt`Why this holds, and what it rules out`}
                value={rationale}
                maxLength={600}
                onChange={(e) => explain(e.target.value)}
              />
            </div>
            <div className="grid gap-3 @md:grid-cols-2">
              <div className="grid min-w-0 content-start gap-1">
                <span className="font-medium">
                  <T>Source thread</T>
                </span>
                <Select
                  value={source || null}
                  disabled={busy}
                  onValueChange={(value) => choose(value ?? "")}
                >
                  <SelectTrigger size="compact" aria-label={gt`Decision source`}>
                    <SelectValue>
                      {thread ? sourceLabel(thread) : gt`Choose where this was decided`}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup alignItemWithTrigger={false}>
                    {sources.map((t) => (
                      <SelectItem value={t.id} key={t.id}>
                        {sourceLabel(t)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
              {(current.length > 0 || prior) && (
                <div className="grid min-w-0 content-start gap-1">
                  <span className="font-medium">
                    <T>Replaces</T>
                  </span>
                  <Select
                    value={prior}
                    disabled={busy}
                    onValueChange={(value) => supersede(value ?? "")}
                  >
                    <SelectTrigger size="compact" aria-label={gt`Supersedes`}>
                      <SelectValue>
                        {prior
                          ? (current.find((d) => d.id === prior)?.statement ??
                            gt`No longer current`)
                          : gt`Nothing, this is new`}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup alignItemWithTrigger={false} className="max-w-96">
                      <SelectItem value="">{gt`Nothing, this is new`}</SelectItem>
                      {current.map((d) => (
                        <SelectItem key={d.id} value={d.id}>
                          {d.statement}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              )}
            </div>
            <div className="grid gap-1">
              <label htmlFor={`${field}-question`} className="font-medium">
                <T>Answered question ID (optional)</T>
              </label>
              <Input
                id={`${field}-question`}
                size="compact"
                value={question}
                maxLength={160}
                onChange={(e) => link(e.target.value)}
              />
            </div>
            {error && <PaneError>{error}</PaneError>}
            <div className="flex flex-wrap items-center gap-1.5">
              <Button type="submit" size="sm" disabled={!ready}>
                {busy ? gt`Saving…` : gt`Save decision`}
              </Button>
              <Button size="sm" variant="ghost-muted" onClick={clear}>
                <T>Cancel</T>
              </Button>
              {prior && !current.some((d) => d.id === prior) && (
                <Button size="sm" variant="ghost-warning" onClick={() => replace("")}>
                  <T>Clear replacement</T>
                </Button>
              )}
            </div>
            <p className="leading-normal text-pretty text-muted-foreground">
              <T>
                Current decisions inform project summaries. They never grant permissions. A project
                keeps up to 250, replaced ones included.
              </T>
            </p>
          </fieldset>
        </form>
      )}
      {!log.length && !composing && (
        <PaneEmpty
          title={gt`No decisions yet`}
          description={gt`Record a choice the project should stick to, and why. Project summaries take current decisions into account.`}
        >
          {recordButton}
        </PaneEmpty>
      )}
      {log.length > 0 && !found.length && (
        <div className="flex flex-wrap items-center gap-2 py-2 text-xs text-muted-foreground">
          <p>{gt`No decisions match “${{ query: query.trim() }}”.`}</p>
          <Button size="xs" variant="ghost-muted" onClick={() => search("")}>
            <T>Clear search</T>
          </Button>
        </div>
      )}
      {active.length > 0 && (
        <PaneGroup label={gt`Current`} detail={active.length}>
          {active.map(renderDecision)}
        </PaneGroup>
      )}
      {superseded.length > 0 &&
        (needle ? (
          <PaneGroup label={gt`Replaced`} detail={superseded.length}>
            {superseded.map(renderDecision)}
          </PaneGroup>
        ) : (
          <PaneDisclosure label={gt`Replaced (${{ count: superseded.length }})`}>
            <div className="divide-y divide-border/60">{superseded.map(renderDecision)}</div>
          </PaneDisclosure>
        ))}
    </PaneStack>
  );
}
