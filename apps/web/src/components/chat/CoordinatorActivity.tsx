import { useAssistantMessageText } from "../../state/entities";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useMessages } from "gt-react";
import type { OrchestrationV2AppThread } from "@t3tools/contracts";
import { runtimeModeConfig } from "./runtimeModeConfig";
import type { ThreadStructureTurnItem } from "@t3tools/client-runtime/state/models";
import { createContext } from "react";
import type { OrchestrationV2RuntimeRequest } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import type { ActivityGroup } from "../../projectConversation";

export const DashboardSlots = createContext<{
  planReview?: React.ReactNode;
  approvals: readonly { thread: ScopedThreadRef; title: string }[];
  queue: HTMLDivElement | null;
  activity: HTMLDivElement | null;
} | null>(null);

function RecentMessage({
  thread,
  item,
}: {
  thread: ScopedThreadRef;
  item: Extract<ThreadStructureTurnItem, { type: "assistant_message" | "user_message" }>;
}) {
  const gt = useGT();
  const streamed = useAssistantMessageText(
    thread,
    item.type === "assistant_message" ? item.id : undefined,
  );
  const text = item.type === "user_message" ? item.text : streamed;
  if (!text?.trim()) return null;
  return (
    <div className="border-l pl-3">
      <strong>{item.type === "assistant_message" ? gt`Orchestrator` : gt`Incoming message`}</strong>
      <p className="line-clamp-2 break-words text-muted-foreground">{text.slice(0, 320)}</p>
    </div>
  );
}

export function CoordinatorPreview({
  items,
  thread,
}: {
  items: readonly ThreadStructureTurnItem[];
  thread: ScopedThreadRef;
}) {
  const recent = [];
  for (let i = items.length - 1; i >= 0 && recent.length < 2; i--) {
    const item = items[i];
    if (item && (item.type === "assistant_message" || item.type === "user_message"))
      recent.push(<RecentMessage key={item.id} item={item} thread={thread} />);
  }
  return <div className="grid gap-2 px-4 py-1 text-xs">{recent}</div>;
}

export function CoordinatorActivity({
  group,
  onChange,
}: {
  group: ActivityGroup;
  onChange: (group: ActivityGroup) => void;
}) {
  const gt = useGT();
  const labels: Record<ActivityGroup, string> = {
    all: gt`All activity`,
    user: gt`User`,
    agents: gt`Agents`,
    tools: gt`Tools`,
    approvals: gt`Approvals and questions`,
    errors: gt`Errors`,
  };
  return (
    <label className="flex shrink-0 flex-wrap items-center gap-3 border-b px-5 py-2 text-xs">
      <span className="font-medium">
        <T>Orchestrator activity</T>
      </span>
      <select
        aria-label={gt`Filter orchestrator activity`}
        className="max-w-48 truncate rounded-md border bg-background px-2 py-1"
        value={group}
        onChange={(e) => onChange(e.currentTarget.value as ActivityGroup)}
      >
        {Object.entries(labels).map(([key, label]) => (
          <option key={key} value={key}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function CoordinatorDecisions({
  requests,
  items,
}: {
  items: readonly ThreadStructureTurnItem[];
  requests: readonly OrchestrationV2RuntimeRequest[];
}) {
  const gt = useGT();
  const decisions = requests.filter((r) => r.decision !== undefined && r.status !== "pending");
  if (!decisions.length) return null;
  const files = new Map(
    items.flatMap((item) =>
      item.type === "approval_request" && item.requestKind === "file-change" && item.prompt
        ? [[item.requestId, item.prompt] as const]
        : [],
    ),
  );
  return (
    <details className="mx-5 mb-1 max-h-28 shrink-0 overflow-auto text-xs text-muted-foreground">
      <summary className="cursor-pointer py-1 hover:text-foreground">
        <T>Approval history</T> · {decisions.length}
      </summary>
      <ul className="space-y-1 pb-1">
        {decisions.map((r) => (
          <li className="flex items-center justify-between gap-2" key={r.id}>
            <span className="truncate">
              {r.kind === "file-change"
                ? (files.get(r.id) ?? gt`File change`)
                : r.kind === "command"
                  ? gt`Command`
                  : gt`Permission request`}
            </span>
            <span className="shrink-0 text-right">
              {decisionLabel(r, gt)}
              {r.deliveryStatus && (
                <span className="block text-muted-foreground">
                  {r.deliveryStatus === "sending"
                    ? gt`Awaiting provider`
                    : r.deliveryStatus === "pending"
                      ? gt`Delivery pending`
                      : r.deliveryStatus === "unconfirmed"
                        ? gt`Delivery unconfirmed`
                        : gt`Handed to agent session`}
                </span>
              )}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

export const ActivityDecisions = createContext<ReadonlyMap<
  string,
  OrchestrationV2RuntimeRequest
> | null>(null);

export function decisionLabel(r: OrchestrationV2RuntimeRequest, gt: ReturnType<typeof useGT>) {
  switch (r.decision) {
    case "decline":
      return gt`Declined`;
    case "cancel":
      return gt`Cancelled`;
    case "acceptAlways":
      return gt`Always allowed`;
    case "acceptForSession":
      return gt`Allowed for session`;
    case "accept":
      return gt`Approved once`;
    default:
      return r.status === "expired" ? gt`Expired` : gt`Approval requested`;
  }
}

export function PermissionHistory({
  history,
}: {
  history: OrchestrationV2AppThread["permissionHistory"];
}) {
  const m = useMessages();
  if (!history?.length) return null;
  return (
    <details className="mx-5 mb-1 max-h-32 shrink-0 overflow-auto text-xs text-muted-foreground">
      <summary className="cursor-pointer py-1 hover:text-foreground">
        <T>Recent permission changes</T>
      </summary>
      <ol>
        {history.toReversed().map((entry) => (
          <li key={entry.id} className="border-t py-1 wrap-anywhere">
            <div>
              {m(runtimeModeConfig[entry.previous].label)} {"\u2192"}{" "}
              {m(runtimeModeConfig[entry.mode].label)}{" "}
              {entry.source === "explicit" ? <T>(explicit)</T> : <T>(host)</T>}
            </div>
            <time dateTime={entry.at}>{new Date(entry.at).toLocaleString()}</time> / {entry.actor} /{" "}
            {entry.device}
          </li>
        ))}
      </ol>
    </details>
  );
}
