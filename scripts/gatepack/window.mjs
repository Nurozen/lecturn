// What the check does in the app's window.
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
  await row.click({ timeout: 15_000 });
  // The agent's answer repeats the text, so the first match is enough.
  await page.getByText(text).first().waitFor({ timeout: 60_000 });
};

const addressOf = (page) => page.evaluate(() => location.pathname + location.hash);
/** Writes down what the window gets while a row is clicked. */
const record = (page) => page.evaluate(() => {
  window.gateEvents = [];
  if (window.gateRecording) return;
  window.gateRecording = true;
  const start = performance.now();
  const nameOf = (node) => node instanceof Element ? `${node.tagName.toLowerCase()}${node.getAttribute("data-testid") ? `#${node.getAttribute("data-testid")}` : ""}${node.closest("[data-thread-item]") ? " in the row" : ""}` : "window";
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
