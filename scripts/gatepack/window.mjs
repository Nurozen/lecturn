// What the check does in the app's window.
/** The app's own window. On macOS a hidden "Lecturn activity" window may come before it. */
export const mainWindow = async (electron, seconds = 120) => {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    const page = electron.windows().find((window) => window.url().startsWith("lecturn://"));
    if (page) { await page.waitForLoadState("domcontentloaded"); return page; }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`no window of the app within ${seconds} s; windows: ${electron.windows().map((window) => window.url().slice(0, 60)).join(", ") || "none"}`);
};
/** The page of the first start. Gives whether it was there. */
export const passWelcome = async (page, { seconds = 20 } = {}) => {
  const title = page.getByText("Welcome to Lecturn", { exact: true });
  const there = await title.waitFor({ timeout: seconds * 1000 }).then(() => true, () => false);
  if (!there) return false;
  await page.getByRole("button", { name: "Start", exact: true }).click({ timeout: 30_000 });
  await title.waitFor({ state: "hidden", timeout: 30_000 });
  return true;
};
export const showsThread = async (page, title, text) => {
  const row = page.locator("[data-thread-item]", { hasText: title }).first();
  await row.waitFor({ timeout: 60_000 });
  // For half a second the app drops presses on a row that its list just moved (Sidebar.shiftGuard.ts).
  await page.waitForTimeout(1500);
  await row.click({ timeout: 15_000 });
  // The agent's answer repeats the text, so the first match is enough.
  await page.getByText(text).first().waitFor({ timeout: 60_000 });
};

export const addressOf = (page) => page.evaluate(() => location.pathname + location.hash);
/** Writes down what the window gets while a row is clicked. */
export const record = (page) => page.evaluate(() => {
  window.gateEvents = [];
  if (window.gateRecording) return;
  window.gateRecording = true;
  const start = performance.now();
  const nameOf = (node) => node instanceof Element ? `${node.tagName.toLowerCase()}${node.getAttribute("data-testid") ? `#${node.getAttribute("data-testid")}` : ""}${node.closest("[data-thread-item]") ? " in the row" : ""}` : "window";
  // Every change of the address, also one that is taken back at once.
  window.navigation?.addEventListener("currententrychange", () => window.gateEvents.push(`${Math.round(performance.now() - start)} ADDRESS ${location.hash.slice(0, 16)}`));
  for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel", "mousedown", "mouseup", "click", "blur", "focus", "resize", "pagehide", "visibilitychange", "contextmenu"]) {
    window.addEventListener(type, (event) => {
      if ((type === "blur" || type === "focus") && event.target !== window) return;
      window.gateEvents.push(`${Math.round(performance.now() - start)} ${type} ${nameOf(event.target)}${event.pointerType ? ` ${event.pointerType} buttons ${event.buttons}` : ""}${type === "resize" ? ` ${innerWidth}x${innerHeight}` : ""}`);
    }, true);
  }
});
/**
 * Opens a thread from another page several times, each time with one click in the middle of its row.
 * `press` makes the click: the test tool's own, or the computer's mouse.
 */
export const clickStudy = async (page, title, { rounds, press, say, name }) => {
  const row = page.locator("[data-thread-item]", { hasText: title }).first();
  let lost = 0;
  for (let round = 1; round <= rounds; round += 1) {
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: /^New thread/ }).first().click({ timeout: 15_000 }).catch(() => {});
    await page.waitForTimeout(2500);
    const before = await addressOf(page);
    await row.waitFor({ timeout: 30_000 });
    // Away from the row first, so every round starts without its hover card.
    await page.mouse.move(600, 600);
    await page.waitForTimeout(1200);
    await record(page);
    await press(row);
    await page.waitForTimeout(3000);
    const opened = (await addressOf(page)) !== before;
    const state = await page.evaluate(() => ({ focused: document.hasFocus(), size: `${innerWidth}x${innerHeight}`, events: window.gateEvents }));
    say(`${name} ${round}: before ${before.split("/")[1] ?? before}, one click opened the thread: ${opened}; window has the focus: ${state.focused}, ${state.size}`);
    if (!opened) {
      lost += 1;
      say("  events:", state.events.join(" | ").slice(0, 2500));
      await row.click({ timeout: 15_000 }); await page.waitForTimeout(2500);
      say("  a second click opened it:", (await addressOf(page)) !== before);
    } else if (round === 1) say("  events:", state.events.join(" | ").slice(0, 1500));
  }
  return lost;
};
