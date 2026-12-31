import { allowsThreadRouteControl, type ThreadRouteControls } from "../threads/threadRouteControls";
import type { HardwareKeyboardCommand } from "./hardwareKeyboardCommands";

export type ThreadPageCommand = Extract<HardwareKeyboardCommand, "files" | "terminal" | "review">;

const PAGE_CONTROLS = { files: "files", terminal: "terminal", review: "git" } as const;

export function isThreadPageCommand(
  command: HardwareKeyboardCommand,
): command is ThreadPageCommand {
  return Object.hasOwn(PAGE_CONTROLS, command);
}

/**
 * Lecturn: the palette and the hardware keys offer only the pages the thread bar would, so a
 * Squire's home thread opens none of them and a viewer no terminal it may not see.
 */
export function offeredThreadPageCommands(input: {
  readonly controls: ThreadRouteControls | undefined;
  readonly canOpenTerminal: boolean;
}): ReadonlyArray<ThreadPageCommand> {
  return (["files", "terminal", "review"] as const).filter(
    (command) =>
      allowsThreadRouteControl(input.controls, PAGE_CONTROLS[command]) &&
      (command !== "terminal" || input.canOpenTerminal),
  );
}

/** What the keys do now: `registered` less the thread pages this thread does not offer. */
export function withThreadPageCommands(
  registered: Iterable<HardwareKeyboardCommand>,
  pages: ReadonlyArray<ThreadPageCommand>,
): Set<HardwareKeyboardCommand> {
  const commands = new Set(registered);
  for (const command of commands) if (isThreadPageCommand(command)) commands.delete(command);
  for (const command of pages) commands.add(command);
  return commands;
}
