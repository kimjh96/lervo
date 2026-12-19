// The layout check's mention suggestions (Lervo ADE rooms, "Mentions"; ADE motion, "Overlays"): with
// motion on, the list the reply card's `@` opens rises on the overlay glass, and every way a person
// closes it sinks it and takes it off the page: a pointer or Return or Tab choosing, Escape, the
// focus leaving the card, and deleting the `@`. Until 2026-12-09 the list kept only the menu's
// class after the menu's motion moved to the overlay glass, so no closing animation ran, its end
// never came, and a closed list stayed on screen for good.
/* global document, Element, getComputedStyle, MutationObserver -- handed to the page */
import assert from "node:assert/strict";

const LIST = "#mention-suggestions";
const FIELD = "textarea";
/** Longer than the closing and the overlay's fallback, so a list that stays has stayed. */
const GONE_MS = 1500;

/**
 * Records the animation the list's style gives it, by name, when the list joins the page and when
 * its closing is marked, from before the list opens. The style names the motion the list takes;
 * whether a frame starts it before the overlay's fallback ends the closing is the runner's load:
 * on a CI runner the fallback once took the list off the page before any frame started its
 * closing, and a scene that waited for that start failed a list that closed on the glass
 * (1 of 69 ADE layout jobs, pli_8c845518).
 */
const keepListAnimations = (page) =>
  page.evaluate((selector) => {
    const watching = globalThis.__listAnimations !== undefined;
    globalThis.__listAnimations = [];
    if (watching) return;
    const read = (list) => globalThis.__listAnimations.push(getComputedStyle(list).animationName);
    new MutationObserver((changes) => {
      for (const change of changes) {
        if (change.type === "attributes") {
          if (change.target.matches(selector) && change.target.hasAttribute("data-closing"))
            read(change.target);
          continue;
        }
        for (const node of change.addedNodes) {
          if (!(node instanceof Element)) continue;
          const list = node.matches(selector) ? node : node.querySelector(selector);
          if (list !== null) read(list);
        }
      }
    }).observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-closing"],
    });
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
}

/**
 * Asserts the list left the page, and that its style gave it the overlay glass's rise when it
 * showed and the glass's sink when its closing was marked, as every menu's does: a list with only
 * the menu's style takes no closing motion, and its closing never ends on its own.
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
