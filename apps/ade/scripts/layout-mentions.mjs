// The layout check's mention suggestions (Lervo ADE rooms, "Mentions"; ADE motion, "Overlays"): with
// motion on, the list the reply card's `@` opens rises on the overlay glass, and every way a person
// closes it sinks it and takes it off the page: a pointer or Return or Tab choosing, Escape, the
// focus leaving the card, and deleting the `@`. Until 2026-12-09 the list kept only the menu's
// class after the menu's motion moved to the overlay glass, so no closing animation ran, its end
// never came, and a closed list stayed on screen for good.
/* global document, Element -- handed to the page */
import assert from "node:assert/strict";

const LIST = "#mention-suggestions";
const FIELD = "textarea";
/** Longer than the closing and the overlay's fallback, so a list that stays has stayed. */
const GONE_MS = 1500;
/** Longer than a list takes to start rising once it shows. */
const RISE_MS = 500;

/** Records each animation that starts on the list, by name, from before the list opens. */
const keepListAnimations = (page) =>
  page.evaluate((selector) => {
    const listening = globalThis.__listAnimations !== undefined;
    globalThis.__listAnimations = [];
    if (listening) return;
    document.addEventListener(
      "animationstart",
      (event) => {
        if (event.target instanceof Element && event.target.matches(selector))
          globalThis.__listAnimations.push(event.animationName);
      },
      true,
    );
  }, LIST);

const listAnimations = (page) => page.evaluate(() => globalThis.__listAnimations);

/** Mounts a fresh reply card with motion on, types `@`, and waits for the list to show. */
async function opened(page) {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.evaluate(() => globalThis.__layout.mentions());
  await keepListAnimations(page);
  await page.click(FIELD);
  await page.keyboard.type("@");
  await page.waitForSelector(LIST, { state: "visible", timeout: 2000 });
  // Closed before its first frame, the list would never start to rise; `closed` judges whether
  // it did, so a list without the glass still fails there on what a person sees.
  await page
    .waitForFunction(() => globalThis.__listAnimations.includes("lervo-glass-open"), undefined, {
      timeout: RISE_MS,
    })
    .catch(() => undefined);
}

/**
 * Asserts the list left the page, and that it rose and sank on the overlay glass as every menu
 * does, so its own closing ended it rather than the overlay's fallback alone.
 */
async function closed(page, how) {
  await page
    .waitForSelector(LIST, { state: "detached", timeout: GONE_MS })
    .catch(() => assert.fail(`the list stayed after ${how}`));
  const names = await listAnimations(page);
  for (const motion of ["lervo-glass-open", "lervo-glass-close"])
    assert.ok(names.includes(motion), `no ${motion} around ${how}: ${JSON.stringify(names)}`);
}

const fieldText = (page) => page.inputValue(FIELD);

/** The checks; each opens the layout page itself. */
export const mentionChecks = {
  "mention suggestions close when a pointer chooses one": async (page) => {
    await opened(page);
    await page.click(`${LIST} [role="option"] >> nth=1`);
    await closed(page, "a pointer chose Ben");
    assert.equal(await fieldText(page), "@Ben ");
  },
  "mention suggestions close when Return or Tab chooses one": async (page) => {
    for (const key of ["Enter", "Tab"]) {
      await opened(page);
      await page.keyboard.press(key);
      await closed(page, `${key} chose Ada`);
      assert.equal(await fieldText(page), "@Ada ", `${key} wrote the mention`);
    }
  },
  "mention suggestions close on Escape, on leaving the card, and on deleting the @": async (
    page,
  ) => {
    await opened(page);
    await page.keyboard.press("Escape");
    await closed(page, "Escape");
    assert.equal(await fieldText(page), "@", "Escape kept what was typed");

    await opened(page);
    await page.click("[data-elsewhere]");
    await closed(page, "the focus left the card");

    await opened(page);
    await page.keyboard.press("Backspace");
    await closed(page, "deleting the @");
    assert.equal(await fieldText(page), "");
  },
};
