import type { EnvironmentId, ProjectQueueSnapshot } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { MonitorIcon, ChevronRightIcon } from "lucide-react";
import { useGT } from "gt-react";
import { useLinkedThreadOpener } from "../state/linkedThreadView";

export function RemoteAssignment({
  worker,
  via,
  parentTitle,
  stale,
}: {
  worker: NonNullable<ProjectQueueSnapshot["remoteWorkers"]>[number];
  via: EnvironmentId;
  parentTitle: string | undefined;
  stale: boolean;
}) {
  const gt = useGT();
  const opener = useLinkedThreadOpener(scopeThreadRef(via, worker.parent), worker, worker.title);
  const labels: Record<string, string> = {
    pending: gt`Queued`,
    running: gt`Working`,
    waiting: gt`Waiting`,
    failed: gt`Failed`,
    interrupted: gt`Interrupted`,
    cancelled: gt`Cancelled`,
    completed: gt`Completed`,
    idle: gt`Idle`,
  };
  return (
    <button
      type="button"
      disabled={!opener}
      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-start text-sm hover:bg-muted"
      onClick={() => opener?.open("panel")}
    >
      <MonitorIcon className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{worker.title}</span>
        <span className="block truncate text-xs text-muted-foreground">
          {[worker.label, parentTitle, opener?.mode === "linked" ? gt`Linked preview` : null]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </span>
      <span className="text-xs text-muted-foreground">
        {stale ? gt`Last known` + " · " : null}
        {labels[worker.status] ?? worker.status}
      </span>
      <ChevronRightIcon className="size-4 shrink-0" />
    </button>
  );
}
