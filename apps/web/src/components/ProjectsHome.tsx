import { useUiStateStore } from "../uiStateStore";
import { RecycleProject } from "./RecycleProject";
import { OlderHistory } from "./ProjectHistory";
import * as Schema from "effect/Schema";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useState } from "react";
import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ProjectId,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { FolderIcon, StarIcon, PlusIcon, MessageSquareIcon } from "lucide-react";
import { useSidebarProjectGroups } from "../hooks/useSidebarProjectGroups";
import { useScratchProject } from "../hooks/useScratchProject";
import {
  useConnectedEnvironmentIds,
  useEnvironmentIdentities,
  usePrimaryEnvironmentId,
} from "../state/environments";
import { useServerConfigs, useProjects, useVisibleThreadShells } from "../state/entities";
import {
  readEnvironmentScopeDenied,
  useEnvironmentScope,
  useEnvironmentsWithScope,
} from "../state/session";
import { serverEnvironment } from "../state/server";
import { openCommandPalette } from "../commandPaletteBus";
import {
  dashboardActivity,
  needsAttention,
  supportsDashboard,
  workspaceKey,
} from "../projectDashboard";
import { buildThreadRouteParams } from "../threadRoutes";
import { isElectron } from "../env";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { SidebarInset } from "./ui/sidebar";
import { Button } from "./ui/button";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

function TileCover({ seed }: { seed: string }) {
  const hash = Array.from(seed).reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 0);
  const hue = seed === "new" ? 0 : seed === "quick" ? 65 : hash % 360;
  return (
    <span className="project-cover" aria-hidden="true" style={{ filter: `hue-rotate(${hue}deg)` }}>
      <svg viewBox="0 0 400 160" preserveAspectRatio="xMidYMid slice">
        <circle cx="265" cy="53" r="24" fill="var(--color-tile-sun)" />
        {["skyline", "far", "mid", "near", "forest"].map((fill, i) => {
          const points = Array.from({ length: 25 }, (_, n) => {
            const x = n * 18;
            const y =
              72 +
              i * 21 +
              Math.sin(n * 0.5 + i + (hash % 11)) * 13 +
              Math.sin(n * 1.7 + i * 2 + (hash % 37)) * (8 - i) -
              Math.abs(x - 210) * 0.15;
            return x + "," + Math.round(y);
          });
          return (
            <polygon
              key={fill}
              points={"0,160 " + points.join(" ") + " 432,160"}
              fill={`var(--color-tile-${fill})`}
            />
          );
        })}
        {Array.from({ length: 54 }, (_, n) => {
          const x = n * 7.8;
          const base = 162 - Math.abs(x - 202) * 0.1;
          const size =
            (0.35 + Math.abs(x - 210) / 140) * (0.3 + 0.7 * Math.abs(Math.sin(hash + n * 13)));
          return (
            <path
              key={x}
              fill="var(--color-tile-forest)"
              transform={`translate(${x} ${base}) scale(${size})`}
              d="M0 -37L-5 -23L-2 -24L-7 -13L-3 -15L-9 -3L-1 -5V12H1V-5L9 -3L3 -15L7 -13L2 -24L5 -23Z"
            />
          );
        })}
      </svg>
    </span>
  );
}
function SetupStatus({
  environmentId,
  projectId,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
}) {
  const writable = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const result = useAtomValue(
    serverEnvironment.ownershipLive({ environmentId, input: { projectId } }),
  );
  if (result._tag !== "Success") return <T>Setup unknown</T>;
  const state = result.value;
  if (state?.pending) return <T>Transfer pending</T>;
  if (state?.coordinator?.ready)
    return (
      <>
        {state.reservations?.length ? (
          <>
            <T>Reserved branch history</T> (
            {state.reservations.filter((r) => r.workspace === projectId).length}) ·{" "}
          </>
        ) : null}
        {state.owner === projectId && state.plans?.some((p) => p.status !== "submitted") ? (
          <>
            <T>Pending plans</T> ({state.plans.filter((p) => p.status !== "submitted").length})
            ·{" "}
          </>
        ) : null}
        <T>Coordinator ready</T> · {state.coordinator.modelSelection?.model}
      </>
    );
  if (!writable || !operate) return <T>Setup pending · read only</T>;
  if (state && state.owner !== projectId) return <T>Setup on owner</T>;
  return state?.coordinator ? <T>Resume setup</T> : <T>Set up coordinator</T>;
}

export function ProjectsHome() {
  const gt = useGT();
  const excluded = new Set(useUiStateStore((s) => s.sidebarExcludedEnvironmentIds));
  const groups = useSidebarProjectGroups(excluded);
  const projects = useProjects();
  const threads = useVisibleThreadShells();
  const devices = useEnvironmentIdentities().filter((d) => !excluded.has(d.environmentId));
  const primary = usePrimaryEnvironmentId();
  const connected = useConnectedEnvironmentIds();
  const configs = useServerConfigs();
  const read = useEnvironmentsWithScope(devices, AuthOrchestrationReadScope);
  const operate = useEnvironmentsWithScope(devices, AuthOrchestrationOperateScope);
  const scratch = useScratchProject();
  const [device, setDevice] = useLocalStorage("projects:preferred-host:v1", "", Schema.String);
  const [compact, density] = useLocalStorage("projects:compact:v1", false, Schema.Boolean);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(24);
  const target = device
    ? (devices.find((d) => d.environmentId === device)?.environmentId ?? null)
    : primary && !excluded.has(primary)
      ? primary
      : (devices[0]?.environmentId ?? null);
  const ready =
    target &&
    devices.some((d) => d.environmentId === target) &&
    connected.includes(target) &&
    operate.has(target) &&
    scratch.scratchWorkspaceRootFor(target);
  const names = new Map(devices.map((e) => [e.environmentId, e.label]));
  const term = query.trim().toLowerCase();
  const matches = (s: string) => s.toLowerCase().includes(term);
  const roots = new Set(
    projects.filter((p) => p.isScratch).map((p) => workspaceKey(p.environmentId, p.id)),
  );
  const stats = new Map<string, { running: number; attention: number; recent: string }>();
  const quick = [];
  const scratchThreads = [];
  for (const t of threads) {
    if (t.archivedAt || !read.has(t.environmentId)) continue;
    const key = workspaceKey(t.environmentId, t.projectId);
    if (roots.has(key)) {
      scratchThreads.push(t);
      if (matches(t.title + " " + names.get(t.environmentId))) quick.push(t);
      continue;
    }
    const row = stats.get(key) ?? { running: 0, attention: 0, recent: "" };
    if (t.updatedAt > row.recent) row.recent = t.updatedAt;
    if (
      dashboardActivity(t) === "working" &&
      !t.remoteWorking &&
      connected.includes(t.environmentId)
    )
      row.running++;
    if (needsAttention(t)) row.attention++;
    stats.set(key, row);
  }
  const rows = groups
    .flatMap((g) => {
      if (g.archived || g.isScratch) return [];
      const members = g.memberProjects.filter(
        (m) =>
          !m.archivedAt &&
          !m.isScratch &&
          (read.has(m.environmentId) ||
            (!connected.includes(m.environmentId) &&
              !readEnvironmentScopeDenied(m.environmentId, AuthOrchestrationReadScope))),
      );
      if (
        !members.length ||
        !matches([g.displayName, ...members.map((m) => m.environmentLabel)].join(" "))
      )
        return [];
      const recent =
        members
          .map((m) => stats.get(workspaceKey(m.environmentId, m.id))?.recent ?? "")
          .sort()
          .at(-1) ?? "";
      return [{ g, members, recent }];
    })
    .sort(
      (a, b) =>
        Number(b.g.pinned) - Number(a.g.pinned) ||
        b.recent.localeCompare(a.recent) ||
        a.g.displayName.localeCompare(b.g.displayName),
    );
  return (
    <SidebarInset
      {...workspaceAreaProps("home", 1, gt`Projects`)}
      role="main"
      className="h-dvh min-h-0 overflow-hidden"
    >
      <WorkspacePageHeader electron={isElectron} />
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
        <div className="mx-auto grid max-w-6xl gap-6 px-8 py-10">
          <header className="flex flex-wrap items-center justify-between gap-3">
            <h1 className="text-3xl font-semibold tracking-tight">
              <T>Projects</T>
            </h1>
            <button
              className="project-action"
              aria-pressed={compact}
              onClick={() => density(!compact)}
            >
              <T>Compact tiles</T>
            </button>
            <input
              type="search"
              aria-label={gt`Search projects and quick threads`}
              placeholder={gt`Search projects and quick threads`}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setLimit(24);
              }}
              className="min-w-0 w-72 max-w-full rounded-lg border bg-background px-3 py-2 text-sm"
            />
          </header>
          {term && !rows.length && (
            <p className="text-muted-foreground text-sm">
              <T>No matching projects</T>
            </p>
          )}
          <section
            className={
              "project-mosaic" + (compact ? " compact" : "") + (!rows.length ? " empty-grid" : "")
            }
          >
            {rows.slice(0, limit).map(({ g, members }) => (
              <article key={g.projectKey} className="project-tile">
                <TileCover seed={g.projectKey} />
                {members.map((m) => {
                  const key = workspaceKey(m.environmentId, m.id);
                  const online = connected.includes(m.environmentId);
                  const caps = configs.get(m.environmentId)?.environment.capabilities;
                  const supported = supportsDashboard(m, caps?.projectDashboard);
                  const count = stats.get(key);
                  const content = (
                    <>
                      <span className="flex min-w-0 items-center gap-2 tile-name">
                        {g.pinned ? (
                          <StarIcon size={16} aria-label={gt`Favorite`} />
                        ) : (
                          <FolderIcon size={16} />
                        )}
                        <strong className="line-clamp-2">{g.displayName}</strong>
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {m.environmentLabel ?? m.environmentId} ·{" "}
                        {!online
                          ? gt`Offline · setup unverified`
                          : !supported
                            ? gt`Dashboard unavailable`
                            : members.length > 1
                              ? gt`Connected · sync unverified`
                              : gt`Connected`}
                      </span>
                      {!online && count && (
                        <span>
                          <T>Last known thread alerts</T> · {count.attention}
                        </span>
                      )}
                      {online && supported && (
                        <span className="text-xs text-muted-foreground">
                          {count?.running ?? 0} <T>running</T> · {count?.attention ?? 0}{" "}
                          <T>thread alerts</T>{" "}
                          {caps?.projectCoordinator && (
                            <>
                              {" "}
                              · <SetupStatus environmentId={m.environmentId} projectId={m.id} />
                            </>
                          )}
                        </span>
                      )}
                    </>
                  );
                  const style = "project-tile-content text-sm";
                  return online && supported ? (
                    <div key={key} className="relative flex min-w-0 flex-1">
                      {m.environmentId === primary &&
                        operate.has(m.environmentId) &&
                        window.desktopBridge?.recycleProject && (
                          <div className="absolute right-2 top-3 z-10">
                            <RecycleProject member={m} compact />
                          </div>
                        )}
                      <Link
                        className="flex min-w-0 flex-1 flex-col hover:bg-muted"
                        to="/dashboard/$environmentId/$projectId"
                        params={{ environmentId: m.environmentId, projectId: m.id }}
                      >
                        <span
                          className={
                            m.environmentId === primary && window.desktopBridge?.recycleProject
                              ? style + " pr-10"
                              : style
                          }
                        >
                          {content}
                        </span>
                      </Link>
                    </div>
                  ) : (
                    <div key={key} className={style}>
                      {content}
                    </div>
                  );
                })}
              </article>
            ))}
            <button
              type="button"
              aria-label={gt`New project`}
              className="project-tile"
              onClick={() => openCommandPalette({ open: "add-project" })}
            >
              <TileCover seed="new" />
              <span className="project-tile-content">
                <span className="tile-name flex items-center gap-2">
                  <PlusIcon size={18} />
                  <T>New project</T>
                </span>
                <span className="text-sm text-muted-foreground">
                  <T>Create a workspace or open a folder</T>
                </span>
              </span>
            </button>
            <article className="project-tile">
              <TileCover seed="quick" />
              <div className="project-tile-content">
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label={gt`Quick thread device`}
                    className="min-w-0 max-w-full rounded-md border bg-background p-2 text-sm"
                    value={target ?? ""}
                    onChange={(e) =>
                      setDevice(
                        devices.find((d) => d.environmentId === e.target.value)?.environmentId ??
                          "",
                      )
                    }
                  >
                    {!devices.some((d) => d.environmentId === target) && (
                      <option value={target ?? ""}>
                        <T>Select device</T>
                      </option>
                    )}
                    {devices.map((d) => (
                      <option key={d.environmentId} value={d.environmentId}>
                        {d.label}
                        {connected.includes(d.environmentId)
                          ? ""
                          : " · " + gt`Offline · setup unverified`}
                      </option>
                    ))}
                  </select>
                  <Button
                    disabled={busy || !ready}
                    variant="outline"
                    onClick={async () => {
                      if (!target || !ready || busy) return;
                      setBusy(true);
                      try {
                        await scratch.startScratchThread(target, true);
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    <MessageSquareIcon size={15} />
                    <T>Quick thread</T>
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  <T>Starts supervised in a scratch workspace without a project coordinator.</T>{" "}
                  <T>Device preference is shared with the project picker.</T>
                  {!ready && <T> Choose a connected device with scratch access.</T>}
                </p>
              </div>
            </article>
          </section>
          {rows.length > limit && (
            <Button variant="outline" onClick={() => setLimit(limit + 24)}>
              <T>More projects</T>
            </Button>
          )}
          <section className="grid gap-2">
            {quick.length > 0 && (
              <h2 className="text-sm font-medium">
                <T>Quick threads</T>
              </h2>
            )}
            <OlderHistory
              query={query}
              projects={projects.filter(
                (p) =>
                  p.isScratch && read.has(p.environmentId) && connected.includes(p.environmentId),
              )}
              threads={scratchThreads}
              expanded
            />
            {quick
              .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
              .map((t) => (
                <Link
                  key={workspaceKey(t.environmentId, t.id)}
                  to="/$environmentId/$threadId"
                  params={buildThreadRouteParams(scopeThreadRef(t.environmentId, t.id))}
                  className="flex justify-between gap-4 rounded-md p-2 text-sm hover:bg-muted"
                >
                  <span className="truncate">{t.title}</span>
                  <span className="text-muted-foreground">{names.get(t.environmentId)}</span>
                </Link>
              ))}
          </section>
        </div>
      </div>
    </SidebarInset>
  );
}
