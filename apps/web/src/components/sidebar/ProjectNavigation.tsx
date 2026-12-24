import { useAtomSet } from "@effect/atom-react";
import { peerLinkHealth } from "@t3tools/client-runtime/state/peerLinks";
import * as DateTime from "effect/DateTime";
import { useNowMinute } from "../../hooks/useNowMinute";
import { addEnvironmentPrefillAtom } from "../../state/linkedThreadView";
import { peerLinkEnvironment, usePeerLinkHosts } from "../../state/peerLinks";
import { useEnvironmentQuery } from "../../state/query";
import { accessConfig } from "../auth/ConnectAgentSurface";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import * as Schema from "effect/Schema";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { dashboardActivity, needsAttention, workspaceKey } from "../../projectDashboard";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  ChevronDownIcon,
  ClockIcon,
  FolderIcon,
  InboxIcon,
  ArrowUpIcon,
  ArrowDownIcon,
  MonitorIcon,
  RefreshCwIcon,
  PlusIcon,
  Settings2Icon,
  StarIcon,
  FlaskConicalIcon,
} from "lucide-react";
import { useState } from "react";
import type { SidebarProjectSnapshot as Group } from "../../sidebarProjectGrouping";
import { useConnectionDiagnosis } from "../settings/ConnectionDiagnosisDetails";
import {
  useEnvironment,
  usePrimaryEnvironmentId,
  type EnvironmentPresentation,
  useConnectedEnvironmentIds,
} from "../../state/environments";
import { readThreadVisits } from "../recentThreads/recentThreadVisitsStore";

const favoriteOrderSchema = Schema.Array(Schema.String);
interface Props {
  groups: readonly Group[];
  threads: readonly EnvironmentThreadShell[];
  labels: ReadonlyMap<EnvironmentId, string>;
  excluded: ReadonlySet<EnvironmentId>;
  changeFilter: (ids: ReadonlySet<EnvironmentId>) => void;
  onProject: (g: Group) => void;
  onSettings: (g: Group) => void;
  onAdd: () => void;
  onPin: (g: Group) => void;
  canPin: (g: Group) => boolean;
  onThread: (ref: ScopedThreadRef) => void;

  onLab: () => void;
}

function DeviceStatus({ id }: { id: EnvironmentId }) {
  const environment = useEnvironment(id);
  if (!environment) return <T>Unknown</T>;
  return <ConnectionStatus environment={environment} />;
}

function ConnectionStatus({ environment }: { environment: EnvironmentPresentation }) {
  const gt = useGT();
  const { diagnosis, state } = useConnectionDiagnosis(environment);
  const { connection, entry } = environment;
  const reason = state.lastFailure?.reason;
  const reachedHost =
    diagnosis?.hops.some((h) => h.hop === "tunnel" && h.result === "ok") &&
    diagnosis?.hops.some((h) => h.hop === "server" && h.result === "failed");
  const label = !entry.enabled
    ? gt`Off`
    : connection.phase === "offline"
      ? gt`Offline`
      : connection.awaitingApproval
        ? gt`Awaiting approval`
        : reason === "authentication"
          ? gt`Authentication required`
          : reason === "permission"
            ? gt`Access denied`
            : connection.phase === "unsupported"
              ? gt`Update required`
              : reachedHost
                ? gt`Host reachable, T3 unavailable`
                : connection.phase === "reconnecting"
                  ? gt`Reconnecting`
                  : connection.phase === "connecting"
                    ? gt`Connecting`
                    : gt`Unknown`;
  return (
    <SharedTooltipTrigger render={<span />} label={diagnosis?.headline ?? label}>
      {label}
    </SharedTooltipTrigger>
  );
}

export function ProjectNavigation(p: Props) {
  const gt = useGT();
  const params = useParams({ strict: false });
  const [inbox, setInbox] = useState(false);
  const connected = useConnectedEnvironmentIds();
  const primary = usePrimaryEnvironmentId();
  const canList = usePeerLinkHosts().some((host) => host.environmentId === primary);
  const peers = useEnvironmentQuery(
    primary && canList ? peerLinkEnvironment.list({ environmentId: primary, input: {} }) : null,
  );
  const links = peers.data?.links ?? [];
  const now = useNowMinute();
  const m = useMessages();
  const navigate = useNavigate();
  const setPrefill = useAtomSet(addEnvironmentPrefillAtom);
  const agentStatus = (id: EnvironmentId) => {
    const link = links.find((item) => item.environmentId === id);
    if (!link) return null;
    const health = peerLinkHealth(link, DateTime.makeUnsafe(now));
    const state = peers.error
      ? gt`Unknown`
      : health.kind === "reachable"
        ? gt`Online`
        : health.kind === "expired"
          ? gt`Expired`
          : health.kind === "failing"
            ? gt`Error`
            : gt`Offline`;
    return (
      <span className="block text-xs text-muted-foreground">
        {gt`Agent link · ${{ state }} · ${{ access: m(accessConfig[link.access].label) }}`}
      </span>
    );
  };
  const active = p.threads.filter((t) => !t.archivedAt);
  const pending = active.filter(needsAttention);
  const [limit, setLimit] = useLocalStorage("t3:dashboard:recent-limit", 5, Schema.Number);
  const [collapsed, setCollapsed] = useLocalStorage(
    "t3:dashboard:recent-collapsed",
    false,
    Schema.Boolean,
  );
  const [order, setOrder] = useLocalStorage<readonly string[], readonly string[]>(
    "t3:dashboard:favorite-order",
    [],
    favoriteOrderSchema,
  );
  const index = new Map(order.map((key, i) => [key, i]));
  const pinned = p.groups
    .filter((g) => g.pinned && !g.archived && !g.isScratch)
    .sort((a, b) => (index.get(a.projectKey) ?? Infinity) - (index.get(b.projectKey) ?? Infinity));
  const shift = (from: number, delta: number) => {
    const keys = pinned.map((g) => g.projectKey);
    const [moving] = keys.splice(from, 1);
    if (moving) {
      keys.splice(from + delta, 0, moving);
      setOrder(keys);
    }
  };
  const counts = new Map<string, { running: number; attention: number }>();
  const running = new Map<EnvironmentId, number>();
  for (const t of active) {
    const id = workspaceKey(t.environmentId, t.projectId);
    const count = counts.get(id) ?? { running: 0, attention: 0 };
    if (
      dashboardActivity(t) === "working" &&
      !t.remoteWorking &&
      connected.includes(t.environmentId)
    ) {
      count.running += 1 + (t.runningSubagentCount ?? 0);
      running.set(
        t.environmentId,
        (running.get(t.environmentId) ?? 0) + 1 + (t.runningSubagentCount ?? 0),
      );
    }
    if (needsAttention(t)) count.attention++;
    counts.set(id, count);
  }
  const categories = [
    { label: gt`Approvals`, items: pending.filter((t) => t.hasPendingApprovals) },
    {
      label: gt`Questions & plans`,
      items: pending.filter((t) => t.hasPendingUserInput || t.hasActionableProposedPlan),
    },
    {
      label: gt`Blockers`,
      items: pending.filter(
        (t) =>
          t.blockedOnThreadWait || t.runtime?.status === "failed" || t.handoff?.state === "failed",
      ),
    },
  ];
  const partial = [...p.labels.keys()].some((id) => !p.excluded.has(id) && !connected.includes(id));
  const byKey = new Map(
    active.map((t) => [scopedThreadKey(scopeThreadRef(t.environmentId, t.id)), t]),
  );
  const recent = readThreadVisits()
    .flatMap((k) => byKey.get(k) ?? [])
    .slice(0, limit);
  const projects = p.groups.filter((g) => !g.archived && !g.isScratch);
  const row = (t: EnvironmentThreadShell) => {
    const ref = scopeThreadRef(t.environmentId, t.id);
    return (
      <button
        type="button"
        key={scopedThreadKey(ref)}
        onClick={() => p.onThread(ref)}
        className="block w-full rounded-md px-2 py-1.5 text-left hover:bg-muted"
      >
        <span className="block truncate text-sm">{t.title}</span>
        <span className="block truncate text-xs text-muted-foreground">
          {p.labels.get(t.environmentId) ?? t.environmentId}
          {t.hasPendingApprovals
            ? gt` · Approval`
            : t.hasPendingUserInput
              ? gt` · Question`
              : t.hasActionableProposedPlan
                ? gt` · Plan`
                : ""}
        </span>
      </button>
    );
  };
  const groupRow = (g: Group) => {
    const position = pinned.indexOf(g);
    const stats = g.memberProjects.map((m) => counts.get(workspaceKey(m.environmentId, m.id)));
    const working = stats.reduce((n, t) => n + (t?.running ?? 0), 0);
    const attention = stats.reduce((n, t) => n + (t?.attention ?? 0), 0);
    const offline = g.memberProjects.some((m) => !connected.includes(m.environmentId));
    const selected = g.memberProjects.some(
      (m) => m.environmentId === params.environmentId && m.id === params.projectId,
    );
    return (
      <div
        key={g.projectKey}
        data-active={selected}
        className="group/project flex items-center rounded-md px-1 hover:bg-muted data-[active=true]:bg-muted"
      >
        <button
          type="button"
          aria-current={selected ? "page" : undefined}
          className="flex min-w-0 flex-1 items-center gap-2 py-2 pl-1 text-left text-sm"
          onClick={() => p.onProject(g)}
        >
          <FolderIcon className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0">
            <span className="block truncate">{g.displayName}</span>
            <span className="block truncate text-xs text-muted-foreground">
              {[
                ...new Set(g.memberProjects.map((m) => m.environmentLabel ?? m.environmentId)),
              ].join(" · ")}{" "}
              · {offline ? gt`Partial` : gt`${{ working }} active`}
              {attention > 0 && gt` · ${{ attention }} need attention`}
            </span>
          </span>
        </button>
        <div className="flex items-center text-muted-foreground opacity-50 focus-within:opacity-100 group-hover/project:opacity-100">
          {position >= 0 && pinned.length > 1 && (
            <>
              <button
                type="button"
                aria-label={gt`Move favorite up`}
                disabled={position === 0}
                onClick={() => shift(position, -1)}
                className="p-1 disabled:opacity-30"
              >
                <ArrowUpIcon className="size-3" />
              </button>
              <button
                type="button"
                aria-label={gt`Move favorite down`}
                disabled={position === pinned.length - 1}
                onClick={() => shift(position, 1)}
                className="p-1 disabled:opacity-30"
              >
                <ArrowDownIcon className="size-3" />
              </button>
            </>
          )}
          {p.canPin(g) && (
            <button
              type="button"
              className="rounded p-1.5 hover:text-foreground"
              aria-label={g.pinned ? gt`Remove from favorites` : gt`Add to favorites`}
              aria-pressed={g.pinned}
              onClick={() => p.onPin(g)}
            >
              <StarIcon className={g.pinned ? "size-3.5 fill-current" : "size-3.5"} />
            </button>
          )}
          <button
            type="button"
            className="rounded p-1.5 hover:text-foreground"
            aria-label={gt`Project settings`}
            onClick={() => p.onSettings(g)}
          >
            <Settings2Icon className="size-3.5" />
          </button>
        </div>
      </div>
    );
  };
  return (
    <nav aria-label={gt`Project navigation`} className="space-y-5 px-2 pb-6 text-sm">
      <div>
        <button
          type="button"
          aria-expanded={inbox}
          className="flex w-full items-center gap-2 rounded-md px-2 py-2 hover:bg-muted"
          onClick={() => setInbox(!inbox)}
        >
          <InboxIcon className="size-4" />
          <T>Global inbox</T>
          <span className="ml-auto text-xs tabular-nums text-muted-foreground">
            {pending.length}
            {partial ? " + ?" : ""}
          </span>
          <ChevronDownIcon className={inbox ? "size-3 rotate-180" : "size-3"} />
        </button>
        {inbox && (
          <div className="ml-3 border-l pl-1">
            {pending.length ? (
              categories
                .filter((category) => category.items.length)
                .map((category) => (
                  <section key={category.label}>
                    <h3 className="px-2 pt-2 text-xs text-muted-foreground">{category.label}</h3>
                    {category.items.map(row)}
                  </section>
                ))
            ) : (
              <p className="p-2 text-xs text-muted-foreground">
                {partial ? gt`Some devices are offline` : gt`No pending requests`}
              </p>
            )}
          </div>
        )}
      </div>
      {projects.some((g) => g.pinned) && (
        <section>
          <h2 className="px-2 pb-1 text-xs font-medium text-muted-foreground">
            <T>Favorites</T>
          </h2>
          {pinned.map(groupRow)}
        </section>
      )}
      <section>
        <div className="flex items-center justify-between pl-2 pr-1 text-xs font-medium text-muted-foreground">
          <h2>
            <Link to="/" className="hover:text-foreground">
              <T>Projects</T> ↗
            </Link>
          </h2>
          <button
            type="button"
            aria-label={gt`Add project`}
            className="rounded p-1.5 hover:bg-muted"
            onClick={p.onAdd}
          >
            <PlusIcon className="size-4" />
          </button>
        </div>
        {projects.filter((g) => !g.pinned).map(groupRow)}
        {!projects.length && (
          <button type="button" className="p-2 text-xs" onClick={p.onAdd}>
            <T>Add a project</T>
          </button>
        )}
      </section>
      {recent.length > 0 && (
        <section>
          <div className="flex items-center justify-between px-2 text-xs text-muted-foreground">
            <button
              type="button"
              aria-expanded={!collapsed}
              onClick={() => setCollapsed(!collapsed)}
              className="flex items-center gap-2 py-1"
            >
              <ClockIcon className="size-3.5" />
              <T>Recent threads</T>
              <ChevronDownIcon className={collapsed ? "size-3" : "size-3 rotate-180"} />
            </button>
            <select
              aria-label={gt`Recent thread limit`}
              className="rounded bg-background"
              value={limit}
              onChange={(e) => setLimit(Number(e.target.value))}
            >
              {[3, 5, 10, 20].map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </div>
          {!collapsed && recent.map(row)}
        </section>
      )}
      <section>
        <h2 className="px-2 pb-1 text-xs font-medium text-muted-foreground">
          <T>Environments</T>
          {canList && (
            <button
              type="button"
              className="float-right hover:text-foreground"
              aria-label={gt`Refresh agent links`}
              disabled={peers.isPending}
              onClick={() => peers.refresh()}
            >
              <RefreshCwIcon className="size-3.5" />
            </button>
          )}
        </h2>
        {[...p.labels].map(([id, label]) => (
          <label key={id} className="flex items-center gap-2 rounded-md px-2 py-2 hover:bg-muted">
            <MonitorIcon className="size-4 shrink-0" />
            <span className="min-w-0 flex-1">
              <span className="block truncate">{label}</span>
              <span className="block text-xs text-muted-foreground">
                {connected.includes(id) ? (
                  gt`Online · ${{ count: running.get(id) ?? 0 }} active`
                ) : (
                  <DeviceStatus id={id} />
                )}
              </span>
              {agentStatus(id)}
            </span>
            <input
              aria-label={label}
              type="checkbox"
              checked={!p.excluded.has(id)}
              disabled={p.labels.size - p.excluded.size === 1 && !p.excluded.has(id)}
              onChange={() => {
                const next = new Set(p.excluded);
                if (!next.delete(id)) next.add(id);
                p.changeFilter(next);
              }}
            />
          </label>
        ))}
        {links
          .filter((link) => !p.labels.has(link.environmentId))
          .map((link) => (
            <button
              type="button"
              key={link.environmentId}
              className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left hover:bg-muted"
              onClick={() => {
                setPrefill({
                  environmentId: link.environmentId,
                  label: link.label,
                  host: link.urls[0] ?? null,
                });
                void navigate({ to: "/settings/connections" });
              }}
            >
              <MonitorIcon className="size-4 shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{link.label}</span>
                {agentStatus(link.environmentId)}
                <span className="block text-xs text-primary">
                  <T>Add to desktop</T>
                </span>
              </span>
              <PlusIcon className="size-4 shrink-0" />
            </button>
          ))}
        {peers.error && (
          <span className="block px-2 text-xs text-muted-foreground">
            <T>Could not refresh agent links</T>
          </span>
        )}
      </section>
      {import.meta.env.DEV && (
        <button
          type="button"
          onClick={p.onLab}
          className="flex w-full items-center gap-2 rounded-md border px-2 py-2 text-xs text-muted-foreground hover:bg-muted"
        >
          <FlaskConicalIcon className="size-4" />
          <T>History & simulation</T>
        </button>
      )}
    </nav>
  );
}
