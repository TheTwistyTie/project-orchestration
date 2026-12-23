import { type DashboardDirectory, type ScopedProjectRef } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { useUpdateEnvironmentSettings } from "../hooks/useSettings";
import { workspaceKey } from "../projectDashboard";
import type { SidebarProjectGroupMember } from "../sidebarProjectGrouping";
import { PaneError } from "./ProjectPane";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";

export type WorkspaceOption = {
  member: SidebarProjectGroupMember;
  host: string;
  name: string;
  supported: boolean;
};
export function DashboardMembers({
  home,
  options,
  directory,
  close,
}: {
  home: WorkspaceOption;
  options: readonly WorkspaceOption[];
  directory: DashboardDirectory | undefined;
  close: () => void;
}) {
  const gt = useGT();
  const save = useUpdateEnvironmentSettings(home.member.environmentId);
  const [before] = useState(directory);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const others = before?.projects.filter((p) => p.homeProjectId !== home.member.id) ?? [];
  const [members, setMembers] = useState<readonly ScopedProjectRef[]>(
    before?.projects.find((p) => p.homeProjectId === home.member.id)?.members ?? [],
  );
  const key = (ref: ScopedProjectRef) => workspaceKey(ref.environmentId, ref.projectId);
  const selected = new Set(members.map(key));
  const reserved = new Set(
    others.flatMap((p) => [
      workspaceKey(home.member.environmentId, p.homeProjectId),
      ...p.members.map(key),
    ]),
  );
  const stale = before?.revision !== directory?.revision;
  const choices = options.filter(
    (o) => o.member.environmentId !== home.member.environmentId || o.member.id !== home.member.id,
  );
  return (
    <section
      aria-label={gt`Project home and workspaces`}
      className="mt-3 grid gap-3 rounded-lg border bg-card p-3 text-xs leading-normal"
    >
      <div>
        <h5 className="text-sm font-medium wrap-anywhere">
          {gt`${{ project: home.name }} on ${{ host: home.host }}`}
        </h5>
        <p className="text-pretty text-muted-foreground">
          <T>
            Choose workspaces to show together. Saving shares membership with clients of this home.
            Threads and permissions stay on their original devices.
          </T>
        </p>
      </div>
      {choices.length > 0 ? (
        <ul className="max-h-60 divide-y divide-border/60 overflow-y-auto border-y border-border/60">
          {choices.map((o) => {
            const ref = { environmentId: o.member.environmentId, projectId: o.member.id };
            const id = key(ref);
            const disabled = pending || !o.supported || reserved.has(id);
            return (
              <li key={id}>
                <label
                  className={
                    disabled
                      ? "flex items-start gap-2.5 py-2 text-muted-foreground"
                      : "flex cursor-pointer items-start gap-2.5 py-2"
                  }
                >
                  <span className="flex h-[1lh] items-center">
                    <Checkbox
                      aria-label={gt`${{ project: o.name }} on ${{ host: o.host }}`}
                      checked={selected.has(id)}
                      disabled={disabled}
                      onCheckedChange={() =>
                        setMembers(
                          selected.has(id)
                            ? members.filter((m) => key(m) !== id)
                            : [...members, ref],
                        )
                      }
                    />
                  </span>
                  <span className="min-w-0 wrap-anywhere">
                    <span className="font-medium">{o.name}</span>{" "}
                    <span className="text-muted-foreground">{o.host}</span>
                    <span className="block text-muted-foreground">
                      {reserved.has(id)
                        ? gt`Already belongs to another project home`
                        : o.member.workspaceRoot}
                    </span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-muted-foreground">
          <T>No other workspaces are available. Add a project or connect a device to group it.</T>
        </p>
      )}
      {members.some(
        (m) =>
          !options.some(
            (o) => o.member.environmentId === m.environmentId && o.member.id === m.projectId,
          ),
      ) && (
        <p>
          <T>Unavailable members will be preserved.</T>
        </p>
      )}
      {(stale || failed) && (
        <PaneError>
          <T>Unable to save this revision. Close and reopen the workspace list to retry.</T>
        </PaneError>
      )}
      <div className="flex flex-wrap gap-1.5">
        <Button
          size="sm"
          disabled={
            pending ||
            stale ||
            reserved.has(workspaceKey(home.member.environmentId, home.member.id))
          }
          onClick={() => {
            setPending(true);
            save(
              {
                dashboardDirectory: {
                  version: 1,
                  revision: (before?.revision ?? 0) + 1,
                  projects: [...others, { homeProjectId: home.member.id, members }],
                },
              },
              {
                onSaved: close,
                onFailed: () => {
                  setPending(false);
                  setFailed(true);
                },
              },
            );
          }}
        >
          {pending ? gt`Saving…` : gt`Confirm home and workspaces`}
        </Button>
        <Button size="sm" variant="ghost-muted" onClick={close}>
          <T>Cancel</T>
        </Button>
      </div>
    </section>
  );
}
