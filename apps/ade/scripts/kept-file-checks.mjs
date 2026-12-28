// The checks of files that waited in the card when the app ended, in the questions harness (Lervo
// ADE sessions, "Files in a message"). The harness keeps drafts as the app does, so what comes back
// went through the webview's storage and a page that loaded again.
/* global document */
import assert from "node:assert/strict";

import { send, startAgain } from "./kept-image-checks.mjs";

const WORDS = "Compare these.";
const QUOTE = "/Users/me/Downloads/quote.pdf";
const NOTES = "/Users/me/Downloads/notes.txt";
const GONE = /Lervo could not find quote\.pdf \(draft_files_gone\)/u;

/** The names on the card's chips and where each stands, in one frame. */
const chips = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("form li:not([aria-hidden])")].map((item) => {
      const { left, top, width } = item.getBoundingClientRect();
      const [, name] = /^Remove (.+)$/u.exec(item.querySelector("[aria-label]").ariaLabel);
      return { name, left, top, width };
    }),
  );

const names = async (page) => (await chips(page)).map(({ name }) => name);

async function write(page, settle) {
  await page.locator("textarea").fill(WORDS);
  await page.evaluate((paths) => globalThis.__questions.drop(paths), [QUOTE, NOTES]);
  await page.waitForFunction(() => document.querySelectorAll("form li").length === 2);
  await settle(page);
}

/** The checks of files kept over the app's end in one theme, by name. */
export function keptFileChecks(theme, { show, settle, shoot }) {
  /** Shows the card and reads its chips before the page draws or answers anything. */
  const firstChips = (page) =>
    page.evaluate((mode) => {
      globalThis.__questions.show("L2", mode);
      return [...document.querySelectorAll("form li [aria-label]")].map(
        ({ ariaLabel }) => ariaLabel,
      );
    }, theme);
  return {
    [`files that wait in the card come back after the app ended, in ${theme}`]: async (page) => {
      await show(page, "L2", theme);
      await write(page, settle);
      const before = await chips(page);
      let first;
      await startAgain(page, theme, show, async (started) => {
        first = await firstChips(started);
      });
      await settle(page);
      assert.deepEqual(
        first,
        ["Remove quote.pdf", "Remove notes.txt"],
        `${theme}: not in the first frame`,
      );
      assert.deepEqual(await chips(page), before, `${theme}: the chips differ`);
      assert.equal(await page.locator("textarea").inputValue(), WORDS, theme);
      assert.equal(await page.getByRole("alert").count(), 0, theme);
      await shoot(page, `kept-files-${theme}`);
      await send(page).click();
      await settle(page);
      const sent = await page.evaluate(() => globalThis.__questions.replies.at(-1).text);
      assert.equal(sent, `${WORDS}\n\nAttached files:\n- ${QUOTE}\n- ${NOTES}`, theme);
      await startAgain(page, theme, show);
      await settle(page);
      assert.deepEqual(await names(page), [], `${theme}: sent ones came back`);
    },
    [`a kept file that is gone stays in place and is named with its code, in ${theme}`]: async (
      page,
    ) => {
      await show(page, "L2", theme);
      await write(page, settle);
      const before = await chips(page);
      await startAgain(page, theme, show, (started) =>
        started.evaluate((paths) => globalThis.__questions.moveAway(paths), [QUOTE]),
      );
      const line = page.getByText(GONE);
      await line.waitFor();
      await settle(page);
      const across = (items) => items.map(({ name, left, width }) => ({ name, left, width }));
      assert.deepEqual(across(await chips(page)), across(before), `${theme}: a chip moved`);
      await shoot(page, `kept-files-gone-${theme}`);
      await page.locator("form li").first().hover(); // Its remove button shows on hover.
      await page.getByRole("button", { name: /Remove quote\.pdf/u }).click();
      await line.waitFor({ state: "detached" });
      await settle(page);
      assert.deepEqual(await names(page), ["notes.txt"], theme);
    },
  };
}
