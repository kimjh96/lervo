// The checks of a reply card whose app was killed right after the press, in the questions harness
// (Lervo ADE sessions, "Between two places"). The disk then has the card as it was before the press,
// while the agent may have its words (installed 0.27.33, 3 of 11 kills; pli_b62373d6).
/* global document */
import assert from "node:assert/strict";

const WORDS = "Ship it once.";
const IMAGE = "/Users/me/Pictures/a.png";
/** Longer than the session host may take to know what became of a message (`KNOWS_WITHIN_MS`). */
const KNOWN_MS = 1_500;

/** The card's words and images, the conversation's rows with them, the line, and what was sent. */
const state = (page) =>
  page.evaluate(
    (words) => ({
      card: document.querySelector("textarea")?.value,
      images: document.querySelectorAll('form button[aria-label^="Remove"]').length,
      rows: [...document.querySelectorAll('[role="log"] [data-index]')].filter((row) =>
        row.textContent.includes(words),
      ).length,
      alerts: document.querySelectorAll('[role="alert"] button').length,
      sent: globalThis.__questions.replies.length,
    }),
    WORDS,
  );

/**
 * Types a reply with an image and sends it, then starts the app again on the storage as it was before
 * the press. The session host says `outcome` of the message.
 */
async function killAfterPress(page, theme, outcome, { show, settle }) {
  await show(page, "L2", theme);
  await page.evaluate((path) => globalThis.__questions.drop([path]), IMAGE);
  await page.getByRole("button", { name: "Send", exact: true }).waitFor();
  await page.locator("textarea").fill(WORDS);
  await settle(page);
  const disk = await page.evaluate(() => {
    globalThis.dispatchEvent(new Event("visibilitychange"));
    return { ...localStorage };
  });
  await page.evaluate(() => globalThis.__questions.hold());
  await page.locator("textarea").press("Enter");
  await settle(page);
  await page.evaluate(
    ([before, next]) => {
      localStorage.clear();
      for (const [key, value] of Object.entries(before)) localStorage.setItem(key, value);
      globalThis.__questions.restart(next);
    },
    [disk, outcome],
  );
  await settle(page);
}

/** The checks in one theme, by name. */
export function cardRecallChecks(theme, { show, settle, shoot }) {
  return {
    [`a card killed after the press lets go of what the agent has, in ${theme}`]: async (page) => {
      await killAfterPress(page, theme, "written", { show, settle });
      await page.waitForTimeout(KNOWN_MS);
      assert.deepEqual(
        await state(page),
        { card: "", images: 0, rows: 0, alerts: 0, sent: 1 },
        theme,
      );
      await shoot(page, `recall-written-${theme}`);
    },
    [`a card killed before anything arrived keeps its reply quietly, in ${theme}`]: async (
      page,
    ) => {
      await killAfterPress(page, theme, "absent", { show, settle });
      await page.waitForTimeout(KNOWN_MS);
      assert.deepEqual(
        await state(page),
        { card: WORDS, images: 1, rows: 0, alerts: 0, sent: 1 },
        theme,
      );
      await shoot(page, `recall-absent-${theme}`);
    },
    [`a card says when nobody knows whether its reply arrived, in ${theme}`]: async (page) => {
      await killAfterPress(page, theme, "unknown", { show, settle });
      const { card, images, alerts, sent } = await state(page);
      assert.deepEqual([card, images, sent], [WORDS, 1, 1], theme);
      assert.ok(alerts > 0, `${theme}: no line under the card`);
      await shoot(page, `recall-unknown-${theme}`);
    },
  };
}
