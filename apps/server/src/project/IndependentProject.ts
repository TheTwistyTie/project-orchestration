import { localPilot } from "./LocalPilot.ts";
import { assertCheckoutIdle } from "../git/sharedCheckoutGuard.ts";
import { reviewIntegration } from "./ProjectIntegration.ts";
import {
  CommandId,
  ProjectOwnershipError,
  type ProjectIndependent,
  type OrchestrationV2ServerCommand,
} from "@t3tools/contracts";
import { eligibleCoordinatorProviders } from "@t3tools/shared/projectCoordinator";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import * as Projects from "./ProjectService.ts";
import * as Registry from "../provider/ProviderRegistry.ts";
import * as Environment from "../environment/ServerEnvironment.ts";
import * as Config from "../config.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import * as Git from "../vcs/GitVcsDriver.ts";
import type { makeProjectOwnership } from "./ProjectOwnership.ts";
const fail = (message: string) => new ProjectOwnershipError({ message });
const known = Schema.is(ProjectOwnershipError);
const commitPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
const revParse = (git: Git.GitVcsDriver["Service"], cwd: string, ref: string) =>
  git
    .execute({
      operation: "Project.checkout.verify",
      cwd,
      args: ["rev-parse", "--verify", "--end-of-options", ref],
    })
    .pipe(Effect.map((result) => result.stdout.trim()));
export const ensureCheckout = Effect.fn("Project.checkout")(function* (
  git: Git.GitVcsDriver["Service"],
  source: string,
  folder: string,
  branch: string,
  baseCommit: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!commitPattern.test(baseCommit) || !/^t3\/orchestration-[0-9a-f-]{36}$/u.test(branch))
    return yield* fail("Invalid checkout identity.");
  const target = path.join(folder, branch.slice(3));
  const root = yield* fs.realPath(source);
  const destination = yield* fs.realPath(folder);
  if (destination === root || destination.startsWith(root + path.sep))
    return yield* fail("Worktrees must live outside the source checkout.");
  if (!(yield* fs.exists(target))) {
    // A previous process can leave the branch before worktree registration.
    const orphan = yield* git.execute({
      operation: "Project.checkout.branch",
      cwd: source,
      args: ["show-ref", "--verify", "--hash", "refs/heads/" + branch],
      allowNonZeroExit: true,
    });
    const attach = orphan.exitCode === 0;
    if (attach && orphan.stdout.trim() !== baseCommit)
      return yield* fail("The reserved branch moved. Inspect it before starting another checkout.");
    yield* git.createWorktree(
      {
        cwd: source,
        ...(attach ? { refName: branch } : { refName: baseCommit, newRefName: branch }),
        path: target,
      },
      { fastCheckout: false, submodules: "none" },
    );
  }
  const actual = yield* fs.realPath(target);
  const intended = path.join(destination, path.basename(target));
  if (
    actual !== intended ||
    actual === root ||
    actual.startsWith(root + path.sep) ||
    root.startsWith(actual + path.sep)
  )
    return yield* fail("The checkout is not isolated.");
  const common = (cwd: string) =>
    git
      .execute({
        operation: "Project.checkout.common",
        cwd,
        args: ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      })
      .pipe(Effect.flatMap((r) => fs.realPath(r.stdout.trim())));
  if (
    (yield* common(source)) !== (yield* common(actual)) ||
    (yield* git.readCurrentBranch(actual)) !== branch ||
    (yield* revParse(git, actual, "HEAD^{commit}")) !== baseCommit
  )
    return yield* fail("Checkout identity or base commit changed.");
  const status = yield* git.execute({
    operation: "Project.checkout.clean",
    cwd: actual,
    args: ["status", "--porcelain", "--untracked-files=all"],
  });
  if (status.stdoutTruncated || status.stdout.trim())
    return yield* fail("This checkout already contains changes. Inspect it before continuing.");
  return actual;
});
export const makeIndependent = Effect.gen(function* () {
  const idleServices =
    yield* Effect.context<Effect.Services<ReturnType<typeof assertCheckoutIdle>>>();
  const git = yield* Git.GitVcsDriver;
  const projections = yield* ProjectionStoreV2;
  const projects = yield* Projects.ProjectService;
  const providers = yield* Registry.ProviderRegistry;
  const registry = yield* (yield* Environment.ServerEnvironment).getEnvironmentId;
  const config = yield* Config.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return <D>(
    ownership: ReturnType<typeof makeProjectOwnership>,
    input: ProjectIndependent,
    identity: { actor: string; device: string },
    dispatch: (
      command: Extract<OrchestrationV2ServerCommand, { type: "thread.create" }>,
    ) => Effect.Effect<unknown, D>,
  ) =>
    Effect.gen(function* () {
      if (localPilot(config.baseDir))
        return yield* fail("Independent work and integration are disabled in the local pilot.");
      const { projectId, start } = input;
      if (input.registry !== registry) return yield* fail("Wrong execution device.");
      const project = yield* projects.getById(projectId);
      if (Option.isNone(project) || project.value.archivedAt)
        return yield* fail("Project unavailable.");
      const source = yield* fs.realPath(project.value.workspaceRoot);
      if (input.integration) {
        const { threadId, approve } = input.integration;
        const revision = input.revision;
        let sequence: number | undefined;
        const record = approve
          ? ownership
              .integrationAudit(
                projectId,
                input.logicalId ?? "",
                revision,
                identity,
                input.requestId,
                threadId,
                approve,
              )
              .pipe(
                Effect.tap((n) =>
                  Effect.sync(() => {
                    sequence = n;
                  }),
                ),
              )
          : Effect.void;
        const validate = Effect.gen(function* () {
          const current = yield* projects.getById(projectId);
          if (
            Option.isNone(current) ||
            current.value.archivedAt ||
            (yield* fs.realPath(current.value.workspaceRoot)) !== source
          )
            return yield* fail("Project changed.");
          const state = yield* ownership.read(projectId);

          const slot = state?.reservations?.find(
            (r) => r.threadId === threadId && r.workspace === projectId,
          );
          if (
            start ||
            !state ||
            state.registry !== registry ||
            state.pending ||
            state.logicalId !== input.logicalId ||
            state.revision !== revision ||
            !slot?.start ||
            slot.start.source !== source ||
            threadId !== "independent:" + slot.branch
          )
            return yield* fail("Reopen the reserved worktree on its original device.");
          const t = (yield* projections.getThreadRecords(threadId, [])).thread;
          const intended = path.join(
            yield* fs.realPath(path.join(config.worktreesDir, "independent")),
            slot.branch.slice(3),
          );
          if (
            t.projectId !== projectId ||
            t.deletedAt ||
            t.archivedAt ||
            t.worktreePath !== intended ||
            t.branch !== slot.branch ||
            t.pendingRestriction ||
            (t.handoff && t.handoff.state !== "failed")
          )
            return yield* fail("The independent thread changed. Review its checkout first.");
          return { slot, intended, baseCommit: slot.start.baseCommit };
        });
        const { slot, intended, baseCommit } = yield* validate;
        const idle = (cwd: string) =>
          assertCheckoutIdle("Project integration", cwd).pipe(Effect.provide(idleServices));
        const integration = yield* reviewIntegration(
          git,
          source,
          intended,
          slot.branch,
          baseCommit,
          approve,
          (approve
            ? idle(source).pipe(
                Effect.andThen(idle(intended)),
                Effect.andThen(record),
                Effect.andThen(validate),
              )
            : validate
          ).pipe(
            Effect.flatMap((live) =>
              live.intended === intended &&
              live.baseCommit === baseCommit &&
              live.slot.branch === slot.branch
                ? Effect.void
                : Effect.fail(fail("Reservation changed.")),
            ),
            Effect.mapError(() => fail("Ownership or thread changed.")),
          ),
        ).pipe(
          Effect.tap((outcome) =>
            outcome.status === "merged" && sequence !== undefined
              ? ownership.integrationResult(sequence, "verified")
              : Effect.void,
          ),
          Effect.tapError(() =>
            sequence !== undefined
              ? ownership.integrationResult(sequence, "unconfirmed").pipe(Effect.ignore)
              : Effect.void,
          ),
          approve ? Effect.uninterruptible : Effect.interruptible,
        );
        if (
          !approve &&
          integration.status === "integrated" &&
          integration.head === integration.incoming
        ) {
          const pending = yield* ownership.integrationPending(
            input.logicalId ?? "",
            threadId,
            projectId,
            integration.target,
            integration.head,
          );
          for (const item of pending)
            yield* ownership.integrationResult(item.sequence, "observed").pipe(Effect.ignore);
        }
        return {
          source,
          baseCommit,
          threadId,
          checkout: intended,
          integration,
        };
      }
      if (!start) {
        const baseCommit = yield* revParse(git, source, "HEAD^{commit}");
        if (!commitPattern.test(baseCommit))
          return yield* fail("Select a Git repository with a commit.");
        return { baseCommit, source, threadId: null, checkout: null };
      }
      if (source !== start.source || !commitPattern.test(start.baseCommit))
        return yield* fail("Workspace changed. Review the destination again.");
      const state = yield* ownership.change({
        registry,
        projectId,
        logicalId: input.logicalId,
        revision: input.revision,
        action: "reserve",
        requestId: "checkout:" + input.requestId,
        directoryRevision: 0,
        destination: null,
        independent: start,
      });
      const reservation = state.reservations?.at(-1);
      if (!reservation?.threadId || reservation.workspace !== projectId || !reservation.start)
        return yield* fail("Reservation unavailable.");
      const { threadId, branch } = reservation;
      const verify = () =>
        ownership
          .read(projectId)
          .pipe(
            Effect.flatMap((live) =>
              live?.logicalId === state.logicalId &&
              !live.pending &&
              live.reservations?.some((r) => r.threadId === threadId && r.branch === branch)
                ? Effect.void
                : Effect.fail(fail("Registration changed.")),
            ),
          );
      yield* verify();
      const folder = path.join(config.worktreesDir, "independent");
      const existing = yield* projections
        .getThreadRecords(threadId, [])
        .pipe(Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.succeed(null) }));
      if (existing) {
        const t = existing.thread;
        if (
          t.projectId !== projectId ||
          t.deletedAt ||
          t.archivedAt ||
          t.branch !== branch ||
          !t.worktreePath ||
          t.worktreePath !== path.join(yield* fs.realPath(folder), branch.slice(3))
        )
          return yield* fail(
            "The existing thread has moved or is no longer active. Check its history.",
          );
        return { baseCommit: start.baseCommit, source, threadId, checkout: t.worktreePath };
      }
      const provider = eligibleCoordinatorProviders(yield* providers.getProviders).find(
        (p) => p.instanceId === start.instanceId && p.models.some((m) => m.slug === start.model),
      );
      if (!provider) return yield* fail("Select an available supervised provider.");
      yield* fs.makeDirectory(folder, { recursive: true });
      const checkout = yield* ensureCheckout(git, source, folder, branch, start.baseCommit);
      yield* verify();
      yield* dispatch({
        type: "thread.create",
        commandId: CommandId.make(threadId),
        threadId,
        projectId,
        title: "Independent orchestrator",
        titleRenamed: true,
        modelSelection: {
          instanceId: start.instanceId,
          model: start.model,
          ...(provider.driver === "claudeAgent"
            ? {
                options: [
                  { id: "effort", value: "medium" },
                  { id: "fastMode", value: false },
                  { id: "ultracode", value: false },
                ],
              }
            : {}),
        },
        runtimeMode: "approval-required",
        interactionMode: "default",
        branch,
        worktreePath: checkout,
        createdBy: "user",
        creationSource: "web",
      });
      return { baseCommit: start.baseCommit, source, checkout, threadId };
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError((error) =>
        known(error)
          ? error
          : fail(
              "Could not verify an isolated Git checkout. Check the device and retry the same request.",
            ),
      ),
    );
});
