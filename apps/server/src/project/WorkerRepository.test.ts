import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { EnvironmentId } from "@t3tools/contracts";
import { it, expect } from "vite-plus/test";
import { allowedClone } from "./WorkerRepository.ts";
import { rankWorkers } from "./WorkerPlacement.ts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProjectId, type Project } from "@t3tools/contracts";
import { ServerConfig, layerTest } from "../config.ts";
import { ProjectService } from "./ProjectService.ts";
import { SourceControlRepositoryService } from "../sourceControl/SourceControlRepositoryService.ts";
import { prepareId, workerProject } from "./WorkerRepository.ts";
import Path from "node:path";

it("limits repository preparation to an exact session and safe GitHub repository", () => {
  const grant = (repository: string) => JSON.stringify([{ sessionId: "one", repository }]);
  const repo = "github.com/example/landscape";
  expect(allowedClone(grant(repo), "one", repo)).toBe(true);
  expect(allowedClone(grant(repo), "two", repo)).toBe(false);
  expect(allowedClone(grant(repo), "one", repo + "2")).toBe(false);
  expect(allowedClone("invalid", "one", repo)).toBe(false);
  for (const key of [
    repo + "/..",
    repo + "?ref=main",
    "github.com/owner/..",
    "github.com.evil/org/name",
    "file:///tmp/example",
    repo + "@example.org",
  ])
    expect(allowedClone(grant(key), "one", key)).toBe(false);
});
it("filters hosts by platform, capability and pressure and ranks available capacity", () => {
  const host = (id: string, cpu: number) => ({
    environmentId: EnvironmentId.make(id),
    cpu,
    memory: 10,
    providers: ["sample"],
    platform: "darwin",
    pressure: [] as string[],
  });
  const a = host("a", 45),
    b = host("b", 20),
    c = { ...host("c", 10), pressure: ["elevated"] };
  expect(
    rankWorkers(
      [
        c,
        a,
        b,
        { ...a, providers: [] },
        { ...b, pressure: ["severe"] },
        { ...a, platform: "win32" },
      ],
      "darwin",
    ),
  ).toEqual([b, a, c]);
});
it("prepares one authorized checkout across simultaneous launches and reuses its identity", async () => {
  const key = "github.com/example/landscape";
  const projects: Project[] = [];
  let clones = 0;
  const lookup = workerProject(key, ProjectId.make(prepareId), "member", true);
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const config = yield* ServerConfig;
        const file = Path.join(config.baseDir, "worker-repositories.json");
        yield* fs.writeFileString(file, JSON.stringify([{ sessionId: "member", repository: key }]));
        expect(
          yield* Effect.isFailure(workerProject(key, ProjectId.make(prepareId), "other", true)),
        ).toBe(true);
        expect(
          yield* Effect.isFailure(workerProject(key, ProjectId.make(prepareId), "member", false)),
        ).toBe(true);
        expect(clones).toBe(0);
        const [a, b] = yield* Effect.all([lookup, lookup], { concurrency: 2 });
        expect(a).toBe(b);
        expect(clones).toBe(1);
        expect(projects.length).toBe(1);
      }).pipe(
        Effect.provideService(ProjectService, {
          listPage: () => Effect.succeed({ projects: [...projects], nextCursor: null }),
          create: ({
            projectId,
            workspaceRoot,
          }: {
            projectId: ProjectId;
            workspaceRoot: string;
          }) => {
            const row = {
              id: projectId,
              workspaceRoot,
              repositoryIdentity: { canonicalKey: key },
            } as Project;
            projects.push(row);
            return Effect.succeed(row);
          },
        } as unknown as typeof ProjectService.Service),
        Effect.provideService(SourceControlRepositoryService, {
          cloneRepository: ({
            remoteUrl,
            destinationPath,
          }: {
            remoteUrl: string;
            destinationPath: string;
          }) => {
            expect(remoteUrl).toBe("https://" + key + ".git");
            clones++;
            return Effect.succeed({ cwd: destinationPath });
          },
        } as unknown as typeof SourceControlRepositoryService.Service),
        Effect.provide(layerTest(process.cwd(), { prefix: "worker-repository-" })),
        Effect.provide(NodeServices.layer),
        Effect.provide(NodeCrypto.layer),
      ),
    ),
  );
});
