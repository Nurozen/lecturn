import { scopeProjectRef } from "@lecturn/client-runtime/environment";
import type { ThreadContextRecord, ProjectId } from "@lecturn/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { MessagesSquareIcon } from "lucide-react";
import type { MouseEvent } from "react";
import { useGT } from "gt-react";
import { resolveThreadOpenRoute } from "~/lib/sideChatPane";
import { buildThreadRouteParams } from "~/threadRoutes";

import { useAppPagesLinkable, useThreadLocation } from "~/embed/appLinks";
import { useProject, useThreadShell } from "~/state/entities";
import { orchestrationEnvironment } from "~/state/orchestration";
import { useEnvironmentQuery } from "~/state/query";
import { ContextChip, ContextChipLabel } from "./ContextChip";
import { ProjectFavicon } from "./ProjectFavicon";
import { ThreadChipHoverCard } from "./ThreadChipHoverCard";
import { ThreadHoverCardPopup } from "./ThreadHoverCard";
import { Tooltip, TooltipTrigger, TooltipPopup } from "./ui/tooltip";

export function ThreadContextChip(props: {
  record: Pick<ThreadContextRecord, "environmentId" | "threadId" | "title">;
  projectId?: ProjectId | null;
  copyMarkdown?: string;
  unreadable?: boolean;
}) {
  const gt = useGT();
  const { environmentId, threadId } = props.record;
  const shell = useThreadShell({ environmentId, threadId });
  // Embeds and guests may read no thread beyond the shells they have.
  const mayLookUp = useAppPagesLinkable();
  const lookup = useEnvironmentQuery(
    mayLookUp && shell === null && props.projectId === undefined
      ? orchestrationEnvironment.threadLinkMetadata({
          environmentId,
          input: { threadIds: [threadId] },
        })
      : null,
  );
  const metadata = lookup.data?.[threadId];
  const projectId = shell?.projectId ?? props.projectId ?? metadata?.projectId;
  const project = useProject(projectId ? scopeProjectRef(environmentId, projectId) : null);
  const location = useThreadLocation()({ environmentId, threadId }, projectId ?? null);
  const title = shell?.title?.trim() || metadata?.title.trim() || props.record.title;
  const navigate = useNavigate();
  const openSideChat = (event: MouseEvent) => {
    if (!mayLookUp || shell?.lineage.sideChat !== true || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    // A side chat opens as a tab beside its parent, not as its own page.
    event.preventDefault();
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(resolveThreadOpenRoute({ environmentId, threadId }, shell)),
    });
  };
  const chip = (
    <ContextChip
      kind="thread"
      {...(props.unreadable ? { state: "invalid" as const } : {})}
      {...(location === null
        ? {}
        : { render: <Link {...location} onClick={openSideChat} draggable={false} /> })}
      aria-label={gt("Thread, {title}", { title })}
      data-markdown-copy={props.copyMarkdown}
      className="no-underline"
    >
      {project ? (
        <ProjectFavicon
          project={project}
          className="size-[1.17em] self-center redesign:size-[1em]"
        />
      ) : (
        <MessagesSquareIcon />
      )}
      <ContextChipLabel>{title}</ContextChipLabel>
    </ContextChip>
  );
  if (location === null && !props.unreadable) return chip;
  return (
    <Tooltip>
      <TooltipTrigger render={chip} />
      {mayLookUp ? (
        <ThreadHoverCardPopup side="top">
          <ThreadChipHoverCard
            title={title}
            project={project}
            shell={shell}
            unreadable={props.unreadable === true}
          />
        </ThreadHoverCardPopup>
      ) : (
        <TooltipPopup side="top">
          {props.unreadable
            ? gt(
                "On another machine, so this machine's agent can't read it. Remove it or switch back to send.",
              )
            : gt("Open thread")}
        </TooltipPopup>
      )}
    </Tooltip>
  );
}
