import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  Maximize2Icon,
  Minimize2Icon,
  MonitorIcon,
  SquareArrowOutUpRightIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { panelWidth } from "../projectDashboard";
import { popOutThread } from "../threadPopoutActions";
import { threadPopoutsSupported } from "../threadPopoutStore";
import { EmbeddedThreadPane } from "./EmbeddedThreadPane";
import { Tooltip, TooltipTrigger, TooltipPopup } from "./ui/tooltip";
import { useSidebar } from "./ui/sidebar";

function CompactSidebar() {
  const { open, setOpen } = useSidebar();
  const [wasOpen] = useState(open);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- temporarily borrow the sidebar's width and restore the previous layout on close.
  useEffect(() => {
    if (!wasOpen) return;
    setOpen(false, { temporary: true });
    return () => setOpen(true, { temporary: true });
  }, [setOpen, wasOpen]);
  return null;
}

const DEFAULT_WIDTH = 462;
export function DashboardThreadPanel({
  threadRef,
  title,
  host,
  status,
  back,
  forward,
  onClose,
  maximized,
  onMaximize,
}: {
  threadRef: ScopedThreadRef;
  title: string;
  host: string;
  status: string;
  back: (() => void) | undefined;
  forward: (() => void) | undefined;
  onClose: () => void;
  maximized: boolean;
  onMaximize: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [storedWidth, setWidth] = useLocalStorage(
    "t3:dashboard:panel-width",
    DEFAULT_WIDTH,
    Schema.Number,
  );
  const width = panelWidth(storedWidth);
  const compact = useMediaQuery("(min-width: 48rem) and (max-width: 86rem)");
  const resize = (panel: HTMLElement, next: number) => {
    const total = panel.parentElement?.clientWidth;
    setWidth(panelWidth(total ? Math.min(next, total - 672) : next));
  };
  return (
    <aside
      className="dashboard-thread-panel"
      aria-label={gt`Selected thread`}
      style={{ "--panel-width": `${width}px` } as React.CSSProperties}
    >
      {compact && <CompactSidebar />}
      <div
        className="dashboard-panel-grip"
        role="separator"
        tabIndex={0}
        aria-label={gt`Resize thread panel`}
        aria-orientation="vertical"
        aria-valuemin={360}
        aria-valuemax={960}
        aria-valuenow={width}
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={(e) => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
          const panel = e.currentTarget.parentElement;
          if (panel) resize(panel, panel.getBoundingClientRect().right - e.clientX);
        }}
        onDoubleClick={() => setWidth(DEFAULT_WIDTH)}
        onKeyDown={(e) => {
          const panel = e.currentTarget.parentElement;
          if (!panel || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
          e.preventDefault();
          resize(panel, panel.offsetWidth + (e.key === "ArrowLeft" ? 24 : -24));
        }}
      />
      <header className="dashboard-panel-header">
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                disabled={!back}
                data-dashboard-navigate
                onClick={back}

                aria-label={gt`Previous thread`}
              >
                <ChevronLeftIcon />
              </button>
            }
          />
          <TooltipPopup>{gt`Previous thread`}</TooltipPopup>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                disabled={!forward}
                data-dashboard-navigate
                onClick={forward}

                aria-label={gt`Next thread`}
              >
                <ChevronRightIcon />
              </button>
            }
          />
          <TooltipPopup>{gt`Next thread`}</TooltipPopup>
        </Tooltip>
        <div className="mx-1 min-w-0 flex-1">
          <h2 className="dashboard-chat-title truncate text-sm font-medium">{title}</h2>
          <div className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
            <MonitorIcon className="size-3.5 shrink-0" />
            <span className="truncate">{host}</span>
            <span className="shrink-0">· {status}</span>
          </div>
        </div>
        {threadPopoutsSupported && (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"

                  aria-label={gt`Pop out`}
                  onClick={() => popOutThread(threadRef, messages, onClose)}
                >
                  <SquareArrowOutUpRightIcon />
                </button>
              }
            />
            <TooltipPopup>{gt`Pop out`}</TooltipPopup>
          </Tooltip>
        )}
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                className="dashboard-panel-maximize"

                aria-label={maximized ? gt`Restore panel` : gt`Maximize panel`}
                onClick={onMaximize}
              >
                {maximized ? <Minimize2Icon /> : <Maximize2Icon />}
              </button>
            }
          />
          <TooltipPopup>{maximized ? gt`Restore panel` : gt`Maximize panel`}</TooltipPopup>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"

                aria-label={gt`Close thread panel`}
                data-dashboard-navigate
                onClick={onClose}
              >
                <XIcon />
              </button>
            }
          />
          <TooltipPopup>{gt`Close thread panel`}</TooltipPopup>
        </Tooltip>
      </header>
      <EmbeddedThreadPane key={scopedThreadKey(threadRef)} threadRef={threadRef} dashboardDetail />
    </aside>
  );
}
