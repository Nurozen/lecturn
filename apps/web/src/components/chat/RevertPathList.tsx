import { T } from "gt-react";
const SHOWN_PATHS = 10;

/** Lecturn: names what "Revert files too" deletes or leaves, in the Edit-from-here dialog. */
export function RevertPathList({
  title,
  paths,
  truncated = false,
}: {
  readonly title: string;
  readonly paths: ReadonlyArray<string>;
  readonly truncated?: boolean;
}) {
  if (paths.length === 0 && !truncated) return null;
  return (
    <div className="text-sm text-muted-foreground">
      {paths.length === 0 ? null : (
        <>
          <p>{title}</p>
          <ul className="mt-1 max-h-40 overflow-y-auto font-mono text-xs">
            {paths.slice(0, SHOWN_PATHS).map((path) => (
              <li key={path} className="truncate">
                {path}
              </li>
            ))}
            {paths.length > SHOWN_PATHS || truncated ? (
              <li>
                <T>…and more</T>
              </li>
            ) : null}
          </ul>
        </>
      )}
      {truncated ? (
        <p>
          <T>
            The list of untracked files is not complete. Reverting files may permanently delete
            files that are not named here.
          </T>
        </p>
      ) : null}
    </div>
  );
}
