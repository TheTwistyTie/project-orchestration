import { randomUUID } from "./utils";

// Identifies the sending profile for recovery and activity. Never authorizes a request.
const CLIENT_ID_STORAGE_KEY = "t3.backgroundActivity.clientId";
export function clientProfileId(): string {
  try {
    const existing = window.localStorage.getItem(CLIENT_ID_STORAGE_KEY);
    if (existing) return existing;
    const next = randomUUID();
    window.localStorage.setItem(CLIENT_ID_STORAGE_KEY, next);
    return next;
  } catch {
    return "ephemeral-browser-client";
  }
}
