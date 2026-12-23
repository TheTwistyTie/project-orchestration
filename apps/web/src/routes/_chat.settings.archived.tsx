import { createFileRoute } from "@tanstack/react-router";

import { ArchivedThreadsPanel } from "../components/settings/ArchivedThreadsPanel";

export const Route = createFileRoute("/_chat/settings/archived")({
  validateSearch: (search: Record<string, unknown>): { archiveKey?: string } =>
    typeof search.archiveKey === "string" ? { archiveKey: search.archiveKey } : {},
  component: ArchivedThreadsPanel,
});
