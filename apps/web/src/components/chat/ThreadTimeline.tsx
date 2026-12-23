import { ActivityDecisions } from "./CoordinatorActivity";
import type { OrchestrationV2RuntimeRequest } from "@t3tools/contracts";
import {
  directConversationRows,
  operationalRows,
  type ConversationSource,
  type ActivityGroup,
} from "../../projectConversation";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { type ComponentProps, useLayoutEffect } from "react";
import { useIncrementalTimelineEntries } from "../../hooks/useIncrementalTimelineEntries";
import type { TimelineEntriesInput, TimelineEntry } from "../../session-logic";
import { useTimelineVisibleTurnItems } from "../../state/entities";
import {
  peekRememberedThreadTimeline,
  rememberReadyThreadTimeline,
  resolveThreadSwitchTimeline,
  timelineHasEphemeralPreviewUrls,
} from "../ChatView.logic";
import { MessagesTimeline } from "./MessagesTimeline";

/**
 * The timeline with the streamed text. ChatView reads the thread through its quiet
 * atoms, which hold through text deltas; this reads the live turn items, so a
 * reasoning delta re-renders the timeline without re-rendering ChatView. Streamed
 * assistant text reaches only its own row, through useAssistantMessageText.
 */
export function ThreadTimeline({
  coordinator,
  threadDetailRef,
  entriesInput,
  draftEntries,
  activeThreadKey,
  syncing,
  detailLoading,
  ...timelineProps
}: Omit<ComponentProps<typeof MessagesTimeline>, "timelineEntries"> & {
  coordinator?:
    | {
        surface: "direct" | "activity";
        source: ConversationSource;
        group: ActivityGroup;
        requests: readonly OrchestrationV2RuntimeRequest[];
      }
    | undefined;
  /** Null until the thread's detail may load; see resolveThreadDetailRef. */
  threadDetailRef: ScopedThreadRef | null;
  entriesInput: Omit<TimelineEntriesInput, "visibleTurnItems">;
  /** A local draft's optimistic rows; null for a server thread. */
  draftEntries: ReadonlyArray<TimelineEntry> | null;
  activeThreadKey: string | null;
  syncing: boolean;
  detailLoading: boolean;
}) {
  const raw = useTimelineVisibleTurnItems(threadDetailRef);
  const visibleTurnItems =
    coordinator?.surface === "direct"
      ? directConversationRows(raw, coordinator.source)
      : coordinator
        ? operationalRows(raw, coordinator.group)
        : raw;
  const filtered = coordinator !== undefined;
  const cacheKey = filtered ? null : activeThreadKey;
  const remembered = peekRememberedThreadTimeline<ReadonlyArray<TimelineEntry>>(cacheKey);
  const serverEntries = useIncrementalTimelineEntries(
    activeThreadKey,
    {
      ...entriesInput,
      ...(filtered
        ? {
            anchoredMessages: [],
            ...(coordinator.group !== "all" ? { optimisticMessages: [] } : {}),
          }
        : {}),
      visibleTurnItems,
    },
    remembered,
  );
  const entries = draftEntries ?? serverEntries;
  const displayedEntries = filtered
    ? entries
    : resolveThreadSwitchTimeline({
        loading: entries.length === 0 && syncing,
        activeThreadKey,
        nextEntries: entries,
        rememberedForActive: remembered,
      });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stores the committed ready timeline in the module-level cache used during thread switches
  useLayoutEffect(() => {
    if (
      filtered ||
      detailLoading ||
      entries.length === 0 ||
      timelineHasEphemeralPreviewUrls(entries)
    ) {
      return;
    }
    rememberReadyThreadTimeline({ threadKey: activeThreadKey, entries });
  }, [activeThreadKey, detailLoading, entries, filtered]);
  const decisions =
    coordinator?.surface === "activity"
      ? new Map(coordinator.requests.map((request) => [request.id, request]))
      : null;
  return (
    <ActivityDecisions value={decisions}>
      <MessagesTimeline
        {...timelineProps}
        filteredActivity={coordinator?.surface === "activity" && coordinator.group !== "all"}
        syncing={syncing}
        timelineEntries={displayedEntries}
      />
    </ActivityDecisions>
  );
}
