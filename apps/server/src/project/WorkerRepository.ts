import Path from "node:path";
import { OrchestratorMcpFailure, ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Semaphore from "effect/Semaphore";
import * as ServerConfig from "../config.ts";
import * as Project from "./ProjectService.ts";
import * as Repositories from "../sourceControl/SourceControlRepositoryService.ts";
import { newCommandId } from "../mcp/threadAccess.ts";

const preparation = Semaphore.makeUnsafe(1);
const denied = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
export const prepareId = "horizon-worker-prepare";

// The local host owns this file. A link cannot choose a destination, URL or credential.
export function allowedClone(raw: string, session: string, key: string) {
  if (!/^github\.com\/[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_][a-z0-9_.-]{0,99}$/i.test(key))
    return false;
  try {
    const entries: unknown = JSON.parse(raw);
    return (
      Array.isArray(entries) &&
      entries.some((row) => row?.sessionId === session && row.repository === key)
    );
  } catch {
    return false;
  }
}

export const workerProject = Effect.fn("project.workerProject")(function* (
  key: string,
  requested: ProjectId,
  session: string,
  canPrepare: boolean,
) {
  const projects = yield* Project.ProjectService;
  const find = Effect.gen(function* () {
    let cursor: number | null = 0;
    const ids: ProjectId[] = [];
    while (cursor !== null) {
      const page: {
        readonly projects: ReadonlyArray<import("@t3tools/contracts").Project>;
        readonly nextCursor: number | null;
      } = yield* projects
        .listPage({ cursor, limit: 100 })
        .pipe(Effect.mapError(() => denied("Cannot verify the destination repository.")));
      for (const project of page.projects) {
        const identity = project.repositoryIdentity;
        if ((identity?.origin?.canonicalKey ?? identity?.canonicalKey) === key)
          ids.push(project.id);
      }
      cursor = page.nextCursor;
    }
    return ids;
  });
  return yield* Effect.gen(function* () {
    const found = yield* find;
    if (requested !== prepareId) {
      if (!found.includes(requested))
        return yield* denied(
          "Remote repository changed. Verify the destination origin before retrying.",
        );
      return requested;
    }
    if (found.length === 1) return found[0]!;
    if (found.length > 1)
      return yield* denied(
        "Multiple destination checkouts match. Select a target project explicitly.",
      );
    const fs = yield* FileSystem.FileSystem;
    const config = yield* ServerConfig.ServerConfig;
    const grants = yield* fs
      .readFileString(Path.join(config.baseDir, "worker-repositories.json"))
      .pipe(Effect.orElseSucceed(() => ""));
    if (!canPrepare || !allowedClone(grants, session, key))
      return yield* denied(
        "Repository missing on this device. Ask its owner to authorize this repository for the linked session or add the same Git checkout there. No task started.",
      );
    const root = Path.join(config.baseDir, "projects");
    const io = () => denied("Unable to reserve a new worker directory on this device.");
    yield* fs.makeDirectory(root, { recursive: true }).pipe(Effect.mapError(io));
    const dest = yield* fs
      .makeTempDirectory({ directory: root, prefix: "worker-" })
      .pipe(Effect.mapError(io));
    const repos = yield* Repositories.SourceControlRepositoryService;
    const cloned = yield* repos
      .cloneRepository(
        { remoteUrl: "https://" + key + ".git", destinationPath: dest },
        { timeoutMs: null },
      )
      .pipe(
        Effect.mapError(() =>
          denied(
            "Clone failed on the target device. Check GitHub access there and retry after verification.",
          ),
        ),
      );
    if (Path.resolve(cloned.cwd) !== Path.resolve(dest))
      return yield* denied("Clone destination changed. Review the target device.");
    const commandId = yield* newCommandId();
    const created = yield* projects
      .create({
        commandId,
        projectId: ProjectId.make(commandId),
        title: key.split("/").at(-1) + " · Workers",
        workspaceRoot: dest,
      })
      .pipe(
        Effect.mapError(() =>
          denied(
            "The repository was cloned but registration failed. Review the worker folder on the target.",
          ),
        ),
      );
    if (!(yield* find).includes(created.id))
      return yield* denied(
        "The cloned repository does not match the requested origin. No worker was started.",
      );
    return created.id;
  }).pipe(preparation.withPermits(1));
});
