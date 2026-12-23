import { approvalAttemptId } from "@t3tools/client-runtime/state/thread-requests";
import { randomUUID } from "~/lib/utils";
import { create } from "zustand";
import { type ProviderApprovalDecision, type RuntimeMode } from "@t3tools/contracts";

interface Change {
  mode: RuntimeMode;
  pending: boolean;
}
export const usePermissionChanges = create<ReadonlyMap<string, Change>>(() => new Map());

// Only label an explicit choice when this client observed a successful command.
export async function requestThreadPermission(
  key: string,
  mode: RuntimeMode,
  commit: () => Promise<boolean>,
) {
  const previous = usePermissionChanges.getState().get(key);
  if (previous?.pending) return;
  const change = { mode, pending: true };
  usePermissionChanges.setState((state) => new Map(state).set(key, change), true);
  let saved = false;
  try {
    saved = await commit();
  } finally {
    usePermissionChanges.setState((state) => {
      const next = new Map(state);
      if (saved) next.set(key, { mode, pending: false });
      else if (previous) next.set(key, previous);
      else next.delete(key);
      return next;
    }, true);
  }
}

import type { RuntimeRequestId } from "@t3tools/contracts";
export const useApprovalResponses = create<ReadonlyMap<string, RuntimeRequestId[]>>(
  () => new Map(),
);
export async function respondOnce<T>(key: string, id: RuntimeRequestId, send: () => Promise<T>) {
  const requests = useApprovalResponses.getState().get(key) ?? [];
  if (requests.includes(id)) return;
  useApprovalResponses.setState((state) => new Map(state).set(key, [...requests, id]), true);
  try {
    return await send();
  } finally {
    useApprovalResponses.setState((state) => {
      const next = new Map(state);
      const rest = state.get(key)?.filter((r) => r !== id);
      if (rest?.length) next.set(key, rest);
      else next.delete(key);
      return next;
    }, true);
  }
}

export const approvalAttempt = (
  key: string,
  id: RuntimeRequestId,
  decision: ProviderApprovalDecision,
  feedback?: string,
) => approvalAttemptId(randomUUID, key, id, decision, feedback);
