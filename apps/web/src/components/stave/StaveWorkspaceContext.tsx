import { T, useGT } from "gt-react";
import { FolderGit2Icon, ChevronDownIcon } from "lucide-react";
import { ComposerControl } from "../chat/ComposerControl";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import type { describeStaveWorkspace } from "./staveWorkspaceContext.logic";

export function StaveWorkspaceContext({
  context,
}: {
  context: NonNullable<ReturnType<typeof describeStaveWorkspace>>;
}) {
  const gt = useGT();
  return (
    <Popover>
      <PopoverTrigger
        render={<ComposerControl size="xs" className="min-w-0 text-xs" />}
        aria-label={context.label}
        data-composer-context-control
      >
        <FolderGit2Icon className="size-3 shrink-0" />
        <span className="min-w-0 truncate">
          {gt("Repositories · {count}", {
            count: context.editableRepos.length + context.referenceRepos.length,
          })}
        </span>
        <ChevronDownIcon className="size-3 shrink-0 opacity-50" />
      </PopoverTrigger>
      <PopoverPopup side="top" align="start" className="w-80 max-w-[calc(100vw-2rem)]">
        <PopoverTitle>
          <T>Thread workspace</T>
        </PopoverTitle>
        <p className="mt-2 break-all font-mono text-xs">{context.workspaceRoot}</p>
        <p className="mt-2 text-xs text-muted-foreground">
          <T>Threads start at the space root with access to all of its repositories.</T>
        </p>
        {[
          { key: "editable", label: gt("Editable repos"), repos: context.editableRepos },
          { key: "reference", label: gt("Reference repos"), repos: context.referenceRepos },
        ].map(({ key, label, repos }) =>
          repos.length > 0 ? (
            <div key={key} className="mt-3">
              <p className="text-xs font-medium">{label}</p>
              <ul className="mt-1 space-y-1 text-xs text-muted-foreground">
                {repos.map((repo) => (
                  <li key={repo.path} className="break-all font-mono">
                    {repo.name}
                  </li>
                ))}
              </ul>
            </div>
          ) : null,
        )}
        <p className="mt-3 border-t pt-3 text-xs text-muted-foreground">
          {context.editableRepos.length > 0
            ? gt(
                "Open Space Git to inspect every repo and choose where to commit, push, or change branches. Threads use the whole space.",
              )
            : gt(
                "Reference repos are available for inspection in Space Git. This space has no editable repos.",
              )}
        </p>
      </PopoverPopup>
    </Popover>
  );
}
