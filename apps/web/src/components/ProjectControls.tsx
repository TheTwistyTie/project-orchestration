import { T, useGT } from "gt-react";
import {
  ArrowLeftIcon,
  LayoutGridIcon,
  MessagesSquareIcon,
  ClipboardCheckIcon,
  InboxIcon,
  ListOrderedIcon,
  GitBranchIcon,
  BookOpenCheckIcon,
  WorkflowIcon,
  ImportIcon,
  FolderTreeIcon,
  ArchiveIcon,
  Settings2Icon,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { Button } from "./ui/button";
import { Menu, MenuItem, MenuItemDetail, MenuPopup, MenuSeparator, MenuTrigger } from "./ui/menu";

const order = [
  "plans",
  "dependencies",
  "decisions",
  "activity",
  "messages",
  "delegation",
  "imports",
  "settings",
] as const;
export type ControlSection = (typeof order)[number];

const tabs = ["plans", "activity", "messages"] as const;
const symbols = {
  plans: ClipboardCheckIcon,
  activity: InboxIcon,
  messages: ListOrderedIcon,
  dependencies: GitBranchIcon,
  decisions: BookOpenCheckIcon,
  delegation: WorkflowIcon,
  imports: ImportIcon,
  settings: Settings2Icon,
};

function useSectionTitles(): Record<ControlSection, string> {
  const gt = useGT();
  return {
    plans: gt`Topic plans & approvals`,
    dependencies: gt`Goals & blockers`,
    decisions: gt`Project decisions`,
    activity: gt`Questions & progress`,
    messages: gt`Queued messages`,
    delegation: gt`Delegation & worker limits`,
    settings: gt`Project settings`,
    imports: gt`Imported conversations`,
  };
}

export function ProjectNavigation({
  section,
  onThreads,
  ...props
}: Parameters<typeof ProjectControlsMenu>[0] & {
  section: ControlSection | null;
  onThreads: () => void;
}) {
  const gt = useGT();
  const titles = useSectionTitles();
  const names = { plans: gt`Plans`, activity: gt`Inbox`, messages: gt`Queue` };
  return (
    <nav className="project-view-tabs" aria-label={gt`Project views`}>
      <button type="button" aria-pressed={!section} onClick={onThreads}>
        <MessagesSquareIcon />
        <T>Threads</T>
      </button>
      {tabs.map((id) => {
        if (!props.sections.has(id)) return null;
        const Icon = symbols[id];
        return (
          <button
            type="button"
            key={id}
            aria-description={titles[id]}
            aria-pressed={section === id}
            onClick={() => props.onSection(id)}
          >
            <Icon />
            {names[id]}
            {props.details[id] && <span className="text-warning">{props.details[id]}</span>}
          </button>
        );
      })}
      <ProjectControlsMenu {...props} />
    </nav>
  );
}

function ProjectControlsMenu({
  sections,
  details,
  onSection,
  onOrganize,
  onHistory,
}: {
  sections: ReadonlySet<ControlSection>;
  details: Partial<Record<ControlSection, string>>;
  onSection: (section: ControlSection) => void;
  onOrganize: (() => void) | undefined;
  onHistory: () => void;
}) {
  const gt = useGT();
  const titles = useSectionTitles();
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            type="button"
            size="sm"
            variant="ghost-muted"
            className="ml-auto"
            aria-label={gt`More project views`}
          />
        }
      >
        <LayoutGridIcon />
        <span className="project-more-label">
          <T>More</T>
        </span>
      </MenuTrigger>
      <MenuPopup align="end">
        {order
          .filter((section) => sections.has(section) && !tabs.some((id) => id === section))
          .map((section) => {
            const Icon = symbols[section];
            return (
              <MenuItem key={section} onClick={() => onSection(section)}>
                <Icon />
                {titles[section]}
                {details[section] && <MenuItemDetail>{details[section]}</MenuItemDetail>}
              </MenuItem>
            );
          })}
        {sections.size > 0 && <MenuSeparator />}
        {onOrganize && (
          <MenuItem onClick={onOrganize}>
            <FolderTreeIcon />
            <T>Group & move threads</T>
          </MenuItem>
        )}
        <MenuItem onClick={onHistory}>
          <ArchiveIcon />
          <T>Settled threads</T>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

export function ControlHeading({
  section,
  host,
  onBack,
}: {
  section: ControlSection;
  host: string;
  onBack: () => void;
}) {
  const gt = useGT();
  const titles = useSectionTitles();
  return (
    <>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost-muted"
        data-section-back
        aria-label={gt`Back to threads`}
        onClick={onBack}
      >
        <ArrowLeftIcon />
      </Button>
      <h2 className="min-w-0 truncate text-sm font-medium">{titles[section]}</h2>
      <span className="min-w-0 flex-1 truncate text-right text-xs text-muted-foreground">
        {host}
      </span>
    </>
  );
}

/** Stays mounted once opened, so leaving a section keeps its drafts and running requests. */
export function ControlPane({
  active,
  preload = false,
  children,
}: {
  active: boolean;
  preload?: boolean;
  children: ReactNode;
}) {
  const [opened, open] = useState(preload);
  if (active && !opened) open(true);
  return opened ? (
    <div hidden={!active} className="project-control-pane">
      {children}
    </div>
  ) : null;
}
