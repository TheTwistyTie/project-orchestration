import {
  ProjectOwnershipError,
  type ProjectIndependent,
  type ProjectIndependentResult,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { withGitCheckoutLease } from "../workspace/workspaceLease.ts";
import type { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
type Preview = NonNullable<typeof ProjectIndependentResult.Type.integration>;
type Approval = NonNullable<ProjectIndependent["integration"]>["approve"];
const deny = (message: string) => new ProjectOwnershipError({ message });
const hash = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;

export const reviewIntegration = Effect.fn("project.reviewIntegration")(function* (
  git: GitVcsDriver["Service"],
  source: string,
  checkout: string,
  branch: string,
  base: string,
  approval: Approval,
  validate: Effect.Effect<void, ProjectOwnershipError>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!hash.test(base) || !/^t3\/orchestration-[0-9a-f-]{36}$/u.test(branch))
    return yield* deny("Invalid reservation.");
  const read = Effect.fn("project.gitEvidence")(function* (cwd: string, ...args: string[]) {
    const result = yield* git.execute({
      operation: "Project.integration",
      cwd,
      args,
      maxOutputBytes: 512 * 1024,
    });
    if (result.stdoutTruncated || result.stderrTruncated || result.stdout.includes("�"))
      return yield* deny("Review this large or non-UTF-8 change in Git.");
    return result.stdout;
  });
  const value = (cwd: string, ...args: string[]) =>
    read(cwd, ...args).pipe(Effect.map((s) => s.trim()));
  const common = (cwd: string) =>
    value(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir").pipe(
      Effect.flatMap((dir) => fs.realPath(dir)),
    );
  if (
    (yield* fs.realPath(checkout)) !== checkout ||
    (yield* fs.realPath(yield* value(source, "rev-parse", "--show-toplevel"))) !== source ||
    (yield* fs.realPath(yield* value(checkout, "rev-parse", "--show-toplevel"))) !== checkout ||
    (yield* common(source)) !== (yield* common(checkout)) ||
    (yield* git.readCurrentBranch(checkout)) !== branch
  )
    return yield* deny("Checkout no longer matches the reserved branch.");
  const target = yield* git.readCurrentBranch(source);
  if (!target || target === branch || target.startsWith("t3/orchestration-"))
    return yield* deny("Select the destination branch in the main checkout first.");
  const tip = (cwd: string) => value(cwd, "rev-parse", "--verify", "HEAD^{commit}");
  const head = yield* tip(source),
    incoming = yield* tip(checkout);
  if (!hash.test(head) || !hash.test(incoming)) return yield* deny("Missing Git history.");
  const ancestor = (a: string, b: string) =>
    git
      .execute({
        operation: "Project.ancestry",
        cwd: source,
        args: ["merge-base", "--is-ancestor", a, b],
        allowNonZeroExit: true,
      })
      .pipe(
        Effect.flatMap((r) =>
          r.exitCode === 0 || r.exitCode === 1
            ? Effect.succeed(r.exitCode === 0)
            : Effect.fail(deny("Cannot verify ancestry.")),
        ),
      );
  if (!(yield* ancestor(base, head)) || !(yield* ancestor(base, incoming)))
    return yield* deny("The reserved base is outside current history.");
  const fork = yield* value(source, "merge-base", head, incoming);
  if (!hash.test(fork)) return yield* deny("No common ancestor.");
  const files = (end: string) =>
    read(
      source,
      "diff",
      "--no-ext-diff",
      "--ignore-submodules=none",
      "--no-renames",
      "--name-only",
      "-z",
      fork,
      end,
      "--",
    ).pipe(Effect.map((s) => s.split("\0").filter(Boolean)));
  const changed = yield* files(incoming),
    local = yield* files(head);
  const existing = new Set(local.map((s) => s.toLowerCase()));
  const overlap = changed.filter((s) => existing.has(s.toLowerCase()));
  const dirty = (cwd: string) =>
    value(cwd, "status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none");
  const diff = yield* read(
    source,
    "diff",
    "--no-ext-diff",
    "--ignore-submodules=none",
    "--no-textconv",
    "--submodule=short",
    "--no-renames",
    "--no-color",
    fork,
    incoming,
    "--",
  );
  const status: Preview["status"] =
    (yield* dirty(source)) || (yield* dirty(checkout))
      ? "dirty"
      : fork === incoming
        ? "integrated"
        : overlap.length
          ? "overlap"
          : fork === head
            ? "fast-forward"
            : "diverged";
  // A merge-tree simulation has no checkout or index side effects. Treat missing support as unknown.
  let conflicts: string[] | undefined;
  if (!approval && (status === "diverged" || status === "overlap")) {
    const trial = yield* git.execute({
      operation: "Project.simulate",
      cwd: source,
      args: ["merge-tree", "--write-tree", "--name-only", "-z", head, incoming],
      maxOutputBytes: 512 * 1024,
      allowNonZeroExit: true,
    });
    const [tree, ...details] = trial.stdout.split("\0");
    if (!trial.stdoutTruncated && !trial.stdout.includes("�") && tree && hash.test(tree)) {
      if (trial.exitCode === 0) conflicts = [];
      else if (trial.exitCode === 1 && details[0] && details.indexOf("") > 0)
        conflicts = details.slice(0, details.indexOf(""));
    }
  }
  const preview = {
    target,
    head,
    incoming,
    branch,
    changed,
    overlap,
    diff,
    status,
    localChanges: local,
    ...(conflicts ? { conflicts } : {}),
  };
  if (!approval) return preview;
  if (
    status !== "fast-forward" ||
    approval.head !== head ||
    approval.incoming !== incoming ||
    approval.target !== target ||
    path.resolve(source) === path.resolve(checkout)
  )
    return yield* deny("The reviewed change is no longer a clean fast-forward.");
  return yield* withGitCheckoutLease(
    source,
    Effect.gen(function* () {
      if ((yield* dirty(source)) || (yield* dirty(checkout)))
        return yield* deny("Checkout changed.");
      yield* validate;
      if (
        (yield* git.readCurrentBranch(source)) !== target ||
        (yield* git.readCurrentBranch(checkout)) !== branch ||
        (yield* tip(source)) !== head ||
        (yield* tip(checkout)) !== incoming
      )
        return yield* deny("Branch moved. Refresh the preview.");
      yield* git
        .execute({
          operation: "Project.integrate",
          cwd: source,
          args: [
            "-c",
            "core.hooksPath=/dev/null",
            "merge",
            "--ff-only",
            "--no-autostash",
            "--no-overwrite-ignore",
            incoming,
          ],
          timeoutMs: 300_000,
        })
        .pipe(
          Effect.mapError(() =>
            deny("Merge outcome uncertain. Inspect the destination before retrying."),
          ),
        );
      if ((yield* git.readCurrentBranch(source)) !== target || (yield* tip(source)) !== incoming)
        return yield* deny("Check the destination before retrying.");
      return { ...preview, status: "merged" as const };
    }),
  );
});
