// Capture-only: where the time goes between typing in the thread search and its matches.
let armed = false;
let last = "";
let rows: Record<string, { count: number; ms: number }> = {};

function say(text: string): void {
  // The tag passes the capture harness's log filter.
  console.log(`NitroModules PROBE ${Math.round(performance.now())} ${text}`);
}

/** Logs a change of the search's state; the first typed letter starts the lag watch. */
export function probeSearch(query: string, text: string): void {
  if (!armed) {
    if (query === "") return;
    armed = true;
    let before = performance.now();
    const until = before + 15_000;
    const timer = setInterval(() => {
      const now = performance.now();
      if (now - before > 120) say(`js busy ${Math.round(now - before)} ms`);
      before = now;
      if (now > until) clearInterval(timer);
    }, 20);
  }
  if (text === last) return;
  last = text;
  say(text);
}

export function probeRow(id: string, phase: string, actual: number): void {
  if (!armed) return;
  const entry = (rows[`${id}/${phase}`] ??= { count: 0, ms: 0 });
  entry.count += 1;
  entry.ms += actual;
}

export function probeHome(_id: string, phase: string, actual: number): void {
  if (!armed) return;
  const parts = Object.entries(rows).map(
    ([key, { count, ms }]) => `${key} x${count} ${Math.round(ms)}`,
  );
  rows = {};
  say(`home ${phase} ${Math.round(actual)} ms [${parts.join(", ")}]`);
}
