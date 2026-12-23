import { useAtomMount } from "@effect/atom-react";
import { threadFamilies } from "../state/threads";
import type { ProjectOwnership, ProjectQueueSnapshot, ThreadId } from "@t3tools/contracts";
import { useEffect, useState } from "react";
import { T } from "gt-react";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";

export function useProjectInbox(state: ProjectOwnership | null) {
  const read = useAtomCommand(serverEnvironment.projectQueue, { reportFailure: false });
  const [current, set] = useState<{
    key: string;
    value: ProjectQueueSnapshot | null;
    stale?: ProjectQueueSnapshot | undefined;
  }>();
  const key =
    state && JSON.stringify([state.registry, state.owner, state.logicalId, state.revision]);
  const environmentId = state?.registry,
    projectId = state?.owner,
    logicalId = state?.logicalId,
    revision = state?.revision;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- poll the authorized owner, discard results from a previous registration
  useEffect(() => {
    if (!environmentId || !projectId || !logicalId || revision === undefined || !key) return;
    let disposed = false,
      timer = 0;
    const input = { registry: environmentId, projectId, logicalId, revision };
    const refresh = async () => {
      const result = await read({ environmentId, input }).catch(() => null);
      if (disposed) return;
      set((prev) =>
        result?._tag === "Success"
          ? { key, value: result.value }
          : { key, value: null, stale: prev?.key === key ? (prev.value ?? prev.stale) : undefined },
      );
      timer = window.setTimeout(() => void refresh(), 15000);
    };
    void refresh();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [environmentId, projectId, logicalId, revision, key, read]);
  return current?.key === key ? current : undefined;
}
function Acquire({ host, id }: { host: ProjectOwnership["registry"]; id: ThreadId }) {
  useAtomMount(threadFamilies.mountAtom(host, id, "project-topics"));
  return null;
}
export function InboxSelection({
  host,
  row,
  loaded,
}: {
  host: ProjectOwnership["registry"];
  row: NonNullable<ProjectQueueSnapshot["oversight"]>[number] | undefined;
  loaded: boolean;
}) {
  if (!row) return null;
  return (
    <>
      {!row.archived && <Acquire host={host} id={row.id} />}
      {!loaded && (
        <p role="status" className="px-3 text-xs">
          {row.title} ·{" "}
          {row.archived ? (
            <T>Archived. Open from history.</T>
          ) : (
            <T>Loading thread or unavailable on this device.</T>
          )}
        </p>
      )}
    </>
  );
}
