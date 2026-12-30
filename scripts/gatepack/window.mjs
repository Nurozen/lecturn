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
