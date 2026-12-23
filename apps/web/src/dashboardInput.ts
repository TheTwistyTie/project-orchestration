import type { MouseEvent } from "react";
import { TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR } from "./components/chat/composerFocusRedirect";

const editor = '[data-testid="composer-editor"]';
const pane = "[data-dashboard-composer]";

// Only prevent mouse focus transfer. Buttons retain their native touch and keyboard activation.
export function preserveDashboardFocus(event: MouseEvent<HTMLElement>) {
  if (
    event.button !== 0 ||
    !(event.target instanceof Element) ||
    !event.target.closest("[data-dashboard-navigate]")
  )
    return;
  const active = event.currentTarget.ownerDocument.activeElement;
  if (active?.matches(editor) && active.closest(pane) && event.currentTarget.contains(active))
    event.preventDefault();
}

/** Prefer the sibling editor when the workspace focus command starts inside a composer. */
export function switchDashboardComposer(active: Element | null): boolean {
  const root = active?.closest(".dashboard-workspace");
  if (
    !root ||
    !active?.matches(editor) ||
    root.ownerDocument.querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR)
  )
    return false;
  const current = active.closest(pane);
  if (!current) return false;
  const next = Array.from(root.querySelectorAll<HTMLElement>(pane + " " + editor)).find(
    (node) =>
      node.closest(pane) !== current &&
      !node.closest('[inert], [aria-hidden="true"]') &&
      node.isContentEditable &&
      node.checkVisibility({ visibilityProperty: true }),
  );
  if (!next) return false;
  next.focus({ preventScroll: true });
  return root.ownerDocument.activeElement === next;
}
