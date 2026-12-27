import { includeRemoteWorkers, workspaceKey as remoteKey } from "./projectDashboard";
import { coordinatorReceipt } from "./projectCoordinatorDelivery";
import {
  MessageId,
  ClientSettingsSchema,
  EnvironmentId,
  ThreadId,
  ProjectId,
  DashboardDirectory,
  requiredScopesForServerSettingsPatch,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import {
  topicExecution,
  dashboardBand,
  familyActivityRank,
  orderDashboardRows,
  dashboardPreferenceKey,
  emptyPanelHistory,
  selectPanelThread,
  panelNeighbor,
  panelWidth,
  resolveDashboardView,
  projectThreads,
  workspaceKey,
  dashboardEnabledForClient,
  supportsDashboard,
  clampSplit,
  dashboardActivity,
  dashboardHost,
  dashboardThreads,
} from "./projectDashboard";
import { makeThreadFixture } from "./test-fixtures";

const decodeClientSettings = Schema.decodeSync(ClientSettingsSchema);
const encodeClientSettings = Schema.encodeSync(ClientSettingsSchema);
const isDirectory = Schema.is(DashboardDirectory);
describe("Project dashboard", () => {
  it("keeps separate summary providers and manual refresh across reloads and Labs opt-out", () => {
    const settings = decodeClientSettings({
      projectDashboardEnabled: false,
      projectSummaryAutoRefresh: false,
      projectSummaryProviders: { windows: "codex", mac: "claude" },
    });
    const restored = decodeClientSettings(encodeClientSettings(settings));
    expect(restored.projectSummaryProviders).toEqual({ windows: "codex", mac: "claude" });
    expect(restored.projectSummaryAutoRefresh).toBe(false);
    expect(dashboardEnabledForClient(restored, true)).toBe(false);
  });
  it("isolates equal project IDs on different hosts, hides archived threads and orders by recent activity", () => {
    const member = { environmentId: "server-a", id: "project" };
    const row = {
      environmentId: member.environmentId,
      projectId: member.id,
      updatedAt: "2026-12-01",
      archivedAt: null,
    };
    const recent = { ...row, updatedAt: "2026-12-03" };
    const input = [
      row,
      { ...row, environmentId: "server-b" },
      { ...row, projectId: "other" },
      { ...row, archivedAt: "2026-12-02" },
      recent,
    ];
    expect(dashboardThreads(input, member)).toEqual([recent, row]);
    expect(input[0]).toBe(row);
  });
  it("identifies hosts without inventing a local machine name", () => {
    expect(dashboardHost(null, undefined, "server-a", false)).toBe("server-a");
    expect(dashboardHost("Office", "Office", "server-a", false)).toBe("Office");
    expect(dashboardHost("Office", "Tower", "server-a", true)).toBe("Office · Tower · server-a");
  });
  it("surfaces requests before delegated activity", () => {
    expect(dashboardActivity(makeThreadFixture({ remoteWorking: true }))).toBe("working");
    expect(
      dashboardActivity(makeThreadFixture({ remoteWorking: true, hasPendingApprovals: true })),
    ).toBe("approval");
    expect(dashboardActivity(makeThreadFixture({ hasPendingUserInput: true }))).toBe("waiting");
    expect(dashboardActivity(makeThreadFixture())).toBe("idle");
  });
  it("keeps both columns usable", () => {
    expect([2, 45.9, 100].map(clampSplit)).toEqual([30, 46, 70]);
  });
});

it("defaults on only in development and respects explicit preferences", () => {
  expect(dashboardEnabledForClient({}, true)).toBe(true);
  expect(dashboardEnabledForClient({}, false)).toBe(false);
  expect(dashboardEnabledForClient({ projectDashboardEnabled: false }, true)).toBe(false);
  expect(dashboardEnabledForClient({ projectDashboardEnabled: true }, false)).toBe(true);
});
it("requires an advertised dashboard on an active, non-scratch workspace", () => {
  expect(supportsDashboard({}, undefined)).toBe(false);
  expect(supportsDashboard({}, false)).toBe(false);
  expect(supportsDashboard({ isScratch: true }, true)).toBe(false);
  expect(supportsDashboard({ archivedAt: "2026-12-01" }, true)).toBe(false);
  expect(supportsDashboard({}, true)).toBe(true);
});

it("keeps same-ID threads distinct and only deduplicates confirmed handoffs within the view", () => {
  const a = EnvironmentId.make("a"),
    b = EnvironmentId.make("b"),
    projectId = ProjectId.make("shared");
  const first = makeThreadFixture({ environmentId: a, projectId, id: ThreadId.make("one") });
  const second = { ...first, environmentId: b };
  const enrolled = new Set([workspaceKey(a, projectId), workspaceKey(b, projectId)]);
  expect(projectThreads([first, first, second], enrolled)).toHaveLength(2);
  const moved = makeThreadFixture({
    ...first,
    handoff: {
      state: "departed",
      handoffId: "move",
      environmentId: b,
      threadId: second.id,
      label: "Replica",
    },
  });
  expect(projectThreads([moved, second], enrolled)).toEqual([second]);
  expect(projectThreads([moved, second], new Set([workspaceKey(a, projectId)]))).toEqual([moved]);
});
it("validates directory membership and requires settings and operation grants", () => {
  const ref = { environmentId: EnvironmentId.make("other"), projectId: ProjectId.make("child") };
  const project = { homeProjectId: ProjectId.make("home"), members: [ref] };
  const directory = { version: 1 as const, revision: 1, projects: [project] };
  expect(isDirectory(directory)).toBe(true);
  expect(isDirectory({ ...directory, projects: [project, project] })).toBe(false);
  expect(
    isDirectory({
      ...directory,
      projects: [{ ...project, members: [ref, ref] }],
    }),
  ).toBe(false);
  expect(requiredScopesForServerSettingsPatch({ dashboardDirectory: directory })).toEqual([
    "settings:write",
    "orchestration:operate",
  ]);
});

it("keeps All devices scoped and flags missing, unsupported and offline members", () => {
  const option = (environmentId: string) => ({
    host: "Studio",
    supported: true,
    member: { environmentId, id: "repo" },
  });
  const options = [option("a"), option("b"), option("other")];
  const membership = new Set(["a", "b"].map((env) => workspaceKey(env, "repo")));
  const both = resolveDashboardView(
    options,
    membership,
    "",
    () => true,
    () => true,
  );
  expect(both.included).toEqual(options.slice(0, 2));
  expect(both.devices.size).toBe(2);
  expect(both.partial).toBe(false);
  const filtered = resolveDashboardView(
    options,
    membership,
    "b",
    () => true,
    (o) => o.member.environmentId !== "b",
  );
  expect(filtered.participants).toEqual(options.slice(0, 2));
  expect(filtered.included).toEqual([options[1]]);
  expect(filtered.partial).toBe(true);
  const denied = resolveDashboardView(
    options,
    membership,
    "b",
    (o) => o.member.environmentId !== "b",
    () => true,
  );
  expect(denied.participants).toEqual([options[0]]);
  expect(denied.included).toEqual([]);
  expect(denied.partial).toBe(true);
  expect(
    resolveDashboardView(
      [option("a"), { ...option("b"), supported: false }],
      membership,
      "",
      () => true,
      () => true,
    ).partial,
  ).toBe(true);
});

it("reuses the first message receipt only for the same thread, content and attachments", () => {
  const message = {
    role: "user" as const,
    messageId: MessageId.make("first"),
    text: "private prompt",
    attachments: [],
  };
  const receipt = coordinatorReceipt("a", message, null);
  const retry = { ...message, messageId: MessageId.make("second") };
  expect(JSON.stringify(receipt)).not.toContain(message.text);
  expect(coordinatorReceipt("a", retry, receipt)).toEqual(receipt);
  expect(coordinatorReceipt("b", retry, receipt).id).toBe("second");
  expect(coordinatorReceipt("a", { ...retry, text: "changed" }, receipt).id).toBe("second");
  expect(
    coordinatorReceipt(
      "a",
      {
        ...retry,
        attachments: [
          {
            type: "image",
            name: "a.png",
            mimeType: "image/png",
            sizeBytes: 1,
            dataUrl: "data:image/png;base64,AA==",
          },
        ],
      },
      receipt,
    ).id,
  ).toBe("second");
});

it("toggles the same thread and keeps different devices distinct in panel history", () => {
  const a = workspaceKey("pc", "same");
  const b = workspaceKey("mac", "same");
  const one = selectPanelThread(emptyPanelHistory, a);
  const both = selectPanelThread(one, b);
  expect(both.keys).toEqual([a, b]);
  expect(selectPanelThread(both, b)).toEqual(emptyPanelHistory);
  expect(selectPanelThread({ ...both, index: 0 }, "next").keys).toEqual([a, "next"]);
});
it("skips unavailable threads in both directions", () => {
  const history = { keys: ["a", "gone", "b"], index: 2 };
  const allowed = new Map([
    ["a", true],
    ["b", true],
  ]);
  expect(panelNeighbor(history, -1, allowed)).toBe(0);
  expect(panelNeighbor({ ...history, index: 0 }, 1, allowed)).toBe(2);
  expect(panelNeighbor(history, 1, allowed)).toBe(-1);
  expect(panelNeighbor(history, -1, new Map())).toBe(-1);
});
it("bounds the saved panel width independently of the dashboard split", () => {
  expect([200, 470.2, 2000].map(panelWidth)).toEqual([360, 470, 960]);
});

it("sorts the filtered list without rearranging the pinned source", () => {
  const newest = { title: "Issue 10", updatedAt: "2" };
  const older = { title: "Issue 2", updatedAt: "1" };
  const rows = [newest, older];
  expect(orderDashboardRows(rows, "title")).toEqual([older, newest]);
  expect(orderDashboardRows(rows, "oldest")).toEqual([older, newest]);
  expect(orderDashboardRows(rows, "recent")).toEqual([newest, older]);
});
it("isolates dashboard preferences across projects and hosts with similar keys", () => {
  expect(dashboardPreferenceKey("a:b", "c")).not.toBe(dashboardPreferenceKey("a", "b:c"));
  expect(dashboardPreferenceKey("pc", "one")).not.toBe(dashboardPreferenceKey("mac", "one"));
});

describe("thread list activity", () => {
  it("keeps direct workers above queued topics and settled work last", () => {
    expect(
      ["completed", "queued", "working", "idle", "waiting"].map((a) =>
        dashboardBand(a as Parameters<typeof dashboardBand>[0], a === "completed"),
      ),
    ).toEqual([3, 1, 0, 2, 1]);
  });
  it("promotes a folded tree when a grandchild is working", () => {
    const tree: Record<string, string[]> = { topic: ["child"], child: ["worker"] };
    const rank = familyActivityRank<string>(
      (id) => tree[id] ?? [],
      (id) => (id === "worker" ? 0 : 1),
    );
    expect(rank("topic")).toBe(0);
    expect(rank("child")).toBe(0);
    expect(rank("other")).toBe(1);
  });
});

it("distinguishes actual starts from parallel planned waves and unknown prerequisites", () => {
  const { starts, steps } = topicExecution([
    { id: "late", dependsOn: [], firstStartedAt: "2026-01-01T11:00:00Z" },
    { id: "first", dependsOn: [], firstStartedAt: "2026-01-01T10:00:00Z" },
    { id: "tie", dependsOn: [], firstStartedAt: "2026-01-01T10:00:00Z" },
    { id: "second", dependsOn: ["late", "first"] },
    { id: "final", dependsOn: ["second", "late"] },
    { id: "unknown", dependsOn: ["missing", "first"] },
  ]);
  expect(Object.fromEntries(starts)).toEqual({ first: 1, tie: 1, late: 2 });
  expect(Object.fromEntries(steps)).toEqual({ first: 1, tie: 1, late: 1, second: 2, final: 3 });
});

it("keeps the remote child scoped to its authorized host even on colliding ids", () => {
  const pc = { environmentId: "pc", id: "identical", archivedAt: null };
  const mac = { ...pc, environmentId: "mac" };
  const refs = new Map([[remoteKey("mac", mac.id), "parent"]]);
  const shells = [pc, mac, mac, { ...mac, id: "other" }];
  expect(includeRemoteWorkers([pc], shells, refs, new Set(["pc"]))).toEqual([pc]);
  expect(includeRemoteWorkers([pc], shells, refs, new Set(["mac"]))).toEqual([pc, mac]);
});
