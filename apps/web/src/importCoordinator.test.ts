import { assert, it } from "vite-plus/test";
import {
  ProjectId,
  EnvironmentId,
  type ServerProvider,
  type ProjectOwnership,
} from "@t3tools/contracts";
import { importAssignment } from "./importCoordinator";
const id = ProjectId.make("home"),
  registry = EnvironmentId.make("device");
const state = {
  owner: id,
  registry,
  pending: null,
  coordinator: { ready: true },
} as unknown as ProjectOwnership;
const provider = {
  enabled: true,
  installed: true,
  auth: { status: "authenticated" },
  driver: "codex",
  instanceId: "codex",
  models: [{ slug: "small" }],
} as unknown as ServerProvider;
it("keeps a bound primary and defers pending ownership or missing catalogs", () => {
  assert.equal(importAssignment(state, id, registry, undefined, []), "keep");
  assert.isNull(importAssignment({ ...state, pending: id }, id, registry, undefined, [provider]));
  assert.isNull(importAssignment(null, id, registry, undefined, []));
  assert.isNull(
    importAssignment(
      null,
      id,
      registry,
      { version: 1, revision: 1, projects: [{ homeProjectId: id, members: [] }] },
      [provider],
    ),
  );
});
it("prepares a supervised thread without borrowing a provider session", () => {
  assert.deepEqual(importAssignment(null, id, registry, undefined, [provider]), {
    instanceId: provider.instanceId,
    model: "small",
    effort: null,
    runtimeMode: "approval-required",
  });
  assert.isNull(
    importAssignment(null, id, registry, undefined, [
      { ...provider, driver: "claudeAgent" as ServerProvider["driver"] },
    ]),
  );
});

it("resumes the saved effort and recognizes a member covered by the owner", () => {
  const member = ProjectId.make("member");
  assert.equal(importAssignment(state, member, registry, undefined, []), "keep");
  const pending = {
    ...state,
    coordinator: {
      ready: false,
      runtimeMode: "approval-required",
      modelSelection: { instanceId: provider.instanceId, model: "small" },
    },
  } as ProjectOwnership;
  assert.include(importAssignment(pending, id, registry, undefined, [provider]), {
    effort: null,
    model: "small",
  });
  assert.isNull(
    importAssignment(null, id, registry, undefined, [
      { ...provider, models: provider.models.map((m) => ({ ...m, isLegacy: true })) },
    ]),
  );
});
