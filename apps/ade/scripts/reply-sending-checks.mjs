// The checks of a reply on its way in the questions harness (ADE design patterns, "Sending"). Its
// words stayed in the card until the agent's answer had been drawn, so on a busy Mac they seemed
// not to go, and Enter pressed again sent them twice (owner, 2026-12-26; pli_fb1cfe3a).
/* global document */
import assert from "node:assert/strict";

const WORDS = "Ship it once.";
/** How long the page's thread is blocked at a time, and how long Enter is pressed meanwhile. */
const BLOCKED_MS = 100;
const PRESSED_MS = 800;

/** The card's words, how often the conversation shows `WORDS`, and what the session received. */
const state = (page) =>
  page.evaluate(
    (words) => ({
      card: document.querySelector("textarea")?.value,
      rows: [...document.querySelectorAll('[role="log"] [data-index]')].filter((row) =>
        row.textContent.includes(words),
      ).length,
      sent: globalThis.__questions.replies.map((reply) => reply.text),
    }),
    WORDS,
  );

/** Types the reply and sends it with Enter to a session that does not answer yet. */
async function sendHeld(page, theme, { show, settle }) {
  await show(page, "L2", theme);
  await page.evaluate(() => globalThis.__questions.hold());
  await page.locator("textarea").fill(WORDS);
  await page.locator("textarea").press("Enter");
  await settle(page);
}

/** The checks of a reply on its way in one theme, by name. */
export function replySendingChecks(theme, { show, settle, shoot }) {
  const send = (page) => sendHeld(page, theme, { show, settle });
  return {
    [`Enter pressed again and again on a busy thread sends once, in ${theme}`]: async (page) => {
      await show(page, "L2", theme);
      await page.evaluate(() => globalThis.__questions.hold());
      const field = page.locator("textarea");
      await field.fill(WORDS);
      await field.focus();
      await page.evaluate((ms) => {
        globalThis.__busy = setInterval(() => {
          const until = performance.now() + ms;
          while (performance.now() < until);
          // The answer arrives while the thread is blocked, before React draws again.
          globalThis.__questions.answer();
        }, ms + 10);
      }, BLOCKED_MS);
      const presses = [];
      for (const until = Date.now() + PRESSED_MS; Date.now() < until;) {
        presses.push(page.keyboard.press("Enter"));
        await page.waitForTimeout(30);
      }
      await Promise.all(presses);
      await page.evaluate(() => clearInterval(globalThis.__busy));
      await settle(page);
      assert.deepEqual(
        await state(page),
        { card: "", rows: 1, sent: [WORDS] },
        `${theme}: ${presses.length} presses`,
      );
    },
    [`a sent reply moves from the card into the conversation at once, in ${theme}`]: async (
      page,
    ) => {
      await send(page);
      assert.deepEqual(await state(page), { card: "", rows: 1, sent: [WORDS] }, theme);
      await shoot(page, `sending-${theme}`);
      // The session's own copy takes the same row: nothing leaves, arrives, or moves.
      await page.evaluate((words) => {
        globalThis.__row = [...document.querySelectorAll('[role="log"] [data-index]')].find((row) =>
          row.textContent.includes(words),
        );
        globalThis.__top = globalThis.__row.getBoundingClientRect().top;
        globalThis.__questions.land();
        globalThis.__questions.answer();
      }, WORDS);
      await settle(page);
      assert.equal((await state(page)).rows, 1, `${theme}: the copy stands beside the reply`);
      const kept = await page.evaluate(() => ({
        same: globalThis.__row.isConnected,
        moved: globalThis.__row.getBoundingClientRect().top - globalThis.__top,
      }));
      assert.deepEqual(kept, { same: true, moved: 0 }, `${theme}: the row changed as it landed`);
    },
    [`a reply that fails comes back to the card with what was typed since, in ${theme}`]: async (
      page,
    ) => {
      await send(page);
      await page.locator("textarea").fill("And then rest.");
      await page.evaluate(() => globalThis.__questions.refuse());
      await settle(page);
      const after = await state(page);
      assert.equal(after.card, `${WORDS}\n\nAnd then rest.`, `${theme}: words were lost`);
      assert.equal(after.rows, 0, `${theme}: the failed reply stayed in the conversation`);
      const alert = await page.getByRole("alert").textContent();
      assert.match(alert, /Your message did not reach the agent/u, theme);
      await shoot(page, `sending-failed-${theme}`);
    },
    [`a reply on its way when the app ends is still there, and is not sent again, in ${theme}`]:
      async (page) => {
        await send(page);
        await page.evaluate(() => globalThis.__questions.restart("absent"));
        await settle(page);
        assert.deepEqual(await state(page), { card: WORDS, rows: 0, sent: [WORDS] }, theme);
      },
  };
}
