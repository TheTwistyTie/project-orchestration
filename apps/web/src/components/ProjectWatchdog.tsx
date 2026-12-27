import { useAtomValue } from "@effect/atom-react";
import { useEffect, useRef } from "react";
import {
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  type EnvironmentId,
  type ProjectId,
} from "@t3tools/contracts";
import { useProjects, useServerConfigs } from "../state/entities";
import { usePrimaryEnvironmentId, useConnectedEnvironmentIds } from "../state/environments";
import { useEnvironmentScope } from "../state/session";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { useProjectInbox } from "./ProjectInbox";
import { toastManager } from "./ui/toast";
import { getClientSettings } from "../hooks/useSettings";
import { hasDesktopNotifications } from "../threadNotifications";
import { useGT } from "gt-react";

export function ProjectWatchdog() {
  const host = usePrimaryEnvironmentId();
  const configs = useServerConfigs();
  const projects = useProjects();
  const connected = useConnectedEnvironmentIds();
  const write = useEnvironmentScope(host, AuthSettingsWriteScope);
  const operate = useEnvironmentScope(host, AuthOrchestrationOperateScope);
  if (
    !host ||
    !connected.includes(host) ||
    !configs.get(host)?.environment.capabilities.pilotProjectDefaults ||
    !operate ||
    !write
  )
    return null;
  return projects
    .filter((p) => p.environmentId === host && !p.archivedAt && !p.isScratch)
    .map((p) => <Monitor key={p.id} host={host} id={p.id} title={p.title} />);
}
function Monitor({ host, id, title }: { host: EnvironmentId; id: ProjectId; title: string }) {
  const gt = useGT();
  const registration = useAtomValue(
    serverEnvironment.ownershipLive({ environmentId: host, input: { projectId: id } }),
  );
  const state = registration._tag === "Success" ? registration.value : null;
  const health = useProjectInbox(
    state?.owner === id &&
      state.registry === host &&
      !state.pending &&
      state.plans?.some((p) => p.approval)
      ? state
      : null,
  )?.value?.health;
  const change = useAtomCommand(serverEnvironment.projectPlan, { reportFailure: false });
  const sent = useRef("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize host alerts with desktop notifications and the recovery command.
  useEffect(() => {
    const key = health?.alert;
    if (!state || !key) return;
    const token = key + (health.recover ? "-attempt" : "-blocked");
    if (sent.current === token) return;
    sent.current = token;
    const message = health.recover
      ? gt`Work stopped. Checking unfinished assignments.`
      : gt`Progress stopped. Review the project for blockers.`;
    const settings = getClientSettings();
    const notify = (message: string, type: "warning" | "error") => {
      if (settings.inAppNotificationsEnabled)
        toastManager.add({ type, title, description: message });
      if (
        hasDesktopNotifications(settings.notificationMode) &&
        typeof Notification !== "undefined" &&
        Notification.permission === "granted"
      ) {
        try {
          const notification = new Notification(title, {
            body: message,
            tag: token,
            requireInteraction: true,
          });
          notification.onclick = () => window.focus();
        } catch {
          /* The dashboard keeps the warning visible. */
        }
      }
    };
    if (!health.recover) notify(message, "warning");
    if (health.recover)
      void change({
        environmentId: host,
        input: {
          registry: host,
          projectId: id,
          logicalId: state.logicalId,
          revision: state.revision,
          operation: { type: "reconcile", key },
        },
      })
        .catch(() => null)
        .then((result) => {
          if (result?._tag !== "Success")
            notify(gt`Automatic recovery failed. Check the orchestrator.`, "error");
        });
  }, [health, state, title, change, host, id, gt]);
  return null;
}
