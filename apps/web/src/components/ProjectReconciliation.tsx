import * as SecureRandom from "effect/crypto/SecureRandom";
import type { ProjectSafetyResult } from "@t3tools/contracts";
import { useEnvironmentsWithScope } from "../state/session";
import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@t3tools/contracts";
import { useLocalStorage } from "../hooks/useLocalStorage";
import * as Schema from "effect/Schema";
import { activeDecisions } from "@t3tools/contracts";
const reviewSchema = Schema.Record(
  Schema.String,
  Schema.Struct({
    value: Schema.Literals(["compatible", "different", "defer"]),
    basis: Schema.String,
  }),
);
import { type ProjectOwnership, type JournalRecord } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { serverEnvironment } from "../state/server";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useAtomCommand } from "../state/use-atom-command";
import {
  assignmentReview,
  combineActivity,
  compareProjects,
  independentBriefs,
} from "../projectReconciliation";
import { Button } from "./ui/button";

export function ProjectReconciliation({
  local,
  peer,
  localName,
  remoteName,
}: {
  local: ProjectOwnership;
  peer: ProjectOwnership;
  localName: string;
  remoteName: string;
}) {
  const gt = useGT();
  const [reviews, setReview] = useLocalStorage(
    "reconciliation-v1:" +
      JSON.stringify([
        local.registry,
        local.logicalId,

        peer.registry,
        peer.logicalId,
      ]),
    {},
    reviewSchema,
  );
  const basis = JSON.stringify(
    activeDecisions(local.decisionLog)
      .map((d) => d.id)
      .sort(),
  );
  const [checked, acknowledge] = useState("");
  const scope = JSON.stringify([
    local.registry,
    local.logicalId,
    local.revision,
    peer.registry,
    peer.logicalId,
    peer.revision,
  ]);
  const comparison = compareProjects(local, peer);
  const localOnly = activeDecisions(local.decisionLog).filter(
    (a) =>
      !activeDecisions(peer.decisionLog).some(
        (b) => a.statement === b.statement && a.rationale === b.rationale,
      ),
  );
  const [confirmed, confirmLocal] = useState("");
  const unresolved =
    (localOnly.length > 0 && confirmed !== scope) ||
    comparison.decisions.some(({ decision, kind }) => {
      const label = reviews["d/" + decision.id];
      return label ? label.basis !== basis || label.value !== "compatible" : kind !== "duplicate";
    });
  const review = assignmentReview(local, peer);
  const suggestions = {
    reserved: gt`A worker is reserved. Check the destination before starting elsewhere.`,
    duplicate: gt`Possible duplicate. Choose one executor before starting.`,
    conflict: gt`Possible overlap. Compare both objectives and agree on scope.`,
    started: gt`Work may already have started. Check delivery and results before retrying.`,
    branch: gt`Same branch name. Compare both Git tips before merging.`,
    base: gt`Latest owner reservations have different bases. Verify ancestry and review the diffs.`,
  };
  const hosts = [{ environmentId: local.registry }, { environmentId: peer.registry }];
  const operate = useEnvironmentsWithScope(hosts, AuthOrchestrationOperateScope);
  const settings = useEnvironmentsWithScope(hosts, AuthSettingsWriteScope);
  const access = (id: ProjectOwnership["registry"]) => operate.has(id) && settings.has(id);
  const assign = useAtomCommand(serverEnvironment.projectPlan, { reportFailure: false });
  const safety = useAtomCommand(serverEnvironment.projectSafety, { reportFailure: false });
  const [compared, mark] = useState<{ scope: string; matched: boolean; at: string }>();
  const [pair, remember] = useState<readonly ProjectSafetyResult[]>();
  const [notice, notify] = useState("");
  async function destination(
    id: NonNullable<ProjectOwnership["plans"]>[number]["id"],
    type: "reserve" | "submit" | "releaseSlot",
  ) {
    if (loading || !access(peer.registry) || !access(local.registry)) return;
    wait(true);
    notify("");
    try {
      if (type !== "releaseSlot" && (unresolved || (review.items.length && checked !== scope)))
        throw new Error("Review overlap first");
      for (const host of [local, peer]) {
        const current = await read({
          environmentId: host.registry,
          input: { projectId: host.owner },
        });
        if (
          current._tag !== "Success" ||
          current.value?.registry !== host.registry ||
          current.value.logicalId !== host.logicalId ||
          current.value.owner !== host.owner ||
          current.value.revision !== host.revision ||
          current.value.pending
        ) {
          notify(gt`Device offline or changed. Refresh both projects. No assignment requested.`);
          return;
        }
      }
      const result = await assign({
        environmentId: peer.registry,
        input: {
          registry: peer.registry,
          projectId: peer.owner,
          logicalId: peer.logicalId,
          revision: peer.revision,
          operation: {
            type,
            id,
            ...(type === "submit" && peer.plans?.find((p) => p.id === id)?.dependsOn?.length
              ? { prerequisitesAccepted: true as const }
              : {}),
          },
        },
      });
      if (result._tag === "Failure") {
        const cause = squashAtomCommandFailure(result);
        notify(
          cause instanceof Error ? cause.message : gt`Refresh the destination before retrying.`,
        );
        return;
      }
      if (result.value.registry !== peer.registry || result.value.logicalId !== peer.logicalId)
        throw new Error("Refresh");
      const item = result.value.plans?.find((p) => p.id === id);
      if (type === "releaseSlot" && item && !item.assignment) {
        notify(gt`Reservation released`);
        return;
      }
      if (
        item?.assignment?.host !== peer.registry ||
        item.assignment.project !== peer.owner ||
        (type === "submit" && !item.submission)
      )
        throw new Error("Unconfirmed");
      notify(
        remoteName +
          " · " +
          (type === "reserve" ? gt`Worker reserved` : gt`Submitted`) +
          " · " +
          item.assignment.command,
      );
    } catch {
      notify(gt`Delivery unconfirmed. Refresh the destination before retrying.`);
    } finally {
      wait(false);
    }
  }
  async function check(save: boolean) {
    wait(true);
    notify("");
    const id = SecureRandom.uuidV4Unsafe();
    try {
      const hosts = [local, peer];
      async function exchange(write: boolean) {
        return Promise.all(
          hosts.map(async (owner, i) => {
            const other = hosts[1 - i]!;
            const result = await safety({
              environmentId: owner.registry,
              input: {
                registry: owner.registry,
                logicalId: owner.logicalId,
                projectId: owner.owner,
                revision: owner.revision,
                operation: write
                  ? { type: "checkpoint", here: pair![i]!.marker, there: pair![1 - i]!.marker, id }
                  : { type: "compare", peer: other.registry, project: other.logicalId },
              },
            });
            if (result._tag === "Failure") throw new Error("Unavailable");
            return result.value;
          }),
        );
      }
      if (save) await exchange(true);
      const records = await exchange(false);
      remember(records);
      const [a, b] = records;
      const peers = new Map(b?.checkpoints?.map((cp) => [cp.id, cp]));
      const shared = a?.checkpoints?.find((cp) => {
        const opposite = peers.get(cp.id);
        return (
          opposite &&
          JSON.stringify(cp.here) === JSON.stringify(opposite.there) &&
          JSON.stringify(cp.there) === JSON.stringify(opposite.here)
        );
      });
      fail(false);
      mark({
        at: new Date().toLocaleString(),
        scope,
        matched:
          !!shared &&
          (!save || shared.id === id) &&
          JSON.stringify(shared.here) === JSON.stringify(a?.marker) &&
          JSON.stringify(shared.there) === JSON.stringify(b?.marker),
      });
      notify(
        save && shared?.id !== id
          ? gt`Save unconfirmed. Recheck the last shared checkpoint.`
          : shared
            ? JSON.stringify(shared.here) === JSON.stringify(a?.marker) &&
              JSON.stringify(shared.there) === JSON.stringify(b?.marker)
              ? gt`Matching checkpoint`
              : gt`Changes since checkpoint`
            : gt`No matching checkpoint`,
      );
    } catch {
      mark(undefined);
      remember(undefined);
      notify(gt`Checkpoint unconfirmed. Recheck both hosts before saving again.`);
    } finally {
      wait(false);
    }
  }
  const run = useAtomCommand(serverEnvironment.projectJournal, { reportFailure: false });
  const read = useAtomCommand(serverEnvironment.projectOwnershipRead, { reportFailure: false });
  const [loading, wait] = useState(false);
  const [error, fail] = useState(false);
  const [result, show] = useState<ReturnType<typeof combineActivity>>();
  const [partial, warn] = useState(false);
  async function load() {
    wait(true);
    fail(false);
    show(undefined);
    try {
      const results = await Promise.allSettled(
        [local, peer].map(async (owner) => {
          if (!access(owner.registry)) throw new Error("Missing access");
          const ref = {
            registry: owner.registry,
            projectId: owner.owner,
            logicalId: owner.logicalId,
          };
          const rows: JournalRecord[] = [];
          let truncated = false;
          for (const questions of [false, true]) {
            const response = await run({
              environmentId: owner.registry,
              input: { ...ref, operation: { type: "list", questions } },
            });
            if (response._tag === "Failure") throw new Error("Unavailable");
            rows.push(...response.value);
            truncated ||= response.value.length === 50;
          }
          const latest = await read({
            environmentId: owner.registry,
            input: { projectId: owner.owner },
          });
          if (
            latest._tag === "Failure" ||
            latest.value?.logicalId !== owner.logicalId ||
            latest.value.registry !== owner.registry ||
            latest.value.revision !== owner.revision
          )
            throw new Error("Refresh");
          return { owner, rows, truncated };
        }),
      );
      const pages = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
      if (pages.length !== 2) fail(true);
      warn(pages.some((p) => p.truncated));
      show(combineActivity(pages));
    } catch {
      fail(true);
    } finally {
      wait(false);
    }
  }
  return (
    <section className="grid gap-2 py-2">
      <details className="rounded-md border p-2">
        <summary className="cursor-pointer">
          {localName} ↔ {remoteName} ·{" "}
          {loading
            ? gt`Checking devices…`
            : error
              ? gt`Device evidence unavailable`
              : result?.conflicts.length
                ? gt`Conflict detected`
                : unresolved || local.pending || peer.pending || review.items.length
                  ? gt`Reconciliation required`
                  : compared?.scope === scope && compared.matched
                    ? gt`Journal positions matched` + " · " + compared.at
                    : local.reservations?.length || peer.reservations?.length
                      ? gt`Reserved branch history`
                      : gt`Synchronization unverified`}
        </summary>
        <p>
          <T>Matching journal positions do not verify files or merge branches.</T>
        </p>
        {[local, peer].map((host, i) => (
          <div key={host.registry}>
            <strong>{i ? remoteName : localName}</strong> · <T>Revision</T> {host.revision}
            {host.reservations?.map((r) => (
              <p key={r.branch} className="break-all">
                {r.branch} · {r.start?.baseCommit.slice(0, 12)}
              </p>
            ))}
          </div>
        ))}
      </details>
      {access(local.registry) && access(peer.registry) && (
        <div>
          {localOnly.length > 0 && (
            <div>
              {localOnly.map((d) => (
                <p key={d.id}>
                  <T>Missing or different on peer</T> · {d.statement}
                </p>
              ))}
              <label>
                <input
                  type="checkbox"
                  checked={confirmed === scope}
                  onChange={(e) => confirmLocal(e.target.checked ? scope : "")}
                />
                <T>I reviewed the local decisions and confirmed the remote task is compatible.</T>
              </label>
            </div>
          )}
          {unresolved && (
            <p>
              <T>Compare and resolve outstanding decision labels before assigning work.</T>
            </p>
          )}
          {review.items.length > 0 && (
            <label>
              <input
                type="checkbox"
                checked={checked === scope}
                onChange={(e) => acknowledge(e.target.checked ? scope : "")}
              />
              <T>I compared both devices and reviewed potential overlap.</T>
            </label>
          )}
          {peer.registry !== local.registry &&
            !peer.pending &&
            peer.plans
              ?.filter((p) => p.status === "created" && p.approval)
              .map((p) => (
                <details key={p.id} className="rounded border p-2">
                  <summary>
                    {remoteName} · {p.title}
                  </summary>
                  <p>{p.objective}</p>
                  {p.dependsOn?.map((id) => (
                    <p key={id}>
                      <T>Prerequisite</T> · {peer.plans?.find((x) => x.id === id)?.title ?? id}
                    </p>
                  ))}
                  {p.assignment && (
                    <>
                      <code className="break-all">{p.assignment.command}</code>
                      <Button
                        size="xs-multiline"
                        variant="outline"
                        disabled={loading}
                        onClick={() => void destination(p.id, "releaseSlot")}
                      >
                        <T>Release unused or rejected slot</T>
                      </Button>
                    </>
                  )}
                  <p>
                    {p.modelSelection.model} · <T>Supervised</T> · {peer.registry}
                  </p>
                  <Button
                    size="xs-multiline"
                    variant="outline"
                    disabled={
                      loading ||
                      !!local.pending ||
                      unresolved ||
                      (!!review.items.length && checked !== scope)
                    }
                    onClick={() => void destination(p.id, p.assignment ? "submit" : "reserve")}
                  >
                    {p.assignment ? (
                      <T>Confirm prerequisites and start on destination</T>
                    ) : (
                      <T>Reserve destination worker</T>
                    )}
                  </Button>
                </details>
              ))}
          {peer.plans
            ?.filter((p) => p.submission && p.assignment)
            .map((p) => (
              <p key={p.id} className="break-all">
                {remoteName} · {p.title} · <T>Submitted</T> · {p.submission?.actor} ·{" "}
                {p.assignment?.command}
              </p>
            ))}
          <Button
            size="xs-multiline"
            variant="outline"
            disabled={loading}
            onClick={() => void check(false)}
          >
            <T>Check both checkpoints</T>
          </Button>
          {pair && (
            <>
              <p>
                <T>Activity and question positions</T> ·{" "}
                {pair.map((r) => r.marker.activity + "/" + r.marker.questions).join(" · ")}
              </p>
              <Button
                size="xs-multiline"
                variant="outline"
                disabled={loading}
                onClick={() => void check(true)}
              >
                <T>Save comparison positions on both devices</T>
              </Button>
              <p>
                <T>Saving positions does not approve changes or resolve conflicts.</T>
              </p>
            </>
          )}
          <p role="status">{notice}</p>
        </div>
      )}
      <p>
        {localName} · r{local.revision} / {remoteName} · r{peer.revision}
      </p>
      <p>
        <T>
          Comparisons do not authorize work. Reservations do not prove a Git merge. No messages,
          approvals or ownership changes are replayed.
        </T>
      </p>
      <details open={review.items.length > 0}>
        <summary>
          <T>Assignment and branch review</T> · {review.items.length + review.more}
        </summary>
        <p>
          <T>
            Compares retained plans and reservations only. Verify current work and Git history on
            both devices.
          </T>
        </p>
        {(!local.plans?.length || !peer.plans?.length) && (
          <p>
            <T>Plan data is unavailable on one or both devices.</T>
          </p>
        )}
        {review.items.map((r) => (
          <div className="border-t py-2 break-words" key={JSON.stringify(r)}>
            <strong>{suggestions[r.kind]}</strong>
            <p>
              {localName} · {r.left}
            </p>
            <p>
              {remoteName} · {r.right}
            </p>
          </div>
        ))}
        {review.more > 0 && (
          <p>
            {review.more} <T>additional matches omitted. Review both boards before continuing.</T>
          </p>
        )}
      </details>
      {independentBriefs(local, peer).map((item) => (
        <details key={item.id}>
          <summary>
            <T>Review independent handoff</T> · {item.title} · {localName} → {remoteName}
          </summary>
          <p>
            <T>
              Check the reserved branch and device before sharing. This preview sends nothing. The
              original plan remains available, so agree on one executor first.
            </T>
          </p>
          {item.targets.map((r) => (
            <details key={r.branch}>
              <summary>
                <T>Unverified reservation</T> · {r.branch}
              </summary>
              <textarea
                className="w-full"
                rows={8}
                readOnly
                aria-label={gt`Independent handoff` + " · " + item.title + " · " + r.branch}
                value={r.brief}
                onFocus={(e) => e.currentTarget.select()}
              />
            </details>
          ))}
        </details>
      ))}
      {comparison.ownership && (
        <p>
          <T>Independent registries. Keep both histories.</T>
        </p>
      )}
      {comparison.bothReady && (
        <p>
          <T>Both coordinators are active</T>
        </p>
      )}
      {[local, peer].map((state, i) => {
        const summary = state.knowledge?.at(-1);
        return (
          <p key={state.registry}>
            {i ? remoteName : localName} · {state.pending && gt`Transfer pending`}{" "}
            {summary?.generatedAt}{" "}
            {summary?.decisionHead !== state.decisionLog?.at(-1)?.id && gt`Decisions changed`}
          </p>
        );
      })}
      <p>
        {comparison.direction === "same"
          ? gt`Matching direction`
          : comparison.direction === "unknown"
            ? gt`Direction incomplete`
            : gt`Direction summaries differ`}
      </p>
      {comparison.left && (
        <p>
          {localName} · {comparison.left}
        </p>
      )}
      {comparison.right && (
        <p>
          {remoteName} · {comparison.right}
        </p>
      )}

      <details>
        <summary>
          <T>Current local decisions</T>
        </summary>
        {activeDecisions(local.decisionLog).map((d) => (
          <p key={d.id}>
            {d.statement} · {d.rationale}
          </p>
        ))}
      </details>
      <p>
        <T>
          Labels stay on this client. Replacement matches use statement text only. Record approved
          changes in the decision register.
        </T>
      </p>
      {comparison.decisions.map(({ decision: d, kind }) => (
        <article key={d.id}>
          <strong>
            {kind === "duplicate"
              ? gt`Already recorded`
              : kind === "local-old"
                ? gt`Replaced locally`
                : kind === "peer-old"
                  ? gt`Replaced on peer`
                  : kind === "replacement"
                    ? gt`Divergent replacements`
                    : kind === "rationale"
                      ? gt`Different rationale`
                      : gt`Review with local decisions`}
          </strong>
          <p>
            {d.statement} · {d.rationale}
          </p>
          {d.supersedes && (
            <p>
              <T>Replaces</T> · {peer.decisionLog?.find((x) => x.id === d.supersedes)?.statement}
            </p>
          )}
          {reviews["d/" + d.id] && reviews["d/" + d.id]?.basis !== basis && (
            <p>
              <T>Reviewed earlier. Recheck local decisions.</T>
              {activeDecisions(local.decisionLog).map((item) => (
                <span className="block" key={item.id}>
                  {item.statement} · {item.rationale}
                </span>
              ))}
            </p>
          )}
          <select
            aria-label={gt`Review decision: ${d.statement}`}
            value={
              reviews["d/" + d.id] && reviews["d/" + d.id]?.basis !== basis
                ? "defer"
                : (reviews["d/" + d.id]?.value ?? (kind === "duplicate" ? "compatible" : "defer"))
            }
            onChange={(e) => {
              const value = e.target.value;
              if (value === "compatible" || value === "different" || value === "defer")
                setReview((old) => ({ ...old, ["d/" + d.id]: { value, basis } }));
            }}
          >
            <option value="defer">{gt`Needs review`}</option>
            <option value="compatible">{gt`Compatible`}</option>
            <option value="different">{gt`Conflicting`}</option>
          </select>
          <p>
            {d.actor} · {new Date(d.at).toLocaleString()}
          </p>
        </article>
      ))}
      {(!access(peer.registry) || !access(local.registry)) && (
        <p>
          <T>Only hosts with settings and operation access can share their journals.</T>
        </p>
      )}
      <Button
        size="xs-multiline"
        variant="outline"
        disabled={loading || (!access(peer.registry) && !access(local.registry))}
        onClick={() => void load()}
      >
        <T>Compare recent journals</T>
      </Button>
      {error && (
        <p role="alert">
          <T>
            Partial view. Each journal needs read, operate and settings access on its host. Refresh
            after reconnecting.
          </T>
        </p>
      )}
      {result && (
        <>
          <p>
            <T>Snapshot by reported time. Device clocks can differ.</T>{" "}
            {partial && gt`Latest 50 per feed only.`}
          </p>
          {result.conflicts.length > 0 && (
            <p>
              <T>Inconsistent event copies. Review original journals.</T>
            </p>
          )}
          {result.events
            .filter(({ origin }) =>
              access(
                origin === JSON.stringify([local.registry, local.logicalId])
                  ? local.registry
                  : peer.registry,
              ),
            )
            .map(({ entry, origin }) => (
              <p key={JSON.stringify([origin, !!entry.path, entry.sequence])}>
                {origin === JSON.stringify([local.registry, local.logicalId])
                  ? localName
                  : remoteName}{" "}
                · {entry.kind} · {entry.actor} · {new Date(entry.at).toLocaleString()} ·{" "}
                {entry.text}{" "}
                {entry.handoff && (
                  <span>
                    {entry.handoff.previous} → {entry.handoff.next}
                  </span>
                )}{" "}
                {entry.reason}
              </p>
            ))}
        </>
      )}
    </section>
  );
}
