import { projectShowsIssues } from "@lecturn/client-runtime/issue-links";
import type { EnvironmentProject } from "@lecturn/client-runtime/state/shell";
import { threadIssueKeyOf, type ScopedThreadRef, type ThreadIssueLink } from "@lecturn/contracts";
import { useGT } from "gt-react";
import type { MouseEvent as ReactMouseEvent } from "react";

import { cn } from "~/lib/utils";

import { useRightPanelStore } from "../../rightPanelStore";
import { useQuietThreadShell, useServerConfigs } from "../../state/entities";
import { IssueGlyph } from "../issue/issuePresentation";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
} from "./threadDetailsPanelStyles";

/**
 * The thread details panel's issue rows, one per linked issue, beside the pull request rows. A
 * row names the issue as it was when linked and opens it in the right panel, which reads its
 * live state.
 */
export function ThreadDetailsIssueRows({
  threadRef,
  project,
  links,
  onOpenLink,
}: {
  threadRef: ScopedThreadRef;
  project: EnvironmentProject | null;
  links: ReadonlyArray<ThreadIssueLink>;
  onOpenLink: (event: ReactMouseEvent<HTMLElement>, link: ThreadIssueLink) => void;
}) {
  const gt = useGT();
  const capabilities = useServerConfigs().get(threadRef.environmentId)?.environment.capabilities;
  // Lecturn: the right panel refuses to show an issue on the same condition.
  if (links.length === 0 || !projectShowsIssues(capabilities, project)) return null;
  return (
    <>
      {links.map((link) => (
        <ThreadDetailsControl
          key={threadIssueKeyOf(link)}
          part="row"
          aria-label={gt("Issue {key}: {title}", { key: link.displayKey, title: link.title })}
          onClick={(event) => onOpenLink(event, link)}
        >
          <IssueGlyph.issue aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
          <span className={cn("min-w-0 flex-1 truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
            {link.displayKey}: {link.title}
          </span>
        </ThreadDetailsControl>
      ))}
    </>
  );
}

/** Lecturn: the rows for a thread without a branch selector, such as one in a Stave space. */
export function ThreadDetailsThreadIssueRows({
  threadRef,
  project,
}: {
  threadRef: ScopedThreadRef;
  project: EnvironmentProject | null;
}) {
  const links = useQuietThreadShell(threadRef)?.issues ?? [];
  return (
    <ThreadDetailsIssueRows
      threadRef={threadRef}
      project={project}
      links={links}
      onOpenLink={(event, link) => {
        event.stopPropagation();
        useRightPanelStore.getState().openIssue(threadRef, {
          projectId: link.projectId,
          tracker: link.tracker,
          host: link.host,
          scope: link.scope,
          key: link.key,
          url: link.url,
        });
      }}
    />
  );
}
