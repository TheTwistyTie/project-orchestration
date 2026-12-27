import { DashboardSlots } from "../components/chat/CoordinatorActivity";
import { includeRemoteWorkers } from "../projectDashboard";
import { RemoteAssignment } from "../components/RemoteAssignment";
import { ChevronRightIcon, PanelRightIcon } from "lucide-react";
import { ProjectCapacity } from "../components/ProjectCapacity";
import { ProjectObjectives } from "../components/ProjectObjectives";
import { InboxSelection, useProjectInbox } from "../components/ProjectInbox";
import {
  ControlHeading,
  ControlPane,
  type ControlSection,
  ProjectNavigation,
} from "../components/ProjectControls";
import { QuestionSignal } from "../components/ProjectJournal";
import { PaneDisclosure, PaneGroup, PaneRow, PaneStack } from "../components/ProjectPane";
import { ProjectPermissions } from "../components/ProjectPermissions";
import { ProjectSignals } from "../components/ProjectSignals";
import {
  ProjectThreadRow,
  type ThreadRowSlots,
  type ThreadRowStatus,
} from "../components/ProjectThreadRow";
import { Button } from "../components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItemDetail,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../components/ui/menu";
import { issueSummary, issueUrgency } from "../projectAttention";
import { classifyProject, importEvidence, unresolvedEvidence } from "../projectLifecycle";
import { ImportReview, OlderHistory, SettlementButton } from "../components/ProjectHistory";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { useAtomCommand } from "../state/use-atom-command";
import { serverEnvironment } from "../state/server";
import { ProjectTopics } from "../components/ProjectTopics";
import { DashboardThreadPanel } from "../components/DashboardThreadPanel";
import { ProjectPlanPanel } from "../components/ProjectPlan";
import { ProjectCoordinatorChat } from "../components/ProjectCoordinatorChat";
import { ProjectOwnershipPanel } from "../components/ProjectOwnershipPanel";
import { DashboardMembers } from "../components/DashboardMembers";
import { AuthSettingsWriteScope, AuthOrchestrationReadScope } from "@t3tools/contracts";
import { useEnvironmentsWithScope } from "../state/session";
import { LegendList } from "@legendapp/list/react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { T, part, plural, useGT, useMessages } from "gt-react";
import {
  BotIcon,
  ListFilterIcon,
  MonitorIcon,
  PanelsTopLeftIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { ProjectHostControls } from "../components/ProjectHostControls";
import { ProjectKnowledge } from "../components/ProjectKnowledge";
import { useState } from "react";
import { useStableCallback } from "../hooks/useStableCallback";
import { SidebarInset, SidebarTrigger, useSidebarVisibility } from "../components/ui/sidebar";
import { preserveDashboardFocus } from "../dashboardInput";
import {
  getLocalStorageItem,
  writeLocalStorageValue,
  useLocalStorage,
} from "../hooks/useLocalStorage";
import { useClientSettings } from "../hooks/useSettings";
import { useSidebarProjectGroups } from "../hooks/useSidebarProjectGroups";
import {
  dashboardEnabledForClient,
  supportsDashboard,
  clampSplit,
  dashboardActivity,
  dashboardBand,
  splitDashboardThreads,
  dashboardPreferenceKey,
  orderDashboardRows,
  emptyPanelHistory,
  selectPanelThread,
  panelNeighbor,
  dashboardHost,
  resolveDashboardView,
  workspaceKey,
  projectThreads,
  needsAttention,
} from "../projectDashboard";
import { useQuietThreadShells, useServerConfigs } from "../state/entities";
import { useConnectedEnvironmentIds } from "../state/environments";
import { useEnvironmentScope } from "../state/session";
import { closeThreadPopout } from "../threadPopoutStore";
import { buildThreadRouteParams } from "../threadRoutes";
import { useUiStateStore } from "../uiStateStore";

export const Route = createFileRoute("/_chat/dashboard/$environmentId/$projectId")({
  component: Dashboard,
  remountDeps: ({ params }) => params,
});

const dashboardStatus = Schema.Literals([
  "all",
  "working",
  "queued",
  "approval",
  "waiting",
  "review",
  "completed",
  "failed",
  "idle",
  "moved",
]);
const dashboardOrder = Schema.Literals(["recent", "oldest", "title"]);
const noRegistration = Atom.make(null);
function Dashboard() {
  const gt = useGT();
  const messages = useMessages();
  const params = Route.useParams();
  const navigate = Route.useNavigate();
  const enabled = useClientSettings(dashboardEnabledForClient);
  const excluded = useUiStateStore((s) => s.sidebarExcludedEnvironmentIds);
  const groups = useSidebarProjectGroups(new Set(excluded));
  const configs = useServerConfigs();
  const connected = useConnectedEnvironmentIds();
  const shells = useQuietThreadShells();
  const hosts = new Map<string | null, Set<string>>();
  for (const group of groups) {
    for (const m of group.memberProjects) {
      const ids = hosts.get(m.environmentLabel) ?? new Set<string>();
      ids.add(m.environmentId);
      hosts.set(m.environmentLabel, ids);
    }
  }
  const options = groups
    .filter((g) => !g.archived)
    .flatMap((g) =>
      g.memberProjects
        .filter((m) => !m.isScratch && m.archivedAt == null)
        .map((m) => ({
          member: m,
          name: g.displayName,
          showPath: g.memberProjects.length > 1,
          supported: supportsDashboard(
            m,
            configs.get(m.environmentId)?.environment.capabilities.projectDashboard,
          ),
          host: dashboardHost(
            m.environmentLabel,
            configs.get(m.environmentId)?.hostname,
            m.environmentId,
            (hosts.get(m.environmentLabel)?.size ?? 0) > 1,
          ),
        })),
    );
  const readable = useEnvironmentsWithScope(
    options.map((o) => o.member),
    AuthOrchestrationReadScope,
  );
  const preferences = dashboardPreferenceKey(params.environmentId, params.projectId);
  const selectionKey = preferences + ":selected";
  const [panel, updatePanel] = useState(() => {
    const saved = getLocalStorageItem(selectionKey, Schema.String);
    return saved ? selectPanelThread(emptyPanelHistory, saved) : emptyPanelHistory;
  });
  function setPanel(next: typeof panel) {
    updatePanel(next);
    writeLocalStorageValue(selectionKey, next.keys[next.index] ?? "", "", Schema.String);
  }
  const [order, setOrder] = useLocalStorage(preferences + ":order", "recent", dashboardOrder);
  const [maximized, setMaximized] = useState(false);
  const closePanel = useStableCallback((opened: typeof panel) => {
    // A pop-out can finish after the user has already moved to another thread.
    if (opened !== panel) return;
    setPanel(emptyPanelHistory);
    setMaximized(false);
  });
  const [editing, setEditing] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [device, setDevice] = useLocalStorage(preferences + ":device", "", Schema.String);
  const [attention, setAttention] = useLocalStorage(
    preferences + ":attention",
    false,
    Schema.Boolean,
  );
  const selected = options.find(
    (o) => o.member.id === params.projectId && o.member.environmentId === params.environmentId,
  );
  const member = selected?.member;
  const operate = useEnvironmentScope(member?.environmentId ?? null, AuthOrchestrationOperateScope);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings);
  const writable = useEnvironmentScope(member?.environmentId ?? null, AuthSettingsWriteScope);
  const [split, setSplit] = useLocalStorage("t3:dashboard:split", 60, Schema.Number);
  const [filter, setFilter] = useLocalStorage(preferences + ":status", "all", dashboardStatus);
  const [search, setSearch] = useState("");
  const [history, setHistory] = useState(false);
  const [queueSlot, setQueueSlot] = useState<HTMLDivElement | null>(null);
  const [activitySlot, setActivitySlot] = useState<HTMLDivElement | null>(null);
  const [requested, changeSection] = useState<ControlSection | null>(null);
  const [phoneChat, showChat] = useState(true);
  function setSection(next: ControlSection | null) {
    showChat(false);
    changeSection(next);
  }
  const [organizing, setOrganizing] = useState(false);
  const registration = useAtomValue(
    member &&
      enabled &&
      readable.has(member.environmentId) &&
      connected.includes(member.environmentId) &&
      configs.get(member.environmentId)?.environment.capabilities.projectCoordinator
      ? serverEnvironment.ownershipLive({
          environmentId: member.environmentId,
          input: { projectId: member.id },
        })
      : noRegistration,
  );
  const organization = registration?._tag === "Success" ? registration.value : null;
  const owner =
    member &&
    organization &&
    organization.owner === member.id &&
    organization.registry === member.environmentId &&
    !organization.pending &&
    connected.includes(member.environmentId) &&
    readable.has(member.environmentId) &&
    configs.get(member.environmentId)?.environment.capabilities.projectQueue
      ? organization
      : null;
  const inbox = useProjectInbox(owner);
  const snapshot = inbox?.value;
  const sidebarVisible = useSidebarVisibility();
  const toolbar = (
    <div className="drag-region flex h-12 shrink-0 items-center gap-3 px-4 text-xs text-muted-foreground">
      {!sidebarVisible && <SidebarTrigger />}
      <T>Project dashboard</T>
    </div>
  );
  if (!enabled || !selected?.supported || !member)
    return (
      <SidebarInset>
        {toolbar}
        <div className="m-auto text-center text-sm text-muted-foreground">
          <p>
            {enabled
              ? gt`Dashboard unavailable for this workspace.`
              : gt`Project Orchestration is off.`}
          </p>
          <Link to="/" className="underline">
            <T>Return to threads</T>
          </Link>
        </div>
      </SidebarInset>
    );
  const online = connected.includes(member.environmentId);
  const config = configs.get(member.environmentId);
  const topicApprovals = config?.settings.codexMcpToolApprovals?.filter(
    (entry) => entry.projectId === member.id && entry.tool === "t3_project_topic",
  );
  const directory = config?.settings.dashboardDirectory;
  const enrollment = directory?.projects.find((p) => p.homeProjectId === member.id);
  const membership = new Set([
    workspaceKey(member.environmentId, member.id),
    ...(enrollment?.members ?? []).map((m) => workspaceKey(m.environmentId, m.projectId)),
  ]);
  const { devices, partial, participants } = resolveDashboardView(
    options,
    membership,
    device,
    (o) => readable.has(o.member.environmentId),
    (o) => connected.includes(o.member.environmentId),
  );
  const workspaces = new Map(
    participants.map((o) => [workspaceKey(o.member.environmentId, o.member.id), o.member.title]),
  );

  const binding = registration?._tag === "Success" ? registration.value?.coordinator : undefined;
  const evidence = snapshot ?? inbox?.stale;
  const remoteWorkers = evidence?.remoteWorkers ?? [];
  const remoteParents = new Map(
    remoteWorkers.map((w) => [
      workspaceKey(w.environmentId, w.threadId),
      workspaceKey(member.environmentId, w.topic ?? w.parent),
    ]),
  );
  for (const w of remoteWorkers)
    if (!devices.has(w.environmentId)) devices.set(w.environmentId, w.label);
  const allThreads = includeRemoteWorkers(
    projectThreads(shells, new Set(workspaces.keys())),
    shells,
    remoteParents,
    readable,
  );
  const byKey = new Map(allThreads.map((t) => [workspaceKey(t.environmentId, t.id), t]));
  const current = byKey.get(panel.keys[panel.index] ?? "");
  const expanded = Boolean(current && maximized);
  function visit(direction: -1 | 1) {
    const index = panelNeighbor(panel, direction, byKey);
    const thread = byKey.get(panel.keys[index] ?? "");
    if (!thread) return undefined;
    return () => {
      closeThreadPopout(scopeThreadRef(thread.environmentId, thread.id));
      setPanel({ ...panel, index });
    };
  }
  const { pinned, others: remaining } = splitDashboardThreads(
    allThreads,
    member.environmentId,
    binding?.ready ? binding.threadId : undefined,
  );
  const matchesDevice = device ? remaining.filter((t) => t.environmentId === device) : remaining;

  const signals = unresolvedEvidence(evidence);
  const oversight = new Map(evidence?.oversight?.map((row) => [row.id, row]));
  const issuesFor = (t: (typeof allThreads)[number]) =>
    (t.environmentId === owner?.registry && oversight.get(t.id)?.issues) || [];
  const states = classifyProject(allThreads, connected, organization, signals);
  const attentionFor = (t: (typeof allThreads)[number]) =>
    needsAttention(t) || issueUrgency(issuesFor(t)) < 3;
  const settled = matchesDevice.filter(
    (t) => states.get(t) === "settled" && !t.id.startsWith("independent:t3/orchestration-"),
  );
  const viewingHistory = history && !attention && !search.trim() && filter === "all";
  const independent = matchesDevice.filter((t) => t.id.startsWith("independent:t3/orchestration-"));
  const threads =
    attention || search.trim() || filter !== "all"
      ? matchesDevice
      : viewingHistory
        ? settled
        : matchesDevice.filter((t) => !independent.includes(t) && states.get(t) !== "settled");
  const attentionCount = matchesDevice.filter(attentionFor).length;
  const parent = options.find((o) =>
    configs
      .get(o.member.environmentId)
      ?.settings.dashboardDirectory?.projects.some(
        (p) =>
          p.homeProjectId === o.member.id &&
          p.members.some(
            (m) => m.environmentId === member.environmentId && m.projectId === member.id,
          ),
      ),
  );
  const canEdit =
    !parent &&
    online &&
    operate &&
    writable &&
    config?.environment.capabilities.dashboardDirectory === true;

  const labels = {
    all: gt`All`,
    working: gt`Working`,
    queued: gt`Queued`,
    approval: gt`Approval`,
    waiting: gt`Waiting`,
    review: gt`Needs review`,
    completed: gt`Turn completed`,
    failed: gt`Failed`,
    idle: gt`Idle`,
    moved: gt`Moved`,
  };
  const matchesStatus = (t: (typeof threads)[number], key: keyof typeof labels) => {
    const state = states.get(t);
    if (key === "all") return state !== "settled" || !!search.trim();
    if (key === "review") return state === "review" || state === "offline";
    if (key === "idle") return state === "idle";
    if (key === "waiting")
      return (
        state === "waiting" ||
        state === "paused" ||
        state === "descendant" ||
        dashboardActivity(t) === "waiting"
      );
    return dashboardActivity(t) === key;
  };
  const matching = orderDashboardRows(
    threads.filter(
      (t) =>
        (!attention || attentionFor(t)) &&
        (filter === "all" || matchesStatus(t, filter)) &&
        [t.title, t.branch, t.modelSelection.model, devices.get(t.environmentId)]
          .join(" ")
          .toLowerCase()
          .includes(search.trim().toLowerCase()),
    ),
    order,
  );
  const band = (t: (typeof allThreads)[number]) =>
    dashboardBand(dashboardActivity(t), states.get(t) === "settled");
  const others = matching.toSorted(
    (a, b) => band(a) - band(b) || Number(attentionFor(b)) - Number(attentionFor(a)),
  );
  const canNarrowAttention = attentionCount > 0 && attentionCount < matchesDevice.length;
  const filtering = attention || filter !== "all" || !!device;
  const unlisted = [...oversight.values()]
    .filter(
      (row) =>
        issueUrgency(row.issues) < 3 &&
        !byKey.has(workspaceKey(owner?.registry ?? member.environmentId, row.id)),
    )
    .sort(
      (a, b) => issueUrgency(a.issues) - issueUrgency(b.issues) || a.title.localeCompare(b.title),
    );
  const showBranches = new Set(allThreads.map((thread) => thread.branch)).size > 1;
  const titleHosts = new Map<string, Set<string>>();
  for (const t of allThreads) {
    const key = t.title.trim().toLowerCase();
    titleHosts.set(key, (titleHosts.get(key) ?? new Set<string>()).add(t.environmentId));
  }

  const capabilities = config?.environment.capabilities;
  const organized = organization && capabilities?.projectTopics ? organization : null;
  const organizer =
    online && operate && writable && !organization?.pending && organization?.owner === member.id;
  const coordinating = !!organization?.coordinator?.ready && !organization.pending;
  const ownerHere = owner && (!device || device === member.environmentId) ? owner : null;
  const sections = new Set<ControlSection>(["settings"]);
  if (organized) {
    if (capabilities?.projectPlanning && organized.owner === member.id && coordinating)
      sections.add("plans");
    if (capabilities?.projectDecisions) sections.add("decisions");
    if (
      organized.topics ||
      capabilities?.projectExchanges ||
      (capabilities?.projectJournal && organizer)
    )
      sections.add("activity");
    if (online && organized.owner === member.id && capabilities?.projectQueue && coordinating)
      sections.add("messages");
  }
  const lead = organized?.coordinator
    ? byKey.get(workspaceKey(member.environmentId, organized.coordinator.threadId))
    : undefined;
  const limitable =
    organized &&
    organizer &&
    lead &&
    organized.members.includes(lead.projectId) &&
    capabilities?.projectSafety &&
    capabilities.projectPermissions &&
    capabilities.permissionRevisions
      ? { state: organized, primary: lead.id }
      : null;
  if (ownerHere && snapshot?.objectives) sections.add("dependencies");
  if (ownerHere?.coordinator?.ready && capabilities?.projectPlanning) sections.add("delegation");
  if (matchesDevice.some((t) => importEvidence(t, states.get(t), false) !== null))
    sections.add("imports");
  const ownable = capabilities?.projectOwnership === true && readable.has(member.environmentId);
  const section = requested && sections.has(requested) ? requested : null;
  const listed = section === null;
  const sectionDetails: Partial<Record<ControlSection, string>> = {};
  if (ownerHere?.capacity?.limit === 0) sectionDetails.delegation = gt`Paused`;
  const openHere = (id: string) =>
    setPanel(selectPanelThread(panel, workspaceKey(member.environmentId, id)));
  function rowStatus(t: (typeof threads)[number]): ThreadRowStatus | null {
    const activity = dashboardActivity(t);
    if (!connected.includes(t.environmentId)) return { label: gt`Offline`, tone: "quiet" };
    if (activity === "approval") return { label: gt`Approval needed`, tone: "attention" };
    if (t.hasPendingUserInput) return { label: gt`Answer needed`, tone: "attention" };
    if (t.hasActionableProposedPlan) return { label: gt`Plan ready`, tone: "attention" };
    if (activity === "failed") return { label: gt`Failed`, tone: "failed" };
    if (activity === "working")
      return {
        label: t.remoteWorking ? gt`Working remotely` : gt`Working`,
        tone: "working",
        since: t.latestRun?.completedAt ? null : t.latestRun?.startedAt,
      };
    if (activity === "queued") return { label: gt`Queued`, tone: "quiet" };
    if (activity === "waiting") return { label: gt`Waiting`, tone: "quiet" };
    if (activity === "moved") return { label: gt`Moved`, tone: "quiet" };
    if (
      t.environmentId === owner?.registry &&
      oversight.get(t.id)?.importance === null &&
      (activity === "completed" || activity === "idle")
    )
      return { label: gt`Complete`, tone: "quiet" };
    switch (states.get(t)) {
      case "review":
        return { label: gt`Outcome unclear`, tone: "quiet" };
      case "descendant":
        // The note, the alerts above or the rows nested below already give the actual reason.
        if (organized || issuesFor(t).length > 0) return null;
        return { label: gt`Open child work`, tone: "quiet" };
      case "paused":
        return { label: gt`Paused`, tone: "quiet" };
      case "waiting":
        return { label: gt`Outstanding work`, tone: "quiet" };
      default:
        return null;
    }
  }
  function renderThread(t: (typeof threads)[number], slots: ThreadRowSlots = {}) {
    const ref = scopeThreadRef(t.environmentId, t.id);
    const activity = dashboardActivity(t);
    const state = states.get(t);
    // Naming the device matters only when there is more than one it could be.
    const ambiguous =
      devices.size > 1 ||
      t.remoteWorking ||
      !connected.includes(t.environmentId) ||
      (titleHosts.get(t.title.trim().toLowerCase())?.size ?? 0) > 1;
    return (
      <ProjectThreadRow
        title={t.title}
        pinned={false}
        selected={current === t}
        status={rowStatus(t)}
        finishedAt={t.latestRun?.completedAt ?? t.updatedAt}
        note={issueSummary(issuesFor(t), messages)}
        urgent={issueUrgency(issuesFor(t)) < 2}
        meta={[
          ...(slots.meta ?? []),
          ambiguous ? (devices.get(t.environmentId) ?? "") : "",
          workspaces.size > 1
            ? (workspaces.get(workspaceKey(t.environmentId, t.projectId)) ?? "")
            : "",
          t.branch && (showBranches || activity === "working" || search.trim()) ? t.branch : "",
          activity === "working" ? t.modelSelection.model : "",
        ]}
        onOpen={() => {
          closeThreadPopout(ref);
          setMaximized(false);
          setPanel(selectPanelThread(panel, workspaceKey(t.environmentId, t.id)));
        }}
        group={slots.group}
        priority={slots.priority}
        leading={slots.leading}
        links={slots.links}
        actions={
          <>
            {!t.id.startsWith("independent:") &&
              (t.settledOverride === "settled" ||
                state === "settled" ||
                state === "idle" ||
                state === "review" ||
                (state === "active" && activity === "failed" && !t.handoff)) && (
                <SettlementButton
                  thread={t}
                  settled={state === "settled" || t.settledOverride === "settled"}
                />
              )}
            {slots.actions}
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Open in main window`}
              render={<Link to="/$environmentId/$threadId" params={buildThreadRouteParams(ref)} />}
            >
              <PanelsTopLeftIcon />
            </Button>
          </>
        }
      />
    );
  }
  const unavailable = remoteWorkers.filter(
    (w) =>
      !byKey.has(workspaceKey(w.environmentId, w.threadId)) &&
      (!device || device === w.environmentId),
  );
  const remoteHistory = unavailable.filter(
    (w) => w.status === "completed" || w.status === "cancelled",
  ).length;
  const detached = unavailable.filter((w) => {
    if (attention && !["failed", "waiting", "interrupted"].includes(w.status)) return false;
    if (![w.title, w.label].join(" ").toLowerCase().includes(search.trim().toLowerCase()))
      return false;
    if (filter !== "all")
      return (
        filter ===
          (
            {
              running: "working",
              pending: "queued",
              interrupted: "failed",
              cancelled: "completed",
            } as Record<string, string>
          )[w.status] || filter === w.status
      );
    return !!search.trim() || viewingHistory === ["completed", "cancelled"].includes(w.status);
  });
  const emptyList = detached.length ? null : (
    <p className="px-4 py-3 text-xs text-muted-foreground">
      {viewingHistory
        ? gt`No settled threads loaded.`
        : filtering || search.trim()
          ? gt`No threads match. Clear the search or filters to see everything.`
          : pinned
            ? gt`Nothing else is active. Threads appear here when the orchestrator starts them.`
            : gt`No active threads in this workspace.`}
    </p>
  );
  return (
    <SidebarInset className="@container/dashboard-shell h-dvh min-w-0 overflow-hidden">
      {toolbar}
      <div
        className="dashboard-workspace"
        onMouseDownCapture={preserveDashboardFocus}
        data-has-panel={Boolean(current)}
        data-expanded={expanded}
      >
        <div className="dashboard-primary @container/dashboard-main" inert={expanded}>
          <header className="max-h-[36%] shrink-0 overflow-y-auto px-5 pb-3 pt-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h1 className="min-w-0 truncate text-2xl font-semibold tracking-tight">
                {selected.name}
              </h1>
              <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                <MonitorIcon className="size-4 shrink-0" />
                <select
                  aria-label={gt`Project and workspace`}
                  className="max-w-64 truncate rounded-md border bg-background px-2 py-1.5 text-foreground"
                  value={member.physicalProjectKey}
                  onChange={(e) => {
                    const next = options.find(
                      (o) => o.member.physicalProjectKey === e.target.value,
                    );
                    if (!next?.supported) return;
                    void navigate({
                      to: "/dashboard/$environmentId/$projectId",
                      params: {
                        environmentId: next.member.environmentId,
                        projectId: next.member.id,
                      },
                    });
                  }}
                >
                  {options.map((o) => (
                    <option
                      key={o.member.physicalProjectKey}
                      value={o.member.physicalProjectKey}
                      disabled={!o.supported}
                    >
                      {o.name} · {o.host}
                      {o.showPath ? ` · ${o.member.workspaceRoot}` : ""}
                      {o.supported ? "" : gt` (unavailable)`}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            {readable.has(member.environmentId) && (
              <ProjectKnowledge
                key={member.physicalProjectKey}
                environmentId={member.environmentId}
                projectId={member.id}
                record={registration?._tag === "Success" ? registration.value : null}
                enabled={
                  online &&
                  operate &&
                  writable &&
                  config?.environment.capabilities.projectKnowledge === true
                }
                working={!!pinned && dashboardActivity(pinned) === "working"}
                completedAt={
                  pinned && dashboardActivity(pinned) === "completed"
                    ? (pinned.latestRun?.completedAt ?? undefined)
                    : undefined
                }
              />
            )}

            {partial && (
              <p className="mt-2 text-xs text-muted-foreground">
                <T>
                  Partial results · Some workspaces are unavailable or showing last known activity.
                </T>
              </p>
            )}
          </header>
          <nav aria-label={gt`Dashboard views`} className="dashboard-compact-nav">
            <button
              type="button"
              aria-pressed={phoneChat}
              onClick={() => showChat(true)}
            >{gt`Chat`}</button>
            <button
              type="button"
              aria-pressed={!phoneChat && section !== "plans"}
              onClick={() => setSection(null)}
            >
              {gt`Work`}
              {attentionCount > 0 && <span className="ml-2 text-warning">{attentionCount}</span>}
            </button>
            {sections.has("plans") && (
              <button
                type="button"
                aria-pressed={!phoneChat && section === "plans"}
                onClick={() => setSection("plans")}
              >{gt`Plans`}</button>
            )}
          </nav>
          <div
            data-chat={phoneChat}
            className="project-dashboard-body"
            style={{ "--split": `${clampSplit(split)}%` } as React.CSSProperties}
          >
            <section className="project-dashboard-chat">
              <div className="dashboard-chat-title flex min-h-12 shrink-0 items-center gap-2 px-4 text-sm font-medium">
                <BotIcon className="size-4" />
                <T>Orchestrator</T>
                {snapshot?.health && (
                  <span
                    role="status"
                    className={
                      snapshot.health.alert
                        ? "text-xs text-warning"
                        : "text-xs text-muted-foreground"
                    }
                  >
                    {snapshot.health.status}
                  </span>
                )}
                <span className="ml-auto flex min-w-0 items-center gap-1 text-xs font-normal text-muted-foreground">
                  <MonitorIcon className="size-3.5 shrink-0" />
                  <span className="truncate">{selected.host}</span>
                  {!online ? gt` · Offline` : !operate ? gt` · Read only` : null}
                </span>
                <div ref={setQueueSlot} className="shrink-0 text-xs" />
              </div>
              {organized &&
                organizer &&
                section !== "activity" &&
                capabilities?.projectQuestions &&
                capabilities.projectJournal && (
                  <QuestionSignal
                    key={JSON.stringify([
                      member.environmentId,
                      organized.logicalId,
                      organized.owner,
                    ])}
                    state={organized}
                    onReview={() => setSection("activity")}
                  />
                )}
              <div className="flex min-h-0 min-w-0 flex-1 flex-col text-sm">
                {online &&
                config?.environment.capabilities.projectCoordinator &&
                readable.has(member.environmentId) ? (
                  <DashboardSlots.Provider
                    value={{
                      queue: queueSlot,
                      planReview:
                        organized &&
                        sections.has("plans") &&
                        (organized.outline ||
                          organized.plans?.some((p) => p.status === "proposed")) ? (
                          <ProjectPlanPanel
                            key={workspaceKey(member.environmentId, organized.logicalId)}
                            review
                            state={organized}
                            titles={
                              new Map(
                                allThreads
                                  .filter((t) => t.environmentId === member.environmentId)
                                  .map((t) => [t.id, t]),
                              )
                            }
                            label={selected.host}
                            unverified={false}
                            open={openHere}
                          />
                        ) : null,
                      activity: activitySlot,
                      approvals:
                        coordinating &&
                        organized &&
                        organized.owner === member.id &&
                        online &&
                        operate
                          ? allThreads
                              .filter(
                                (t) =>
                                  t.environmentId === member.environmentId &&
                                  t.projectId === member.id &&
                                  t.hasPendingApprovals &&
                                  t.id !== organized.coordinator?.threadId &&
                                  organized.topics?.rows.some((row) => row.id === t.id),
                              )
                              .map((t) => ({
                                thread: scopeThreadRef(t.environmentId, t.id),
                                title:
                                  t.title + " · " + (devices.get(t.environmentId) ?? selected.host),
                              }))
                          : [],
                    }}
                  >
                    <ProjectCoordinatorChat
                      key={workspaceKey(member.environmentId, member.id)}
                      workspace={selected}
                      options={options.filter((o) => readable.has(o.member.environmentId))}

                      writable={operate && writable}
                      directory={directory}
                      parent={parent}
                    />
                  </DashboardSlots.Provider>
                ) : (
                  <p>
                    {online
                      ? gt`Orchestrator chat is unavailable on this server.`
                      : gt`Offline · reconnect to manage your orchestrator.`}
                  </p>
                )}
              </div>
            </section>
            <div
              role="separator"
              tabIndex={0}
              aria-label={gt`Resize dashboard columns`}
              aria-orientation="vertical"
              aria-valuemin={30}
              aria-valuemax={70}
              aria-valuenow={clampSplit(split)}
              className="relative hidden w-2 shrink-0 cursor-col-resize touch-none before:absolute before:inset-y-0 before:left-1/2 before:border-l before:border-border hover:bg-muted-foreground/30 focus-visible:bg-primary @2xl:block"
              onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
              onPointerMove={(e) => {
                if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
                const box = e.currentTarget.parentElement?.getBoundingClientRect();
                if (box) setSplit(clampSplit((100 * (e.clientX - box.left)) / box.width));
              }}
              onDoubleClick={() => setSplit(60)}
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                  e.preventDefault();
                  setSplit(clampSplit(split + (e.key === "ArrowLeft" ? -2 : 2)));
                }
              }}
            />
            <section className="dashboard-thread-list flex min-h-0 min-w-0 flex-1 flex-col border-t @2xl:border-0">
              {pinned && (
                <details
                  key={workspaceKey(pinned.environmentId, pinned.id)}
                  className="group/feed max-h-[40%] shrink-0 overflow-auto border-b bg-muted/20"
                >
                  <summary
                    data-dashboard-navigate
                    className="flex min-h-12 cursor-pointer list-none items-center gap-2 px-4 text-sm font-medium hover:bg-muted/40"
                  >
                    <ChevronRightIcon className="size-4 shrink-0 transition-transform group-open/feed:rotate-90" />
                    <span>
                      <T>Orchestrator activity</T>
                    </span>
                    <span className="ml-auto truncate text-xs font-normal text-muted-foreground">
                      {rowStatus(pinned)?.label ?? labels[dashboardActivity(pinned)]}
                    </span>
                  </summary>
                  <div ref={setActivitySlot} />
                  <div className="flex flex-wrap items-center gap-x-4 px-4 py-2 text-xs font-medium text-primary">
                    <button
                      type="button"
                      data-dashboard-navigate
                      className="flex items-center gap-2 hover:underline"
                      onClick={() => {
                        closeThreadPopout(scopeThreadRef(pinned.environmentId, pinned.id));
                        setMaximized(false);
                        setPanel(
                          selectPanelThread(panel, workspaceKey(pinned.environmentId, pinned.id)),
                        );
                      }}
                    >
                      <T>Open full conversation</T>
                      <PanelRightIcon className="size-3.5" />
                    </button>
                    {sections.has("activity") && (
                      <button
                        type="button"
                        data-dashboard-navigate
                        className="hover:underline"
                        onClick={() => setSection("activity")}
                      >
                        <T>Questions & history</T>
                      </button>
                    )}
                  </div>
                </details>
              )}
              <ProjectNavigation
                section={section}
                onThreads={() => {
                  setSection(null);
                  setHistory(false);
                }}
                sections={sections}
                details={sectionDetails}
                onSection={setSection}
                onOrganize={
                  organized && organizer && !organizing
                    ? () => {
                        setSection(null);
                        setOrganizing(true);
                      }
                    : undefined
                }
                onHistory={() => {
                  setSection(null);
                  setHistory(true);
                  setFilter("all");
                  setSearch("");
                  setAttention(false);
                }}
              />
              <div className="flex h-12 shrink-0 items-center gap-1 pr-2 pl-4 has-[[data-section-back]]:pl-2">
                {section ? (
                  <ControlHeading
                    section={section}
                    host={devices.get(member.environmentId) ?? selected.host}
                    onBack={() => setSection(null)}
                  />
                ) : (
                  <>
                    <h2 className="mr-auto shrink-0 text-sm font-medium">
                      {viewingHistory ? gt`Settled threads` : gt`Active threads`}
                    </h2>
                    {(remaining.length > 0 || filtering || !!search || viewingHistory) && (
                      <>
                        <label className="flex h-7 w-40 min-w-0 shrink items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground hover:bg-muted/60 focus-within:bg-muted/60 focus-within:ring-1 focus-within:ring-ring focus-within:ring-inset">
                          <SearchIcon className="size-3.5 shrink-0" />
                          <input
                            type="search"
                            className="w-full min-w-0 bg-transparent text-foreground outline-none placeholder:text-muted-foreground"
                            placeholder={gt`Find a thread`}
                            aria-label={gt`Find a thread`}
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                          />
                        </label>
                        <Menu>
                          <MenuTrigger
                            render={
                              <Button
                                type="button"
                                size="icon-sm"
                                variant="ghost-muted"
                                aria-label={gt`Filter and sort`}
                              />
                            }
                          >
                            <ListFilterIcon />
                          </MenuTrigger>
                          <MenuPopup align="end">
                            <MenuGroup>
                              <MenuGroupLabel>
                                <T>Status</T>
                              </MenuGroupLabel>
                              <MenuRadioGroup
                                value={attention ? "" : filter}
                                onValueChange={(value) => {
                                  setAttention(false);
                                  setHistory(false);
                                  setFilter(Schema.decodeUnknownSync(dashboardStatus)(value));
                                }}
                              >
                                {(Object.keys(labels) as (keyof typeof labels)[]).map((key) => {
                                  const count = matchesDevice.filter((t) =>
                                    matchesStatus(t, key),
                                  ).length;
                                  if (!count && key !== "all" && key !== filter) return null;
                                  return (
                                    <MenuRadioItem key={key} value={key}>
                                      <span className="flex">
                                        {labels[key]}
                                        {count > 0 && <MenuItemDetail>{count}</MenuItemDetail>}
                                      </span>
                                    </MenuRadioItem>
                                  );
                                })}
                              </MenuRadioGroup>
                            </MenuGroup>
                            {(devices.size > 1 || device) && (
                              <>
                                <MenuSeparator />
                                <MenuGroup>
                                  <MenuGroupLabel>
                                    <T>Device</T>
                                  </MenuGroupLabel>
                                  <MenuRadioGroup value={device} onValueChange={setDevice}>
                                    <MenuRadioItem value="">
                                      <T>All devices</T>
                                    </MenuRadioItem>
                                    {[...devices].map(([id, host]) => (
                                      <MenuRadioItem key={id} value={id}>
                                        {host}
                                      </MenuRadioItem>
                                    ))}
                                    {device && ![...devices.keys()].some((id) => id === device) && (
                                      <MenuRadioItem value={device}>
                                        <T>Unavailable device</T>
                                      </MenuRadioItem>
                                    )}
                                  </MenuRadioGroup>
                                </MenuGroup>
                              </>
                            )}
                            <MenuSeparator />
                            <MenuGroup>
                              <MenuGroupLabel>
                                <T>Sort</T>
                              </MenuGroupLabel>
                              <MenuRadioGroup
                                value={order}
                                onValueChange={(value) =>
                                  setOrder(Schema.decodeUnknownSync(dashboardOrder)(value))
                                }
                              >
                                <MenuRadioItem value="recent">
                                  <T>Recent first</T>
                                </MenuRadioItem>
                                <MenuRadioItem value="oldest">
                                  <T>Oldest first</T>
                                </MenuRadioItem>
                                <MenuRadioItem value="title">
                                  <T>Title</T>
                                </MenuRadioItem>
                              </MenuRadioGroup>
                            </MenuGroup>
                          </MenuPopup>
                        </Menu>
                      </>
                    )}
                  </>
                )}
              </div>
              <ControlPane active={section === "settings"} preload>
                <PaneStack>
                  {readable.has(member.environmentId) && (
                    <ProjectHostControls
                      key={member.physicalProjectKey}
                      workspace={selected}
                      online={online}
                      record={registration?._tag === "Success" ? registration.value : undefined}
                      enabled={
                        operate &&
                        writable &&
                        config?.environment.capabilities.projectIndependent === true
                      }
                      selected={current ? scopeThreadRef(current.environmentId, current.id) : null}
                      open={(id) => {
                        setMaximized(false);
                        setPanel(selectPanelThread(panel, workspaceKey(member.environmentId, id)));
                      }}
                    />
                  )}
                  {writable && topicApprovals && (
                    <PaneGroup label={gt`Agent access`}>
                      {topicApprovals && (
                        <PaneRow
                          title={gt`Topic approvals`}
                          description={
                            topicApprovals.length ? (
                              <T>
                                Codex can manage topics using saved approvals. You still approve
                                each plan. File permissions stay unchanged.
                              </T>
                            ) : (
                              <T>
                                No saved topic approvals. Choose “Always allow in this project” when
                                Codex requests topic access to remember your choice.
                              </T>
                            )
                          }
                          control={
                            topicApprovals.length > 0 && (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={!online}
                                onClick={() =>
                                  void updateSettings({
                                    environmentId: member.environmentId,
                                    input: {
                                      patch: { revokeCodexMcpToolApprovals: topicApprovals },
                                    },
                                  })
                                }
                              >
                                <T>Revoke topic approvals</T>
                              </Button>
                            )
                          }
                        />
                      )}
                    </PaneGroup>
                  )}
                  {(parent || canEdit || ownable) && (
                    <PaneGroup label={gt`Workspaces`}>
                      {(parent || canEdit) && (
                        <PaneRow
                          title={gt`Project home`}
                          description={
                            parent
                              ? gt`This workspace belongs to ${{ project: parent.name }}. Manage its workspaces there.`
                              : enrollment
                                ? gt`${plural({ count: enrollment.members.length }, { one: part`This is the home of ${{ count: enrollment.members.length }} other workspace.`, other: part`This is the home of ${{ count: enrollment.members.length }} other workspaces.` })}`
                                : gt`Show workspaces from this and other devices together in this dashboard.`
                          }
                          control={
                            <>
                              {parent && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() =>
                                    void navigate({
                                      to: "/dashboard/$environmentId/$projectId",
                                      params: {
                                        environmentId: parent.member.environmentId,
                                        projectId: parent.member.id,
                                      },
                                    })
                                  }
                                >
                                  <T>Open project home</T>
                                </Button>
                              )}
                              {canEdit && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  aria-expanded={editing}
                                  onClick={() => setEditing(!editing)}
                                >
                                  {enrollment ? gt`Manage workspaces` : gt`Set project home`}
                                </Button>
                              )}
                            </>
                          }
                        >
                          {editing && canEdit && (
                            <DashboardMembers
                              home={selected}
                              options={options
                                .filter((o) => readable.has(o.member.environmentId))
                                .map((o) => ({
                                  ...o,
                                  supported:
                                    o.supported &&
                                    connected.includes(o.member.environmentId) &&
                                    !configs
                                      .get(o.member.environmentId)
                                      ?.settings.dashboardDirectory?.projects.some(
                                        (p) => p.homeProjectId === o.member.id,
                                      ),
                                }))}
                              directory={directory}
                              close={() => setEditing(false)}
                            />
                          )}
                        </PaneRow>
                      )}
                      {ownable && config && (
                        <ProjectOwnershipPanel
                          key={JSON.stringify([
                            directory?.revision,
                            online,
                            [...connected].sort(),
                            [...readable].sort(),
                          ])}
                          workspace={selected}
                          options={options.filter((o) => readable.has(o.member.environmentId))}
                          live={config.environment.capabilities.projectLiveSync === true}
                          livePeers={
                            new Set(
                              options
                                .filter(
                                  (o) =>
                                    configs.get(o.member.environmentId)?.environment.capabilities
                                      .projectLiveSync,
                                )
                                .map((o) => o.member.environmentId),
                            )
                          }
                          independent={
                            config.environment.capabilities.independentOrchestration === true
                          }
                          peers={options.filter(
                            (o) =>
                              o.member.environmentId !== member.environmentId &&
                              readable.has(o.member.environmentId) &&
                              connected.includes(o.member.environmentId) &&
                              configs.get(o.member.environmentId)?.environment.capabilities
                                .independentOrchestration === true,
                          )}
                          directory={directory}
                          writable={operate && writable}
                          online={online}
                        />
                      )}
                    </PaneGroup>
                  )}
                  {limitable && (
                    <PaneDisclosure
                      label={gt`Advanced`}
                      open={advanced}
                      onToggle={(e) => setAdvanced(e.currentTarget.open)}
                    >
                      <div className="text-foreground">
                        <ProjectPermissions
                          key={workspaceKey(member.environmentId, limitable.state.logicalId)}
                          state={limitable.state}
                          primary={limitable.primary}
                          host={devices.get(member.environmentId) ?? selected.host}
                        />
                      </div>
                    </PaneDisclosure>
                  )}
                </PaneStack>
              </ControlPane>
              {listed && (canNarrowAttention || filtering) && (
                <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-4 pb-2">
                  {(canNarrowAttention || attention) && (
                    <Button
                      type="button"
                      size="xs"
                      variant={attention ? "secondary" : "warning-outline"}
                      aria-pressed={attention}
                      onClick={() => {
                        setFilter("all");
                        setAttention(!attention);
                      }}
                    >
                      {attention
                        ? gt`Show all threads`
                        : gt`${plural({ count: attentionCount }, { one: part`${{ count: attentionCount }} needs attention`, other: part`${{ count: attentionCount }} need attention` })}`}
                    </Button>
                  )}
                  {filter !== "all" && (
                    <Button
                      type="button"
                      size="xs"
                      variant="secondary"
                      aria-label={gt`Clear status filter`}
                      onClick={() => setFilter("all")}
                    >
                      {labels[filter]}
                      <XIcon />
                    </Button>
                  )}
                  {device && (
                    <Button
                      type="button"
                      size="xs"
                      variant="secondary"
                      aria-label={gt`Clear device filter`}
                      onClick={() => setDevice("")}
                    >
                      {[...devices].find(([id]) => id === device)?.[1] ?? gt`Unavailable device`}
                      <XIcon />
                    </Button>
                  )}
                </div>
              )}
              {listed && detached.length > 0 && (
                <div className="max-h-[40%] shrink-0 overflow-y-auto">
                  {detached.map((w) => (
                    <RemoteAssignment
                      key={workspaceKey(w.environmentId, w.threadId)}
                      worker={w}
                      via={member.environmentId}
                      stale={!snapshot}
                      parentTitle={
                        byKey.get(workspaceKey(member.environmentId, w.topic ?? w.parent))?.title
                      }
                    />
                  ))}
                </div>
              )}
              {ownerHere && (
                <InboxSelection
                  host={ownerHere.registry}
                  row={evidence?.oversight?.find(
                    (r) => workspaceKey(ownerHere.registry, r.id) === panel.keys[panel.index],
                  )}
                  loaded={!!current}
                />
              )}
              {/* Hidden rather than removed, so question checks keep their schedule. */}
              <div hidden={!listed} className="max-h-[45%] shrink-0 overflow-y-auto px-1 pb-1">
                <div role="status">
                  {ownerHere && (
                    <ProjectSignals
                      key={ownerHere.logicalId}
                      state={ownerHere}
                      snapshot={evidence}
                      live={!inbox || !!snapshot}
                      unlisted={unlisted}
                      sections={sections}
                      onSection={setSection}
                      open={openHere}
                    />
                  )}
                </div>
              </div>
              {listed &&
                !viewingHistory &&
                !attention &&
                independent.length > 0 &&
                !search.trim() &&
                filter === "all" && (
                  <section className="max-h-[35%] shrink-0 overflow-auto px-1 pb-2">
                    <h3 className="px-3 py-1 text-xs text-muted-foreground">
                      <T>Independent orchestrators</T>
                    </h3>
                    {independent.map((t) => (
                      <div key={workspaceKey(t.environmentId, t.id)}>{renderThread(t)}</div>
                    ))}
                  </section>
                )}
              {ownerHere && snapshot && sections.has("dependencies") && (
                <ControlPane active={section === "dependencies"}>
                  <ProjectObjectives
                    state={ownerHere}
                    snapshot={snapshot}
                    writable={operate && writable && capabilities?.projectPlanning === true}
                    open={openHere}
                    onPlans={sections.has("plans") ? () => setSection("plans") : undefined}
                  />
                </ControlPane>
              )}
              {ownerHere && sections.has("delegation") && (
                <ControlPane active={section === "delegation"}>
                  <ProjectCapacity
                    metrics={snapshot?.metrics}
                    load={snapshot?.workload}
                    integrations={snapshot?.integrations}
                    state={ownerHere}
                    writable={operate && writable}
                    onAccess={
                      limitable
                        ? () => {
                            setAdvanced(true);
                            setSection("settings");
                          }
                        : undefined
                    }
                  />
                </ControlPane>
              )}
              {sections.has("imports") && (
                <ControlPane active={section === "imports"}>
                  {participants
                    .filter((o) => !device || device === o.member.environmentId)
                    .map(({ member: m }) => (
                      <ImportReview
                        key={workspaceKey(m.environmentId, m.id)}
                        environmentId={m.environmentId}
                        label={(devices.get(m.environmentId) ?? m.environmentId) + " · " + m.title}
                        verified={
                          owner?.registry === m.environmentId &&
                          !!snapshot?.oversight &&
                          !!snapshot.objectives
                        }
                        open={(t) => {
                          closeThreadPopout(scopeThreadRef(t.environmentId, t.id));
                          setMaximized(false);
                          setPanel(selectPanelThread(panel, workspaceKey(t.environmentId, t.id)));
                        }}
                        threads={matchesDevice.filter(
                          (t) => t.environmentId === m.environmentId && t.projectId === m.id,
                        )}
                        states={states}
                      />
                    ))}
                </ControlPane>
              )}
              <div
                hidden={
                  section === "settings" ||
                  section === "dependencies" ||
                  section === "delegation" ||
                  section === "imports"
                }
                className="min-h-0 flex-1"
              >
                {organized ? (
                  <ProjectTopics
                    sections={sections}
                    section={section}
                    onSection={setSection}
                    organizing={organizing}
                    onOrganized={() => setOrganizing(false)}
                    exchangesEnabled={capabilities?.projectExchanges === true}
                    questions={capabilities?.projectQuestions === true}
                    journalEnabled={capabilities?.projectJournal === true}
                    unverified={!!evidence?.workload?.unconfirmed || !!evidence?.workload?.rejected}
                    key={workspaceKey(member.environmentId, organized.logicalId)}
                    state={organized}
                    host={member.environmentId}
                    label={devices.get(member.environmentId) ?? selected.host}
                    writable={organizer}
                    all={allThreads}
                    visible={others}
                    remoteParents={remoteParents}
                    firstStart={(id) => oversight.get(id)?.firstStartedAt}
                    blockers={new Map(evidence?.objectives?.map((o) => [o.id, o.blockers]))}
                    importance={(id) => oversight.get(id)?.importance}
                    band={band}
                    filtered={Boolean(
                      viewingHistory || search.trim() || attention || filter !== "all",
                    )}
                    attention={attentionFor}
                    render={renderThread}
                    empty={emptyList}
                    open={openHere}
                  />
                ) : others.length > 0 ? (
                  <LegendList
                    className="h-full min-h-0 overflow-x-hidden overscroll-y-contain px-1"
                    data={others}
                    extraData={{ devices, connected, workspaces, current, panel }}
                    estimatedItemSize={52}
                    keyExtractor={(t) => workspaceKey(t.environmentId, t.id)}
                    renderItem={({ item }) => renderThread(item)}
                  />
                ) : (
                  emptyList
                )}
              </div>
              {listed && (
                <footer className="flex shrink-0 flex-wrap items-center gap-x-2 border-t px-2 py-1 text-xs text-muted-foreground empty:hidden">
                  {(viewingHistory || settled.length > 0 || remoteHistory > 0) && (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost-muted"
                      aria-pressed={viewingHistory}
                      onClick={() => {
                        setHistory(!viewingHistory);
                        setFilter("all");
                        setSearch("");
                        setAttention(false);
                      }}
                    >
                      {viewingHistory
                        ? gt`Back to active threads`
                        : gt`Settled` + " (" + (settled.length + remoteHistory) + ")"}
                    </Button>
                  )}
                  <OlderHistory
                    query={search}
                    projects={participants
                      .filter(
                        (o) =>
                          connected.includes(o.member.environmentId) &&
                          (!device || device === o.member.environmentId),
                      )
                      .map((o) => o.member)}
                    threads={matchesDevice}
                    expanded={viewingHistory || !!search.trim() || !!current}
                  />
                  {organization && (!owner || participants.length > 1) && (
                    <span className="px-2 py-1">
                      <T>Attention is verified on the project owner only.</T>
                    </span>
                  )}
                </footer>
              )}
            </section>
          </div>
        </div>
        {current && (
          <DashboardThreadPanel
            threadRef={scopeThreadRef(current.environmentId, current.id)}
            title={current.title}
            status={
              connected.includes(current.environmentId)
                ? states.get(current) === "settled"
                  ? gt`Settled`
                  : labels[dashboardActivity(current)]
                : gt`Offline`
            }
            host={devices.get(current.environmentId) ?? current.environmentId}
            back={visit(-1)}
            forward={visit(1)}
            maximized={expanded}
            onMaximize={() => setMaximized(!expanded)}
            onClose={() => closePanel(panel)}
          />
        )}
      </div>
    </SidebarInset>
  );
}
