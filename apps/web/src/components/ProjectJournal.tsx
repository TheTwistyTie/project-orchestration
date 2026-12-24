import * as Schema from "effect/Schema";
import {
  type ProjectOwnership,
  type ProjectExchanges,
  ProjectJournalRequest,
  type JournalRecord,
  ThreadId,
} from "@t3tools/contracts";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { T, part, plural, useGT } from "gt-react";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { SignalRow } from "./ProjectSignals";

const decodePending = Schema.decodeUnknownSync(
  Schema.fromJsonString(ProjectJournalRequest.fields.operation),
);
const encodePending = Schema.encodeSync(
  Schema.fromJsonString(ProjectJournalRequest.fields.operation),
);
type Operation = ProjectJournalRequest["operation"];
export function ProjectJournal({
  promote,
  questions,
  state,
  sources,
  name,
  open,
}: {
  state: ProjectOwnership;
  promote: ((id: ThreadId, q: string, answer: string) => void) | null;
  questions: boolean;
  sources: readonly { id: ThreadId; title: string; target: ThreadId | null }[];
  name: (id: ThreadId | null) => string;
  open: (id: ThreadId) => void;
}) {
  const gt = useGT();
  const run = useAtomCommand(serverEnvironment.projectJournal, { reportFailure: false });
  const [entries, setEntries] = useState<readonly JournalRecord[]>([]);
  const [error, fail] = useState("");
  const [pending, setPending] = useState(false);
  const key = "journal-pending-v1:" + JSON.stringify([state.registry, state.logicalId]);
  const [retry, retryWith] = useState<Operation | undefined>(() => {
    try {
      const raw = sessionStorage.getItem(key);
      return raw ? decodePending(raw) : undefined;
    } catch {
      return undefined;
    }
  });
  const [reason, reasonFor] = useState("");
  const labels = {
    ask: gt`Question for parent`,
    escalate: gt`Escalated`,
    answer: gt`Answer recorded manually`,
    dismiss: gt`Question dismissed`,
    handoff: gt`Owner recorded handoff`,
    activation: gt`Coordinator activated`,
    post: gt`Operator note`,
    acknowledge: gt`Receipt recorded manually`,
    complete: gt`Marked complete manually`,
    withdraw: gt`Note withdrawn`,
  };
  function clearPending(operation: Operation) {
    const raw = sessionStorage.getItem(key);
    if (raw === encodePending(operation)) sessionStorage.removeItem(key);
    retryWith(undefined);
  }
  const lock = useRef(false);
  const [text, write] = useState(retry?.type === "ask" || retry?.type === "post" ? retry.text : "");
  const [selected, select] = useState<ThreadId | undefined>(
    retry?.type === "ask" || retry?.type === "post" ? retry.threadId : undefined,
  );
  const source = sources.find((s) => s.id === selected);
  const [history, setHistory] = useState(false);
  const [inbox, setInbox] = useState<boolean | null>(null);
  const [responseTo, respond] = useState<{ sequence: number; text: string }>();
  const [more, paginate] = useState(false);
  async function submit(operation: Operation, preferHuman = false): Promise<void> {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    fail("");
    try {
      if (operation.type !== "list" && operation.type !== "inbox") {
        const prior = sessionStorage.getItem(key),
          raw = encodePending(operation);
        if (prior && prior !== raw)
          throw new Error(gt`Reopen Activity to review an outstanding request.`);
        sessionStorage.setItem(key, raw);
      }
      const response = await run({
        environmentId: state.registry,
        input: {
          logicalId: state.logicalId,
          projectId: state.owner,
          registry: state.registry,
          operation,
        },
      });
      if (response._tag === "Failure") throw squashAtomCommandFailure(response);
      const page = response.value;
      if (preferHuman && !page.length) {
        lock.current = false;
        return await submit({ type: "inbox", human: false });
      }
      if (operation.type === "list" || operation.type === "inbox") {
        setHistory(operation.type === "inbox" || !!operation.questions);
        setInbox(operation.type === "inbox" ? operation.human : null);
        paginate(page.length === 50);
        setEntries((old) => (operation.before ? [...old, ...page] : page));
      } else {
        setEntries((old) =>
          [
            ...page,
            ...old.filter((item) => !page.some((entry) => entry.sequence === item.sequence)),
          ].sort((a, b) => b.sequence - a.sequence),
        );
        if (operation.type === "post" || operation.type === "ask") write("");
        if (history !== !!page[0]?.path || inbox !== null) {
          setHistory(!!page[0]?.path);
          setEntries(page);
          paginate(false);
          setInbox(null);
        }
        respond(undefined);
        clearPending(operation);
        reasonFor("");
      }
    } catch (cause) {
      if (operation.type !== "list" && operation.type !== "inbox") retryWith(operation);
      fail(
        cause instanceof Error
          ? cause.message
          : gt`Unable to verify activity. Refresh before retrying.`,
      );
    } finally {
      lock.current = false;
      setPending(false);
    }
  }
  const loadInbox = useEffectEvent(() => void submit({ type: "inbox", human: true }, true));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opening this section is the request to read the human inbox from the host
  useEffect(() => {
    if (!questions) return;
    const timer = window.setTimeout(() => loadInbox(), 0);
    return () => window.clearTimeout(timer);
  }, [questions]);
  const seen = new Set<string>();
  return (
    <fieldset disabled={pending} className="grid min-w-0 gap-2 border-b pb-2">
      <button onClick={() => void submit({ type: "list" })}>
        <T>Load latest activity</T>
      </button>
      {questions && (
        <>
          <div className="topic-actions">
            <button onClick={() => void submit({ type: "list", questions: true })}>
              <T>Question history</T>
            </button>
            <button onClick={() => void submit({ type: "inbox", human: false })}>
              <T>Parent questions</T>
            </button>
            <button onClick={() => void submit({ type: "inbox", human: true })}>
              <T>For you</T>
            </button>
          </div>
          <p>
            <T>Recording an answer doesn’t grant approval or start work.</T>
          </p>
          {inbox !== null && (
            <strong>
              {!entries.length
                ? inbox
                  ? gt`No questions waiting for you.`
                  : gt`No parent questions waiting.`
                : inbox
                  ? gt`Questions for you`
                  : gt`Parent questions`}
            </strong>
          )}
        </>
      )}
      <details>
        <summary>
          <T>New supervisor note</T>
        </summary>
        <p>
          <T>
            Record a note in the project journal. This does not start a run. Acknowledgements here
            are manual.
          </T>
        </p>
        <select
          aria-label={gt`Source thread`}
          value={source?.id ?? ""}
          disabled={!!retry}
          onChange={(e) => select(e.target.value ? ThreadId.make(e.target.value) : undefined)}
        >
          <option value="">{gt`Choose source`}</option>
          {sources.map((s) => (
            <option key={s.id} value={s.id}>
              {s.title}
            </option>
          ))}
        </select>
        {source && (
          <p>
            <T>Supervisor</T> · {name(source.target)}
          </p>
        )}
        <textarea
          className="w-full rounded border p-2"
          aria-label={gt`Supervisor note`}
          disabled={!!retry}
          value={text}
          onChange={(e) => write(e.target.value)}
          maxLength={4000}
        />
        <button
          disabled={!!retry || !source?.target || !text.trim()}
          onClick={() => {
            if (source)
              void submit({
                type: "post",
                threadId: source.id,
                text: text.trim(),
                revision: state.revision,
                id: SecureRandom.uuidV4Unsafe(),
              });
          }}
        >
          <T>Record note</T>
        </button>
        {questions && (
          <button
            disabled={!source?.target || !text.trim() || !!retry}
            onClick={() =>
              source &&
              void submit({
                type: "ask",
                id: SecureRandom.uuidV4Unsafe(),
                threadId: source.id,
                revision: state.revision,
                text: text.trim(),
              })
            }
          >
            <T>Ask parent in journal</T>
          </button>
        )}
      </details>
      {error && <p role="alert">{error}</p>}
      {retry && (
        <div>
          <p>
            {retry.type} ·{" "}
            {"threadId" in retry
              ? name(retry.threadId)
              : "messageId" in retry
                ? retry.messageId
                : ""}
          </p>
          <p className="whitespace-pre-wrap break-words">
            {"text" in retry ? retry.text : "reason" in retry ? retry.reason : ""}
          </p>
          <button onClick={() => void submit(retry)}>
            <T>Retry same request</T>
          </button>
          <button
            onClick={() => {
              try {
                clearPending(retry);
                fail("");
              } catch {
                fail(gt`Unable to clear this request.`);
              }
            }}
          >
            <T>Dismiss retry</T>
          </button>
        </div>
      )}
      {entries.map((entry) => {
        const note =
          !!entry.path ||
          entry.kind === "post" ||
          entry.kind === "acknowledge" ||
          entry.kind === "complete" ||
          entry.kind === "withdraw";
        const chain = (entry.path ? "q/" : "n/") + entry.messageId;
        const latest = note && !seen.has(chain);
        if (note) seen.add(chain);
        return (
          <article key={entry.sequence} className="grid gap-1 border-t py-1">
            <span>
              {labels[entry.kind]} · {new Date(entry.at).toLocaleString()} · <T>Credential</T>{" "}
              {entry.actor}
            </span>
            <div>
              {entry.path ? gt`Question from` : ""} {entry.sender && name(entry.sender)}{" "}
              {entry.path ? gt` · Reviewed by` : "→"}{" "}
              {entry.recipient ? (
                <button onClick={() => open(entry.recipient!)}>{name(entry.recipient)}</button>
              ) : entry.path ? (
                gt`For you`
              ) : (
                gt`Unassigned`
              )}
            </div>
            {entry.text && <p className="whitespace-pre-wrap break-words">{entry.text}</p>}
            {entry.reason && <p>{entry.reason}</p>}
            {entry.kind === "answer" && (
              <p>
                <T>Question ID</T> · <code>{entry.messageId}</code>
                {promote &&
                  entry.sender &&
                  !state.decisionLog?.some((d) => d.question === entry.messageId) && (
                    <button
                      onClick={() =>
                        entry.sender && promote(entry.sender, entry.messageId, entry.reason ?? "")
                      }
                    >
                      <T>Record as decision</T>
                    </button>
                  )}
              </p>
            )}
            {entry.path && <p>{entry.path.map((id) => name(id)).join(" → ")}</p>}
            {questions && latest && (entry.kind === "ask" || entry.kind === "escalate") && (
              <>
                <textarea
                  aria-label={gt`Response or recommendation`}
                  maxLength={1200}
                  value={responseTo?.sequence === entry.sequence ? responseTo.text : ""}
                  onChange={(e) => respond({ sequence: entry.sequence, text: e.target.value })}
                />
                <div className="topic-actions">
                  {(["answer", "escalate", "sendToHuman", "dismiss"] as const).map((type) =>
                    (type === "sendToHuman" &&
                      (!entry.recipient || entry.recipient === state.coordinator?.threadId)) ||
                    (type === "escalate" && !entry.recipient) ? null : (
                      <button
                        key={type}
                        disabled={
                          !!retry ||
                          responseTo?.sequence !== entry.sequence ||
                          !responseTo.text.trim()
                        }
                        onClick={() =>
                          responseTo &&
                          void submit({
                            type,
                            id: SecureRandom.uuidV4Unsafe(),
                            expected: entry.sequence,
                            messageId: entry.messageId,
                            reason: responseTo.text.trim(),
                          })
                        }
                      >
                        {type === "answer"
                          ? gt`Record answer`
                          : type === "dismiss"
                            ? gt`Dismiss question`
                            : type === "sendToHuman"
                              ? gt`Send to human if parent unavailable`
                              : entry.recipient === state.coordinator?.threadId
                                ? gt`Escalate to human`
                                : gt`Escalate to next parent`}
                      </button>
                    ),
                  )}
                </div>
              </>
            )}
            {entry.handoff && (
              <span>
                {name(entry.handoff.previous)} → {name(entry.handoff.next)} ·{" "}
                <T>Execution origin</T> {name(entry.handoff.origin)}
              </span>
            )}
            {latest && (entry.kind === "post" || entry.kind === "acknowledge") && (
              <>
                <details>
                  <summary>
                    <T>Withdraw note</T>
                  </summary>
                  <input
                    aria-label={gt`Withdrawal reason`}
                    value={reason}
                    maxLength={300}
                    onChange={(e) => reasonFor(e.target.value)}
                  />
                  <button
                    disabled={!reason.trim() || !!retry}
                    onClick={() =>
                      void submit({
                        type: "withdraw",
                        id: SecureRandom.uuidV4Unsafe(),
                        messageId: entry.messageId,
                        expected: entry.sequence,
                        reason: reason.trim(),
                      })
                    }
                  >
                    <T>Confirm withdrawal</T>
                  </button>
                </details>
                <button
                  disabled={!!retry}
                  onClick={() =>
                    void submit({
                      type: entry.kind === "post" ? "acknowledge" : "complete",
                      id: SecureRandom.uuidV4Unsafe(),
                      messageId: entry.messageId,
                      expected: entry.sequence,
                    })
                  }
                >
                  {entry.kind === "post" ? gt`Acknowledge manually` : gt`Mark complete`}
                </button>
              </>
            )}
          </article>
        );
      })}
      {more && entries.length > 0 && (
        <button
          onClick={() =>
            void submit(
              inbox === null
                ? { type: "list", questions: history, before: entries.at(-1)!.sequence }
                : { type: "inbox", human: inbox, before: entries.at(-1)!.sequence },
            )
          }
        >
          <T>Earlier activity</T>
        </button>
      )}
    </fieldset>
  );
}

export function ExchangeHistory({
  state,
  name,
  open,
}: {
  state: ProjectOwnership;
  name: (id: ThreadId | null) => string;
  open: (id: ThreadId) => void;
}) {
  const run = useAtomCommand(serverEnvironment.projectExchanges, { reportFailure: false });
  const [events, display] = useState<ProjectExchanges>();
  const [busy, lock] = useState(false),
    [error, fail] = useState(false),
    [more, paginate] = useState(false);
  async function load(earlier: boolean) {
    const last = earlier ? events?.at(-1) : undefined;
    lock(true);
    fail(false);
    try {
      const response = await run({
        environmentId: state.registry,
        input: {
          projectId: state.owner,
          registry: state.registry,
          logicalId: state.logicalId,
          ...(last ? { before: { id: last.id, at: last.at } } : {}),
        },
      });
      if (response._tag === "Failure") {
        fail(true);
        return;
      }
      paginate(response.value.length === 50);
      display((previous) => (last ? [...(previous ?? []), ...response.value] : response.value));
    } finally {
      lock(false);
    }
  }
  return (
    <section className="grid gap-2 border-b pb-2">
      <button disabled={busy} onClick={() => void load(false)}>
        <T>Load agent exchanges</T>
      </button>
      {error && (
        <p role="alert">
          <T>Unable to verify exchanges. Refresh the project.</T>
        </p>
      )}
      {events && (
        <small>
          <T>
            Local app threads only. Deleted threads are omitted. A recorded turn does not confirm
            the agent read a message.
          </T>
        </small>
      )}
      {events?.length === 0 && (
        <p>
          <T>No local thread exchanges found.</T>
        </p>
      )}
      {events?.map((item) => (
        <article key={item.id} className="grid gap-1 border-t pt-1">
          <p>
            {new Date(item.at).toLocaleString()} · <T>Recorded by host</T>
          </p>
          <div>
            <button onClick={() => open(item.sender)}>{name(item.sender)}</button> →{" "}
            <button onClick={() => open(item.recipient)}>{name(item.recipient)}</button>
          </div>
          {item.status ? (
            <p>
              <T>Current run</T> · {item.status} · {item.attempts} <T>known starts</T> ·{" "}
              {item.providerTurnRecorded ? (
                <T>Provider turn recorded</T>
              ) : (
                <T>No provider turn recorded</T>
              )}
            </p>
          ) : (
            <p>
              <T>No separate run confirmed</T>
            </p>
          )}
        </article>
      ))}
      {more && (
        <button disabled={busy} onClick={() => void load(true)}>
          <T>Earlier exchanges</T>
        </button>
      )}
    </section>
  );
}

export function QuestionSignal({
  state,
  onReview,
}: {
  state: ProjectOwnership;
  onReview: () => void;
}) {
  const gt = useGT();
  const run = useAtomCommand(serverEnvironment.projectJournal, { reportFailure: false });
  const [count, setCount] = useState<number | null>(0);
  const refresh = useEffectEvent(async (signal: AbortSignal) => {
    const response = await run(
      {
        environmentId: state.registry,
        input: {
          registry: state.registry,
          projectId: state.owner,
          logicalId: state.logicalId,
          operation: { type: "inbox", human: true },
        },
      },
      { signal },
    );
    if (!signal.aborted) setCount(response._tag === "Success" ? response.value.length : null);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the visible dashboard polling timer and its outstanding read scoped to this workspace.
  useEffect(() => {
    const ctrl = new AbortController();
    let timer: number | undefined;
    async function check() {
      if (!document.hidden) await refresh(ctrl.signal);
      if (!ctrl.signal.aborted) timer = window.setTimeout(() => void check(), 60_000);
    }
    void check();
    return () => {
      ctrl.abort();
      window.clearTimeout(timer);
    };
  }, []);
  if (count === 0) return null;
  return (
    <SignalRow
      quiet={count === null}
      action={count === null ? gt`Open questions` : gt`Answer`}
      onAction={onReview}
    >
      {count === null
        ? gt`Could not check for questions.`
        : count === 50
          ? gt`50 or more questions for you`
          : gt`${plural({ count }, { one: part`${{ count }} question for you`, other: part`${{ count }} questions for you` })}`}
    </SignalRow>
  );
}
