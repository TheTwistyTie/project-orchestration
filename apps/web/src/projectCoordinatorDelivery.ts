import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import type { CoordinatorFirstSend } from "./components/chat/useComposerSend";

// Keep only a digest and an id, never a second copy of prompt text or attachments.
export function coordinatorReceipt(
  threadId: string,
  message: Parameters<CoordinatorFirstSend>[0]["message"],
  previous: { id: string; fingerprint: string } | null,
  draftFingerprint?: string,
) {
  const { messageId, ...content } = message;
  const fingerprint = bytesToHex(
    sha256(utf8ToBytes(JSON.stringify([threadId, draftFingerprint ?? content]))),
  );
  return previous?.fingerprint === fingerprint ? previous : { id: messageId, fingerprint };
}

// Store a receipt only until the host confirms the outcome. A retry after a
// renderer restart must check the original destination before dispatching.
type ReceiptStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type Destination = { environmentId: string; threadId: string };
export function submissionAttempt(
  editor: string,
  content: unknown,
  freshId: string,
  destination?: Destination,
  storage?: ReceiptStorage,
) {
  const key =
    "t3:pending-send:v1:" + bytesToHex(sha256(utf8ToBytes(JSON.stringify([editor, destination]))));
  const fingerprint = bytesToHex(sha256(utf8ToBytes(JSON.stringify(content))));
  const db = () => storage ?? window.localStorage;
  const read = (): { id: string; fingerprint: string; submittedAt: number } | null => {
    const raw = db().getItem(key);
    if (raw === null) return null;
    const receipt = JSON.parse(raw);
    if (
      typeof receipt?.id !== "string" ||
      !receipt.id ||
      receipt.state !== "unconfirmed" ||
      typeof receipt.fingerprint !== "string" ||
      !Number.isFinite(receipt.submittedAt) ||
      receipt.environmentId !== destination?.environmentId ||
      receipt.threadId !== destination?.threadId
    )
      throw new Error("Invalid delivery receipt");
    return receipt;
  };
  let saved: ReturnType<typeof read> = null;
  let unreadable = false;
  try {
    saved = read();
  } catch {
    unreadable = true;
  }
  const id = saved?.id ?? freshId;
  const reserve = (originClientId: string) => {
    if (unreadable || read()?.id !== saved?.id || (saved && saved.fingerprint !== fingerprint))
      throw new Error("Delivery receipt unavailable or changed");
    db().setItem(
      key,
      JSON.stringify({
        ...destination,
        originClientId,
        id,
        fingerprint,
        submittedAt: saved?.submittedAt ?? Date.now(),
        state: "unconfirmed",
      }),
    );
  };
  return {
    id,
    fingerprint,
    recovering: saved !== null,
    changed: saved !== null && saved.fingerprint !== fingerprint,
    async reserve(originClientId: string) {
      if (typeof navigator !== "undefined" && navigator.locks)
        return navigator.locks.request(key, () => reserve(originClientId));
      reserve(originClientId);
    },
    settle(unknownOutcome: boolean) {
      if (unknownOutcome) return;
      try {
        if (read()?.id === id) db().removeItem(key);
      } catch {
        // A stale receipt triggers a host lookup on the next attempt.
      }
    },
  };
}
