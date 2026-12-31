// Capture-only (not for merge), F9 final run: chooses at app start between two versions of a file, so that one build can be
// measured in every variant. The Mac writes Library/Caches/CaptureF9Switches before the launch, for example "tabs=new rows=old".
import { requireOptionalNativeModule } from "expo";
import { File, Paths } from "expo-file-system";

const words = (() => {
  try {
    const file = new File(Paths.cache, "CaptureF9Switches");
    return file.exists ? file.textSync() : "";
  } catch (error) {
    return `error=${String(error)}`;
  }
})();
const choice = (name: string) => new RegExp(`(?:^|\\s)${name}=(\\S+)`).exec(words)?.[1];
const beat = requireOptionalNativeModule<{ captureF9Note?(text: string): void }>("LecturnNativeControls");

/** A line in the app's own log (CaptureF9Log). */
export const captureNote = (text: string) => beat?.captureF9Note?.(text);
export const CAPTURE_TABS_NEW = choice("tabs") === "new";
export const CAPTURE_ROWS_NEW = choice("rows") === "new";
/** The app's own text size, 11 to 22, for the pictures of low and high rows; it applies from the next start on. */
export const CAPTURE_TEXT_SIZE = Number(choice("text") ?? 0);
captureNote(`SWITCHES file "${words.trim()}" -> tabs ${CAPTURE_TABS_NEW ? "new" : "old"}, rows ${CAPTURE_ROWS_NEW ? "new" : "old"}, text ${CAPTURE_TEXT_SIZE}`);

const counts = new Map<string, number>();
let written = "";
export const captureCount = (what: string) => counts.set(what, (counts.get(what) ?? 0) + 1);
setInterval(() => {
  const now = [...counts].map(([what, n]) => `${what} ${n}`).join(", ");
  if (now === written) return;
  written = now;
  captureNote(`COUNTS ${now}`);
}, 5_000);
