import { scopeProjectRef } from "@lecturn/client-runtime/environment";
import type { ThreadContextRecord, ProjectId } from "@lecturn/contracts";
import { Link } from "@tanstack/react-router";
import { MessagesSquareIcon } from "lucide-react";
import { useGT } from "gt-react";

import { useAppPagesLinkable, useThreadLocation } from "~/embed/appLinks";
import { useProject, useThreadShell } from "~/state/entities";
import { orchestrationEnvironment } from "~/state/orchestration";
import { useEnvironmentQuery } from "~/state/query";
import { ContextChip, ContextChipLabel } from "./ContextChip";
import { ProjectFavicon } from "./ProjectFavicon";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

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
  const chip = (
    <ContextChip
      kind="thread"
      {...(props.unreadable ? { state: "invalid" as const } : {})}
      {...(location === null ? {} : { render: <Link {...location} draggable={false} /> })}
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
      <TooltipPopup side="top">
        {props.unreadable
          ? gt(
              "On another machine, so this machine's agent can't read it. Remove it or switch back to send.",
            )
          : gt("Open thread")}
      </TooltipPopup>
    </Tooltip>
  );
}
