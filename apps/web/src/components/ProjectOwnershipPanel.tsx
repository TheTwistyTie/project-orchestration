import { ProjectReconciliation } from "./ProjectReconciliation";
import * as SecureRandom from "effect/crypto/SecureRandom";
import type {
  DashboardDirectory,
  ProjectOwnership,
  ProjectOwnershipChange,
  ProjectId,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState, useEffect, useEffectEvent, useRef } from "react";
import { useAtomValue } from "@effect/atom-react";
import { manifestPath, parseManifest, type ProjectManifest } from "../projectManifest";
import {
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  type EnvironmentId,
} from "@t3tools/contracts";
import { useEnvironmentScope } from "../state/session";
import { branchChanges, previewReconciliation } from "../projectReconciliation";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import type { WorkspaceOption } from "./DashboardMembers";
import { PaneDisclosure, PaneError, PaneFacts, PaneRow } from "./ProjectPane";
import { Button } from "./ui/button";

function LiveOwnership({
  option,
  receive,
}: {
  option: WorkspaceOption;
  receive: (value: ProjectOwnership | null | undefined) => void;
}) {
  const result = useAtomValue(
    serverEnvironment.ownershipLive({
      environmentId: option.member.environmentId,
      input: { projectId: option.member.id },
    }),
  );
  const notify = useEffectEvent(receive);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Forward authenticated subscription snapshots into the panel's multi-host comparison.
  useEffect(() => {
    if (result._tag === "Success") notify(result.value);
    else if (result._tag === "Failure") notify(undefined);
  }, [result]);
  return null;
}
export function ProjectOwnershipPanel({
  workspace,
  live,
  livePeers,
  independent,
  peers,
  options,
  directory,
  writable,
  online,
}: {
  workspace: WorkspaceOption;
  live: boolean;
  livePeers: ReadonlySet<EnvironmentId>;
  independent: boolean;
  peers: readonly WorkspaceOption[];
  options: readonly WorkspaceOption[];
  directory: DashboardDirectory | undefined;
  writable: boolean;
  online: boolean;
}) {
  const gt = useGT();
  const { environmentId, id: projectId } = workspace.member;
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const canWrite = useEnvironmentScope(environmentId, AuthFilesystemWriteScope);
  const readManifest = useAtomCommand(serverEnvironment.readManifest, { reportFailure: false });
  const createManifest = useAtomCommand(serverEnvironment.createManifest, { reportFailure: false });
  const [identities, setIdentities] = useState<Record<string, ProjectManifest | null | undefined>>(
    {},
  );
  const [checking, setChecking] = useState(false);
  const mine = identities[workspace.member.physicalProjectKey];
  const [peerStates, setPeerStates] = useState<Record<string, ProjectOwnership | null>>({});
  const serial = useRef(0);
  const read = useAtomCommand(serverEnvironment.projectOwnershipRead, {
    label: "Read project ownership",
    reportFailure: false,
  });
  const change = useAtomCommand(serverEnvironment.projectOwnershipChange, {
    label: "Change project ownership",
    reportFailure: false,
  });
  const [state, setState] = useState<ProjectOwnership | null>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [open, setOpen] = useState(false);
  const local = options.filter((o) => o.member.environmentId === environmentId);
  const label = (id: ProjectId) => local.find((o) => o.member.id === id)?.name ?? id;
  const entry = directory?.projects.find((p) => p.homeProjectId === (state?.home ?? projectId));
  const remote = entry?.members.some((m) => m.environmentId !== environmentId);
  const linked = entry?.members.filter((m) => m.environmentId !== environmentId) ?? [];
  const saved =
    entry?.members.filter((m) => m.environmentId === environmentId).map((m) => m.projectId) ?? [];
  const removed = state?.members.filter((id) => id !== state.home && !saved.includes(id)) ?? [];
  const added = saved.filter((id) => !state?.members.includes(id));
  const matches =
    state && (entry || state.members.length === 1) && !removed.length && !added.length;
  const targets = peers.filter((o) =>
    linked.some((m) => m.environmentId === o.member.environmentId && m.projectId === o.member.id),
  );
  async function checkIdentity(createFile = false) {
    if (checking || !online || !canRead) return;
    setChecking(true);
    try {
      if (createFile && canWrite && mine === null && writable) {
        const shared: ProjectManifest = {
          version: 1,
          projectId: SecureRandom.uuidV4Unsafe(),
          name: workspace.name,
          repositories: [],
        };
        const write = await createManifest({
          environmentId,
          input: {
            cwd: workspace.member.workspaceRoot,
            relativePath: manifestPath,
            contents: JSON.stringify(shared, null, 2) + "\n",
            createOnly: true,
          },
        });
        if (write._tag === "Failure") setError(true);
      }
      const results = await Promise.all(
        [workspace, ...targets].map(async (o) => {
          const result = await readManifest({
            environmentId: o.member.environmentId,
            input: { cwd: o.member.workspaceRoot, relativePath: manifestPath, allowMissing: true },
          });
          const value =
            result._tag === "Failure" || result.value.truncated
              ? undefined
              : result.value.exists === false
                ? null
                : (parseManifest(result.value.contents) ?? undefined);
          return [o.member.physicalProjectKey, value] as const;
        }),
      );
      setIdentities(Object.fromEntries(results));
    } finally {
      setChecking(false);
    }
  }
  const renderedPeers = new Set<string>();
  const verified = peers.flatMap((o) => {
    const info = peerStates[o.member.physicalProjectKey];
    return canRead &&
      mine &&
      mine.projectId === identities[o.member.physicalProjectKey]?.projectId &&
      info &&
      info.members.includes(o.member.id) &&
      info.registry === o.member.environmentId &&
      linked.some((m) => m.environmentId === info.registry && m.projectId === o.member.id)
      ? [branchChanges(info, o.member.id)]
      : [];
  });
  const preview = previewReconciliation([
    ...(state ? branchChanges(state, projectId) : []),
    ...verified.flat(),
  ]);
  async function refresh(
    action?: ProjectOwnershipChange["action"],
    destination: ProjectId | null = null,
  ) {
    if (busy || !online) return;
    serial.current++;
    setBusy(true);
    setError(false);
    try {
      if (action) {
        const changed = await change({
          environmentId,
          input: {
            action,
            registry: environmentId,
            projectId,
            destination,
            requestId: SecureRandom.uuidV4Unsafe(),
            revision: state?.revision ?? 0,
            logicalId: state?.logicalId ?? null,
            directoryRevision: directory?.revision ?? 0,
          },
        });
        if (changed._tag === "Failure") setError(true);
      }
      const result = await read({ environmentId, input: { projectId } });
      setState(result._tag === "Success" ? result.value : undefined);
      if (result._tag === "Failure") setError(true);
    } finally {
      setBusy(false);
    }
  }
  const poll = useEffectEvent(async () => {
    if (!online || busy || !open || document.hidden) return;
    const token = ++serial.current;
    const result = await read({ environmentId, input: { projectId } });
    if (token !== serial.current) return;
    if (result._tag === "Failure") {
      setState(undefined);
      setError(true);
      return;
    }
    setState(result.value);
    const connected = peers.filter((o) =>
      linked.some((m) => m.environmentId === o.member.environmentId && m.projectId === o.member.id),
    );
    const results = await Promise.all(
      connected.map(async (o) => {
        const reply = await read({
          environmentId: o.member.environmentId,
          input: { projectId: o.member.id },
        });
        return [
          o.member.physicalProjectKey,
          reply._tag === "Success" ? reply.value : null,
        ] as const;
      }),
    );
    if (token === serial.current)
      setPeerStates((old) =>
        Object.fromEntries(
          results.map(([id, value]) => {
            const existing = old[id];
            return [
              id,
              existing &&
              value &&
              existing.logicalId === value.logicalId &&
              existing.revision > value.revision
                ? existing
                : value,
            ];
          }),
        ),
      );
  });
  const connectedKey = JSON.stringify(targets.map((o) => o.member.physicalProjectKey));
  const recheck = useEffectEvent((targetKey: string) => {
    if (targetKey !== connectedKey) return;
    if (live && canRead && !document.hidden && !checking) void checkIdentity();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Revalidate repository files when an authenticated peer connects or reconnects.
  useEffect(() => {
    if (!open || !online || !live || !canRead) return;
    // A connection can publish several successive workspace snapshots during the initial handshake.
    const timer = window.setTimeout(() => recheck(connectedKey), 200);
    return () => window.clearTimeout(timer);
  }, [connectedKey, open, online, canRead, live]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the refresh timer alive only while the online device panel is open.
  useEffect(() => {
    if (!open || !online) return;
    const timer = window.setInterval(
      () => {
        void poll();
        recheck(connectedKey);
      },
      live ? 60000 : 5000,
    );
    return () => {
      window.clearInterval(timer);
      serial.current++;
    };
  }, [open, online, live, connectedKey]);
  return (
    <PaneRow
      title={gt`Devices and ownership`}
      description={gt`See which workspace owns the orchestrator, transfer it, or compare linked devices.`}
      control={
        <Button
          size="sm"
          variant="outline"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open);
            if (!open) {
              setPeerStates({});
              setIdentities({});
              void refresh();
            }
          }}
        >
          {open ? gt`Hide devices` : gt`Manage devices`}
        </Button>
      }
    >
      {open && (
        <section
          aria-label={gt`Devices and ownership`}
          className="mt-3 grid gap-3 rounded-lg border bg-card p-3 text-xs leading-normal"
        >
          {online && live && (
            <LiveOwnership
              option={workspace}
              receive={(v) => {
                serial.current++;
                setState(v);
              }}
            />
          )}
          {online &&
            targets
              .filter((o) => livePeers.has(o.member.environmentId))
              .map((o) => (
                <LiveOwnership
                  key={o.member.physicalProjectKey}
                  option={o}
                  receive={(v) =>
                    setPeerStates((old) => {
                      const id = o.member.physicalProjectKey;
                      const previous = old[id];
                      return previous &&
                        v &&
                        previous.logicalId === v.logicalId &&
                        previous.revision > v.revision
                        ? old
                        : { ...old, [id]: v ?? null };
                    })
                  }
                />
              ))}
          <div className="flex min-h-6 items-center justify-between gap-3">
            <h5 className="min-w-0 truncate text-sm font-medium">{workspace.host}</h5>
            {online && (
              <Button
                size="xs"
                variant="ghost-muted"
                disabled={busy}
                onClick={() => void refresh()}
              >
                {busy ? gt`Checking ownership…` : gt`Refresh ownership`}
              </Button>
            )}
          </div>
          {!online ? (
            <p className="text-muted-foreground">
              {state
                ? gt`Offline. Last confirmed owner: ${{ owner: label(state.owner) }}, revision ${{ revision: state.revision }}.`
                : gt`Offline. Reconnect this device to check ownership.`}
            </p>
          ) : busy ? null : (
            <>
              {state ? (
                <>
                  <div>
                    <p>
                      <span className="text-muted-foreground">
                        <T>Owner</T>
                      </span>{" "}
                      <strong className="font-medium">{label(state.owner)}</strong>
                    </p>
                    <PaneDisclosure label={gt`Details`}>
                      <PaneFacts
                        facts={[
                          [gt`Registration`, state.logicalId],
                          [gt`Revision`, String(state.revision)],
                          [gt`Shared identity`, mine && canRead ? mine.projectId : null],
                        ]}
                      />
                    </PaneDisclosure>
                  </div>
                  {!matches && (
                    <div className="grid justify-items-start gap-2 rounded-md bg-warning-surface p-2.5">
                      <div>
                        <p className="font-medium text-warning-foreground">
                          <T>Local membership differs.</T>
                        </p>
                        {added.length > 0 && (
                          <p>{gt`To add: ${{ names: added.map(label).join(", ") }}`}</p>
                        )}
                        {removed.length > 0 && (
                          <p>{gt`To remove: ${{ names: removed.map(label).join(", ") }}`}</p>
                        )}
                        <p className="text-muted-foreground">
                          <T>Existing threads stay on their hosts.</T>
                        </p>
                      </div>
                      {independent &&
                        entry &&
                        writable &&
                        !state.pending &&
                        state.owner === projectId &&
                        (removed.includes(state.owner) ? (
                          <p>
                            <T>Transfer ownership before removing the owner.</T>
                          </p>
                        ) : (
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() => void refresh("membership")}
                          >
                            <T>Apply membership</T>
                          </Button>
                        ))}
                    </div>
                  )}
                  {state.pending && (
                    <p className="font-medium">
                      {gt`Pending transfer to ${{ name: label(state.pending) }}`}
                    </p>
                  )}
                  <div className="flex flex-wrap gap-1.5 empty:hidden">
                    {independent &&
                      writable &&
                      !state.coordinator &&
                      state.members.length === 1 &&
                      !state.reservations?.length &&
                      !state.pending && (
                        <Button size="xs" variant="outline" onClick={() => void refresh("release")}>
                          <T>Release unused registration</T>
                        </Button>
                      )}
                    {state.pending ? (
                      <>
                        {writable && matches && state.pending === projectId && (
                          <Button size="xs" onClick={() => void refresh("confirm")}>
                            <T>Accept ownership</T>
                          </Button>
                        )}
                        {writable && state.owner === projectId && (
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() => void refresh("cancel")}
                          >
                            <T>Cancel transfer</T>
                          </Button>
                        )}
                      </>
                    ) : (
                      writable &&
                      matches &&
                      !state.coordinator &&
                      state.owner === projectId &&
                      state.members
                        .filter((id) => id !== projectId)
                        .map((id) => (
                          <Button
                            key={id}
                            size="xs-multiline"
                            variant="outline"
                            onClick={() => void refresh("prepare", id)}
                          >{gt`Request transfer to ${label(id)}`}</Button>
                        ))
                    )}
                  </div>
                </>
              ) : (
                state === null &&
                (!entry ? (
                  <p className="text-muted-foreground">
                    <T>
                      Not registered. Set a project home above to group workspaces, or start an
                      independent orchestrator on this device.
                    </T>
                  </p>
                ) : remote ? (
                  <p className="text-muted-foreground">
                    <T>
                      Remote workspaces keep their own ownership. Start an independent orchestrator
                      for separate work on this device.
                    </T>
                  </p>
                ) : (
                  <div className="grid justify-items-start gap-2">
                    <p className="text-muted-foreground">
                      <T>Register the saved local workspaces. No agent will start.</T>
                    </p>
                    {writable && (
                      <Button size="xs" variant="outline" onClick={() => void refresh("register")}>
                        <T>Register project</T>
                      </Button>
                    )}
                  </div>
                ))
              )}
              {independent && state !== undefined && (
                <>
                  {!!state?.reservations?.some((r) => r.workspace === projectId) && (
                    <PaneDisclosure label={gt`Reserved branches`}>
                      {state.reservations
                        .filter((r) => r.workspace === projectId)
                        .map(({ branch }) => (
                          <code className="block" key={branch}>
                            {branch}
                          </code>
                        ))}
                    </PaneDisclosure>
                  )}
                  {linked.length > 0 && (
                    <div className="border-t pt-3">
                      <p className="font-medium">
                        <T>Linked devices</T>
                      </p>
                      <p className="text-muted-foreground">
                        {gt`${{ verified: verified.length }} of ${{ total: linked.length }} verified, ${{ reserved: preview.changes.length }} reserved branches, ${{ conflicts: preview.conflicts.length }} conflicts`}
                      </p>
                    </div>
                  )}
                  {linked.map((m) => {
                    const peer = peers.find(
                      (o) =>
                        o.member.environmentId === m.environmentId && o.member.id === m.projectId,
                    );
                    const description =
                      peer ??
                      options.find(
                        (o) =>
                          o.member.environmentId === m.environmentId && o.member.id === m.projectId,
                      );
                    const candidate = peer && peerStates[peer.member.physicalProjectKey];
                    const info =
                      online &&
                      canRead &&
                      mine &&
                      peer &&
                      identities[peer.member.physicalProjectKey]?.projectId === mine.projectId &&
                      candidate?.registry === m.environmentId &&
                      candidate.members.includes(m.projectId)
                        ? candidate
                        : null;
                    const identity = info ? JSON.stringify([info.registry, info.logicalId]) : null;
                    const compare = identity && !renderedPeers.has(identity);
                    if (identity) renderedPeers.add(identity);
                    return (
                      <PaneDisclosure
                        key={JSON.stringify(m)}
                        label={
                          <>
                            <span className="text-foreground">
                              {description?.host ?? gt`Unavailable device`},{" "}
                              {description?.name ?? m.projectId.slice(0, 8)}
                            </span>{" "}
                            {info ? gt`Verified` : gt`Awaiting verified status`}
                          </>
                        }
                      >
                        {compare &&
                          info &&
                          state &&
                          mine &&
                          peer &&
                          state.registry === environmentId &&
                          state.members.includes(projectId) && (
                            <ProjectReconciliation
                              key={JSON.stringify([
                                mine.projectId,
                                state.registry,
                                state.logicalId,
                                state.revision,
                                info.registry,
                                info.logicalId,
                                info.revision,
                              ])}
                              local={state}
                              peer={info}
                              localName={workspace.host}
                              remoteName={peer.host}
                            />
                          )}
                        {info?.reservations
                          ?.filter((r) => r.workspace === m.projectId)
                          .map((r) => (
                            <code className="block" key={r.branch}>
                              {r.branch}
                            </code>
                          ))}
                      </PaneDisclosure>
                    );
                  })}
                </>
              )}
              {live && canRead && (
                <div className="grid gap-2 border-t pt-3">
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
                    <div className="min-w-0">
                      <p className="font-medium">
                        <T>Shared identity</T>
                      </p>
                      <p className="text-muted-foreground">
                        {mine
                          ? `${mine.name} (${mine.projectId.slice(0, 8)})`
                          : mine === null
                            ? gt`No shared manifest`
                            : workspace.member.physicalProjectKey in identities
                              ? gt`Manifest invalid or unavailable`
                              : gt`Lets linked devices confirm they hold the same project.`}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {mine === null && writable && canWrite && (
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={checking}
                          onClick={() => void checkIdentity(true)}
                        >
                          <T>Create .t3/project.json</T>
                        </Button>
                      )}
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={checking}
                        onClick={() => void checkIdentity()}
                      >
                        {checking ? gt`Checking…` : gt`Check project identity`}
                      </Button>
                    </div>
                  </div>
                  {mine && targets.length > 0 && (
                    <PaneFacts
                      facts={targets.map((o) => [
                        o.member.environmentLabel ?? o.host,
                        identities[o.member.physicalProjectKey]?.projectId === mine.projectId
                          ? gt`Matching identity`
                          : gt`Missing or different identity`,
                      ])}
                    />
                  )}
                </div>
              )}
              {error && (
                <PaneError>
                  <T>
                    Could not verify the request. Check ownership, saved workspaces and Git status.
                  </T>
                </PaneError>
              )}
            </>
          )}
        </section>
      )}
    </PaneRow>
  );
}
